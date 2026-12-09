"use strict";

const { before, test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
let core;
let assertProductionVercelClaims;
let BridgeError;
before(async () => {
  core = await import("../supabase/auth-functions/pandora-memory-owner-auth/owner-core.mjs");
  ({ assertProductionVercelClaims } = await import("../supabase/auth-functions/pandora-memory-owner-auth/identity-policy.mjs"));
  ({ BridgeError } = await import("../supabase/auth-functions/pandora-memory-owner-auth/legacy-bridge-core.mjs"));
});

const NOW = Date.parse("2026-12-09T10:00:00Z");
const LEGACY_USER = "11111111-1111-4111-8111-111111111111";
const CURRENT_USER = "22222222-2222-4222-8222-222222222222";
const SESSION = "33333333-3333-4333-8333-333333333333";
const OTHER_USER = "44444444-4444-4444-8444-444444444444";
const MODERN_CLIENT = "66666666-6666-4666-8666-666666666666";
const SERVICE_KEY = "synthetic-owner-verifier-service-key-not-a-credential";
const PRODUCTION_CLAIMS = { environment: "production", project: "mcpmaster", owner: "mbanatao",
  owner_id: "team_3yw1CN59ce4pj5SwyQGCAqN3", project_id: "prj_Y5rZVcq8xJVzHVt4uvfmg9wPvXMk",
  sub: "owner:mbanatao:project:mcpmaster:environment:production" };

function jwt(claims, header = { alg: "ES256", typ: "JWT" }) {
  return `${Buffer.from(JSON.stringify(header)).toString("base64url")}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.synthetic_signature`;
}
function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fixture(options = {}) {
  const legacy = options.legacy === true;
  const claims = { iss: legacy ? core.LEGACY_ISSUER : core.AUTH_ISSUER,
    client_id: legacy ? core.LEGACY_CLIENT_ID : MODERN_CLIENT, sub: legacy ? LEGACY_USER : CURRENT_USER,
    session_id: SESSION, aud: "authenticated", iat: Math.floor(NOW / 1000) - 60,
    exp: Math.floor(NOW / 1000) + 3600, scope: "openid email profile offline_access", aal: "aal1", ...options.claims };
  const binding = { legacy_issuer: core.LEGACY_ISSUER, legacy_client_id: core.LEGACY_CLIENT_ID,
    legacy_user_id: LEGACY_USER, current_user_id: CURRENT_USER, organization_id: core.CURRENT_ORGANIZATION_ID,
    status: "active", ...options.binding };
  const member = { organization_id: core.CURRENT_ORGANIZATION_ID, user_id: CURRENT_USER,
    role: "owner", status: "active", ...options.member };
  const user = { id: CURRENT_USER, is_anonymous: false, deleted_at: null, banned_until: null,
    email_confirmed_at: "2026-11-28T00:00:00Z", email: "private-synthetic@example.invalid",
    user_metadata: { privateFixture: "must-not-leak" }, ...options.user };
  const calls = [];
  let configReads = 0;
  let verifications = 0;
  const defaultFetch = async (url) => {
    const path = new URL(url).pathname;
    if (path === "/auth/v1/oauth/userinfo") return json(options.userinfo ?? { sub: claims.sub }, options.userinfoStatus ?? 200);
    if (path === "/rest/v1/pandora_mcp_legacy_identity_bindings") return json(options.bindingRows ?? [binding], options.bindingStatus ?? 200);
    if (path === "/rest/v1/pandora_mcp_memberships") return json(options.memberRows ?? [member], options.memberStatus ?? 200);
    if (path === `/auth/v1/admin/users/${CURRENT_USER}`) return json(user, options.userStatus ?? 200);
    throw new Error("Unexpected synthetic provider URL");
  };
  const handler = core.createOwnerAuthHandler({
    verifyWorkload: async () => {
      verifications += 1;
      if (options.verifyWorkload) return options.verifyWorkload();
      if (options.workloadError) throw options.workloadError;
      assertProductionVercelClaims({ ...PRODUCTION_CLAIMS, ...options.workloadClaims }, options.audiences ?? ["https://vercel.com/mbanatao"]);
    },
    getServiceConfig: () => { configReads += 1; return { supabaseUrl: options.serviceOrigin ?? core.CURRENT_ORIGIN, key: options.serviceKey ?? SERVICE_KEY }; },
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init });
      return options.fetchImpl ? await options.fetchImpl(url, init, { claims, binding, member, user, defaultFetch }) : await defaultFetch(url);
    },
    now: () => NOW, timeoutMs: options.timeoutMs,
  });
  const token = jwt(claims, options.tokenHeader);
  function request(input = {}) {
    const headers = new Headers({ authorization: `Bearer ${jwt({ fixture: "workload" })}`,
      "x-pandora-owner-authorization": `Bearer ${token}`, "content-type": "application/json", ...input.headers });
    for (const key of input.omitHeaders ?? []) headers.delete(key);
    return new Request(`${core.CURRENT_ORIGIN}/functions/v1/pandora-memory-owner-auth${input.query ?? ""}`, {
      method: input.method ?? "POST", headers,
      ...(input.method === "GET" ? {} : { body: input.stream ?? input.rawBody ?? JSON.stringify(input.body ?? {}) }),
      ...(input.stream ? { duplex: "half" } : {}),
    });
  }
  return { handler, request, token, calls, stats: () => ({ configReads, verifications }) };
}

test("new isolated bundle preserves legacy verifier and OIDC policy byte for byte", () => {
  const old = "supabase/auth-functions/pandora-mcp-legacy-auth/";
  const added = "supabase/auth-functions/pandora-memory-owner-auth/";
  assert.deepEqual(fs.readFileSync(added + "legacy-bridge-core.mjs"), fs.readFileSync(old + "bridge-core.mjs"));
  assert.deepEqual(fs.readFileSync(added + "identity-policy.mjs"), fs.readFileSync(old + "identity-policy.mjs"));
  assert.equal(fs.existsSync("supabase/functions/pandora-memory-owner-auth"), false);
  assert.match(fs.readFileSync(added + "index.ts", "utf8"), /Deno\.serve\(createOwnerAuthHandler\(/);
  assert.doesNotMatch(fs.readFileSync(added + "index.ts", "utf8"), /from ["']\.\.\//);
  assert.equal(fs.readFileSync(added + "index.ts", "utf8"), fs.readFileSync(old + "index.ts", "utf8")
    .replace('import { BridgeError, createLegacyAuthHandler } from "./bridge-core.mjs";', 'import { BridgeError } from "./legacy-bridge-core.mjs";\nimport { createOwnerAuthHandler } from "./owner-core.mjs";')
    .replace("Deno.serve(createLegacyAuthHandler({", "Deno.serve(createOwnerAuthHandler({"));
});

for (const legacy of [false, true]) test(`${legacy ? "legacy mapped" : "dedicated OAuth"} owner requires live verification and returns only attributable identity`, async () => {
  const f = fixture({ legacy });
  const response = await f.handler(f.request());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  const body = await response.json();
  assert.deepEqual(body, { ok: true, auth_issuer: core.AUTH_ISSUER, auth_subject: CURRENT_USER,
    organization_id: core.CURRENT_ORGANIZATION_ID, role: "owner", verified_at: new Date(NOW).toISOString(),
    authentication: legacy ? "legacy_chatgpt_migration" : "dedicated_oauth" });
  for (const value of [f.token, SERVICE_KEY, "private-synthetic", "must-not-leak", "legacySubject", "access_token"]) assert.ok(!JSON.stringify(body).includes(value));
  assert.equal(f.calls.length, legacy ? 4 : 3);
  assert.equal(f.stats().verifications, 1);
  assert.equal(f.calls[0].url, `${legacy ? core.LEGACY_ISSUER : core.AUTH_ISSUER}/oauth/userinfo`);
  assert.equal(f.calls[0].init.headers.authorization, `Bearer ${f.token}`);
  assert.equal(f.calls[0].init.headers.apikey, undefined);
  for (const call of f.calls) { assert.equal(call.init.method, "GET"); assert.equal(call.init.redirect, "error"); assert.equal(call.init.cache, "no-store"); }
  for (const call of f.calls.slice(1)) {
    assert.equal(new URL(call.url).origin, core.CURRENT_ORIGIN);
    assert.equal(call.init.headers.authorization, `Bearer ${SERVICE_KEY}`);
    assert.ok(!JSON.stringify(call).includes(f.token));
  }
  const membership = f.calls.find((call) => call.url.includes("pandora_mcp_memberships"));
  assert.equal(new URL(membership.url).searchParams.get("organization_id"), `eq.${core.CURRENT_ORGANIZATION_ID}`);
  assert.equal(new URL(membership.url).searchParams.get("user_id"), `eq.${CURRENT_USER}`);
});

for (const [name, workloadClaims, audiences] of [
  ["preview", { environment: "preview" }], ["development", { environment: "development" }],
  ["foreign project", { project_id: "prj_foreign" }], ["foreign team", { owner_id: "team_foreign" }],
  ["mixed owner", { owner: "foreign" }], ["wrong subject", { sub: "owner:mbanatao:project:other:environment:production" }],
  ["foreign audience", {}, ["https://vercel.com/foreign"]],
]) test(`signed ${name} workload cannot enter either owner verifier`, async () => {
  for (const legacy of [false, true]) {
    const f = fixture({ legacy, workloadClaims, audiences });
    assert.equal((await f.handler(f.request())).status, 401);
    assert.equal(f.calls.length, 0); assert.equal(f.stats().configReads, 0);
  }
});

test("missing or malformed workload/owner headers stop before private reads", async () => {
  for (const options of [{ omitHeaders: ["authorization"] }, { omitHeaders: ["x-pandora-owner-authorization"] },
    { headers: { authorization: "Bearer malformed" } }, { headers: { "x-pandora-owner-authorization": "Bearer pmt_v1_machine_only" } }]) {
    const f = fixture();
    assert.equal((await f.handler(f.request(options))).status, 401);
    assert.equal(f.calls.length, 0); assert.equal(f.stats().configReads, 0);
  }
  const f = fixture({ workloadError: new Error("synthetic invalid signature") });
  assert.equal((await f.handler(f.request())).status, 401);
  assert.equal(f.calls.length, 0);
});

for (const [name, claims] of [
  ["foreign issuer", { iss: "https://attacker.invalid/auth/v1" }],
  ["issuer with alternate port", { iss: "https://ezevdupejriywcwqaskl.supabase.co:8443/auth/v1" }],
  ["missing client", { client_id: undefined }], ["malformed client", { client_id: "owner" }],
  ["missing session", { session_id: undefined }], ["nil session", { session_id: "00000000-0000-0000-0000-000000000000" }],
  ["malformed subject", { sub: "owner" }], ["multiple audiences", { aud: ["authenticated", "https://mcpmaster.vercel.app/mcp"] }],
  ["foreign audience", { aud: "https://attacker.invalid" }], ["missing audience", { aud: undefined }],
  ["expired token", { exp: Math.floor(NOW / 1000) }], ["future issued-at", { iat: Math.floor(NOW / 1000) + 60 }],
  ["future not-before", { nbf: Math.floor(NOW / 1000) + 1 }], ["string expiry", { exp: "9999999999" }],
]) test(`${name} is rejected before Auth or membership reads`, async () => {
  const f = fixture({ claims });
  assert.equal((await f.handler(f.request())).status, 401);
  assert.equal(f.calls.length, 0); assert.equal(f.stats().configReads, 0);
});

test("legacy client identity is pinned and no other current/legacy path is tried on failure", async () => {
  const bad = fixture({ legacy: true, claims: { client_id: MODERN_CLIENT } });
  assert.equal((await bad.handler(bad.request())).status, 401);
  assert.equal(bad.calls.length, 0);
  const modern = fixture({ userinfoStatus: 401 });
  assert.equal((await modern.handler(modern.request())).status, 401);
  assert.equal(modern.calls.length, 1);
  assert.equal(new URL(modern.calls[0].url).origin, core.CURRENT_ORIGIN);
  assert.equal(modern.stats().configReads, 0);
});

test("unsigned user tokens cannot use a claimed owner role", async () => {
  const f = fixture({ claims: { role: "owner" }, tokenHeader: { alg: "none" } });
  assert.equal((await f.handler(f.request())).status, 401); assert.equal(f.calls.length, 0);
});

for (const role of ["admin", "operator", "member", "viewer", "superuser"]) test(`${role} membership is not owner review authority`, async () => {
  for (const legacy of [false, true]) {
    const f = fixture({ legacy, member: { role }, claims: { role: "owner" } });
    const response = await f.handler(f.request());
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { ok: false, error: "owner_required" });
  }
});

for (const [name, options] of [
  ["removed membership", { memberRows: [] }], ["inactive membership", { member: { status: "disabled" } }],
  ["cross-organization membership", { member: { organization_id: OTHER_USER } }], ["different member user", { member: { user_id: OTHER_USER } }],
  ["deleted user", { userStatus: 404 }], ["user tombstone", { user: { deleted_at: "2026-12-01T00:00:00Z" } }],
  ["anonymous user", { user: { is_anonymous: true } }], ["unconfirmed user", { user: { email_confirmed_at: null } }],
  ["banned user", { user: { banned_until: "2027-01-01T00:00:00Z" } }], ["invalid ban time", { user: { banned_until: "invalid" } }],
  ["different current user", { user: { id: OTHER_USER } }],
]) test(`${name} fails closed for each human authentication lane`, async () => {
  for (const legacy of [false, true]) {
    const f = fixture({ legacy, ...options });
    assert.equal((await f.handler(f.request())).status, 403);
  }
});

test("legacy administrative binding is rechecked and cannot be inferred from email or matching names", async () => {
  for (const options of [{ bindingRows: [] }, { binding: { status: "disabled" } }, { binding: { organization_id: OTHER_USER } }, { binding: { legacy_user_id: OTHER_USER } }]) {
    const f = fixture({ legacy: true, ...options });
    assert.equal((await f.handler(f.request())).status, 403);
  }
});

test("userinfo must verify the same subject; revoked sessions stop before service reads", async () => {
  for (const legacy of [false, true]) for (const options of [{ userinfoStatus: 401 }, { userinfoStatus: 403 }, { userinfo: { sub: OTHER_USER } }]) {
    const f = fixture({ legacy, ...options });
    assert.equal((await f.handler(f.request())).status, 401);
    assert.equal(f.calls.length, 1); assert.equal(f.stats().configReads, 0);
  }
});

test("every request rechecks current membership rather than caching prior owner status", async () => {
  let owner = true;
  const f = fixture({ fetchImpl: async (url, _init, records) => {
    if (url.includes("pandora_mcp_memberships")) return json([{ ...records.member, role: owner ? "owner" : "viewer" }]);
    return records.defaultFetch(url);
  } });
  assert.equal((await f.handler(f.request())).status, 200);
  owner = false;
  assert.equal((await f.handler(f.request())).status, 403);
  assert.equal(f.calls.filter((call) => call.url.includes("pandora_mcp_memberships")).length, 2);
});

test("non-POST, browser origin, query, payload and compression overrides are rejected", async () => {
  for (const [input, status] of [[{ method: "GET" }, 405], [{ headers: { origin: "https://attacker.invalid" } }, 403],
    [{ query: "?actor=owner" }, 403], [{ body: { auth_subject: CURRENT_USER } }, 400], [{ rawBody: "[]" }, 400],
    [{ rawBody: "bad-json" }, 400], [{ headers: { "content-type": "text/plain" } }, 400],
    [{ headers: { "content-encoding": "gzip" } }, 400], [{ headers: { "content-length": "257" } }, 413]]) {
    const f = fixture();
    assert.equal((await f.handler(f.request(input))).status, status);
    assert.equal(f.calls.length, 0); assert.equal(f.stats().configReads, 0);
  }
});

test("actual streaming request size is bounded without trusting Content-Length", async () => {
  const f = fixture();
  const response = await f.handler(f.request({ rawBody: " ".repeat(257) + "{}" }));
  assert.equal(response.status, 413); assert.equal(f.calls.length, 0);
});

test("invalid UTF-8 request bytes are not silently replaced", async () => {
  const f = fixture();
  const stream = new ReadableStream({ start(controller) { controller.enqueue(Uint8Array.of(0xff)); controller.close(); } });
  assert.equal((await f.handler(f.request({ stream }))).status, 400); assert.equal(f.calls.length, 0);
});

test("stalled request and non-settling cancel cannot outlive the total budget", async () => {
  let cancelled = false;
  const stream = new ReadableStream({ pull() { return new Promise(() => {}); }, cancel() { cancelled = true; return new Promise(() => {}); } });
  const f = fixture({ timeoutMs: 20 });
  const start = performance.now();
  const response = await f.handler(f.request({ stream }));
  assert.equal(response.status, 408); assert.ok(performance.now() - start < 600); assert.ok(cancelled);
  assert.equal(f.calls.length, 0);
});

test("service origin drift, upstream errors and duplicates expose no provider response", async () => {
  for (const options of [{ serviceOrigin: "https://attacker.invalid" }, { userinfoStatus: 500, userinfo: { secret: SERVICE_KEY } },
    { memberStatus: 403 }, { userStatus: 500 }, { memberRows: [{}, {}] }]) {
    const f = fixture(options);
    const response = await f.handler(f.request());
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { ok: false, error: "verification_unavailable" });
    assert.ok(f.calls.every((call) => new URL(call.url).origin === core.CURRENT_ORIGIN));
  }
});

test("redirects, non-JSON, invalid JSON and actual oversized responses fail before private reads", async () => {
  for (const makeResponse of [() => new Response(null, { status: 302, headers: { location: "https://attacker.invalid" } }),
    () => new Response("html", { headers: { "content-type": "text/html" } }),
    () => new Response("invalid", { headers: { "content-type": "application/json" } }),
    () => json({ sub: CURRENT_USER, extra: "x".repeat(16384) }),
    () => json({ sub: CURRENT_USER }, 200, { "content-length": "16385" }),
    () => new Response(Uint8Array.of(0xff), { headers: { "content-type": "application/json" } })]) {
    const f = fixture({ fetchImpl: async () => makeResponse() });
    assert.equal((await f.handler(f.request())).status, 503);
    assert.equal(f.calls.length, 1); assert.equal(f.stats().configReads, 0);
  }
});

test("ignored fetch abort still ends verification and cancels a late response", async () => {
  let finish;
  let cancelled = false;
  const f = fixture({ timeoutMs: 20, fetchImpl: () => new Promise((resolve) => { finish = resolve; }) });
  const start = performance.now();
  const response = await f.handler(f.request());
  assert.equal(response.status, 503); assert.ok(performance.now() - start < 600);
  assert.equal(f.calls.length, 1); assert.equal(f.stats().configReads, 0);
  assert.ok(f.calls[0].init.signal.aborted);
  finish(new Response(new ReadableStream({ cancel() { cancelled = true; } }), { headers: { "content-type": "application/json" } }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(cancelled);
});

test("provider stream stalls and non-settling cancel are bounded in both authentication lanes", async () => {
  for (const legacy of [false, true]) {
    let cancelled = false;
    const f = fixture({ legacy, timeoutMs: 20, fetchImpl: async () => new Response(new ReadableStream({
      pull() { return new Promise(() => {}); }, cancel() { cancelled = true; return new Promise(() => {}); },
    }), { headers: { "content-type": "application/json" } }) });
    const start = performance.now();
    assert.equal((await f.handler(f.request())).status, 503);
    assert.ok(performance.now() - start < 600); assert.ok(cancelled); assert.equal(f.calls.length, 1);
  }
});

test("the total deadline is shared across successful and stalled provider reads", async () => {
  const f = fixture({ timeoutMs: 35, fetchImpl: async (url, _init, records) => {
    if (url.endsWith("/userinfo")) { await pause(20); return records.defaultFetch(url); }
    return new Promise(() => {});
  } });
  const start = performance.now();
  assert.equal((await f.handler(f.request())).status, 503);
  assert.ok(performance.now() - start < 600); assert.equal(f.calls.length, 3);
});

test("a stalled workload verifier never reaches user Auth or configuration", async () => {
  const f = fixture({ timeoutMs: 20, verifyWorkload: () => new Promise(() => {}) });
  assert.equal((await f.handler(f.request())).status, 503);
  assert.equal(f.calls.length, 0); assert.equal(f.stats().configReads, 0);
});

test("unexpected verifier error codes cannot echo private details", async () => {
  const f = fixture({ workloadError: new BridgeError(503, SERVICE_KEY) });
  const response = await f.handler(f.request());
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { ok: false, error: "verification_unavailable" });
  assert.equal(f.calls.length, 0);
});

test("immediate chunks cannot outrun the expired per-provider deadline", async (t) => {
  let wall = Date.now();
  t.mock.method(Date, "now", () => wall);
  const f = fixture({ fetchImpl: async (url, _init, records) => {
    if (!url.endsWith("/userinfo")) return records.defaultFetch(url);
    let chunk = 0;
    return new Response(new ReadableStream({ pull(controller) {
      wall += 2100;
      if (chunk++ === 0) controller.enqueue(new TextEncoder().encode('{"sub":"'));
      else { controller.enqueue(new TextEncoder().encode(`${CURRENT_USER}"}`)); controller.close(); }
    } }), { headers: { "content-type": "application/json" } });
  } });
  assert.equal((await f.handler(f.request())).status, 503);
  assert.equal(f.calls.length, 1);
  assert.equal(f.stats().configReads, 0);
});

test("early authorization rejection cancels an unread body without awaiting hostile cancellation", async () => {
  let cancelled = false;
  const stream = new ReadableStream({ cancel() { cancelled = true; return new Promise(() => {}); } });
  const f = fixture();
  const start = performance.now();
  assert.equal((await f.handler(f.request({ stream, omitHeaders: ["authorization"] }))).status, 401);
  assert.ok(cancelled); assert.ok(performance.now() - start < 600);
  assert.equal(f.calls.length, 0); assert.equal(f.stats().configReads, 0);
});
