"use strict";

const { before, test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
let core;
let assertProductionVercelClaims;
before(async () => {
  core = await import("../supabase/auth-functions/pandora-mcp-legacy-auth/bridge-core.mjs");
  ({ assertProductionVercelClaims } = await import("../supabase/auth-functions/pandora-mcp-legacy-auth/identity-policy.mjs"));
});

test("dedicated Auth source stays outside the shared project's bulk deployment", () => {
  assert.equal(fs.existsSync("supabase/functions/pandora-mcp-legacy-auth"), false);
  assert.doesNotMatch(fs.readFileSync("supabase/config.toml", "utf8"), /^\[functions\.pandora-mcp-legacy-auth\]$/m);
  const scripts = JSON.parse(fs.readFileSync("package.json", "utf8")).scripts;
  assert.ok(scripts["check:supabase:types"].split(/\s+/).includes("supabase/auth-functions/pandora-mcp-legacy-auth/index.ts"));
});

const NOW = Date.parse("2026-12-03T03:00:00Z");
const LEGACY_USER = "11111111-1111-4111-8111-111111111111";
const CURRENT_USER = "22222222-2222-4222-8222-222222222222";
const SESSION = "33333333-3333-4333-8333-333333333333";
const OTHER_USER = "44444444-4444-4444-8444-444444444444";
const SERVICE_KEY = "synthetic-service-key-not-a-credential";
const PRODUCTION_CLAIMS = {
  environment: "production", project: "mcpmaster", owner: "mbanatao",
  owner_id: "team_3yw1CN59ce4pj5SwyQGCAqN3", project_id: "prj_Y5rZVcq8xJVzHVt4uvfmg9wPvXMk",
  sub: "owner:mbanatao:project:mcpmaster:environment:production",
};

function jwt(claims, header = { alg: "ES256", typ: "JWT" }) {
  return `${Buffer.from(JSON.stringify(header)).toString("base64url")}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.synthetic_signature`;
}
function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

function fixture(options = {}) {
  const claims = {
    iss: core.LEGACY_ISSUER, client_id: core.LEGACY_CLIENT_ID,
    sub: LEGACY_USER, session_id: SESSION,
    iat: Math.floor(NOW / 1000) - 60, exp: Math.floor(NOW / 1000) + 3600,
    aud: "authenticated", scope: "openid email profile offline_access", aal: "aal1",
    ...options.claims,
  };
  const binding = {
    legacy_issuer: core.LEGACY_ISSUER, legacy_client_id: core.LEGACY_CLIENT_ID,
    legacy_user_id: LEGACY_USER, current_user_id: CURRENT_USER,
    organization_id: core.CURRENT_ORGANIZATION_ID, status: "active",
    ...options.binding,
  };
  const member = {
    organization_id: core.CURRENT_ORGANIZATION_ID, user_id: CURRENT_USER,
    role: "owner", status: "active", ...options.member,
  };
  const currentUser = {
    id: CURRENT_USER, email_confirmed_at: "2026-11-28T00:00:00Z", banned_until: null,
    email: "do-not-return@example.invalid", user_metadata: { privateFixture: true },
    ...options.currentUser,
  };
  const calls = [];
  let configReads = 0;
  let verifications = 0;
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    if (options.fetchImpl) return options.fetchImpl(url, init, { binding, member, currentUser, claims });
    const path = new URL(url).pathname;
    if (path === "/auth/v1/oauth/userinfo") return json(options.userinfo ?? { sub: claims.sub }, options.userinfoStatus ?? 200);
    if (path === "/rest/v1/pandora_mcp_legacy_identity_bindings") return json(options.bindingRows ?? [binding], options.bindingStatus ?? 200);
    if (path === "/rest/v1/pandora_mcp_memberships") return json(options.memberRows ?? [member], options.memberStatus ?? 200);
    if (path === `/auth/v1/admin/users/${CURRENT_USER}`) return json(currentUser, options.currentUserStatus ?? 200);
    throw new Error("Unexpected URL");
  };
  const handler = core.createLegacyAuthHandler({
    verifyWorkload: async () => {
      verifications += 1;
      if (options.workloadError) throw options.workloadError;
      assertProductionVercelClaims({ ...PRODUCTION_CLAIMS, ...options.workloadClaims }, options.audiences ?? ["https://vercel.com/mbanatao"]);
    },
    getServiceConfig: () => {
      configReads += 1;
      return { supabaseUrl: options.serviceOrigin ?? core.CURRENT_ORIGIN, key: options.serviceKey ?? SERVICE_KEY };
    },
    fetchImpl, now: () => NOW,
  });
  const legacyToken = jwt(claims, options.tokenHeader);
  function request(requestOptions = {}) {
    const headers = new Headers({
      authorization: `Bearer ${jwt({ fixture: "workload" })}`,
      "x-pandora-legacy-authorization": `Bearer ${legacyToken}`,
      "content-type": "application/json",
      ...requestOptions.headers,
    });
    for (const header of requestOptions.omitHeaders ?? []) headers.delete(header);
    return new Request(`${core.CURRENT_ORIGIN}/functions/v1/pandora-mcp-legacy-auth`, {
      method: requestOptions.method ?? "POST", headers,
      ...(requestOptions.method === "GET" ? {} : { body: requestOptions.rawBody ?? JSON.stringify(requestOptions.body ?? {}) }),
    });
  }
  return { handler, request, calls, legacyToken, stats: () => ({ configReads, verifications }) };
}

test("legacy identity is verified live and mapped to current membership without returning private data", async () => {
  const f = fixture();
  const response = await f.handler(f.request());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json();
  assert.deepEqual(body, {
    userId: CURRENT_USER, organizationId: core.CURRENT_ORGANIZATION_ID, role: "owner",
    legacySubject: LEGACY_USER, legacyClientId: core.LEGACY_CLIENT_ID,
    authentication: "legacy_chatgpt_migration", scopes: ["openid", "email", "profile", "offline_access"],
    scopeClaimsPresent: true, aal: "aal1",
  });
  const serialized = JSON.stringify(body);
  for (const privateValue of [f.legacyToken, SERVICE_KEY, "do-not-return@example.invalid", "privateFixture"]) assert.ok(!serialized.includes(privateValue));
  assert.equal(f.calls.length, 4);
  assert.equal(f.calls[0].url, `${core.LEGACY_ISSUER}/oauth/userinfo`);
  assert.equal(f.calls[0].init.headers.authorization, `Bearer ${f.legacyToken}`);
  assert.equal(f.calls[0].init.headers.apikey, undefined);
  for (const call of f.calls) assert.equal(call.init.redirect, "error");
  for (const call of f.calls.slice(1)) {
    assert.equal(new URL(call.url).origin, core.CURRENT_ORIGIN);
    assert.equal(call.init.headers.authorization, `Bearer ${SERVICE_KEY}`);
    assert.ok(!JSON.stringify(call).includes(f.legacyToken));
  }
  assert.equal(new URL(f.calls[1].url).searchParams.get("legacy_user_id"), `eq.${LEGACY_USER}`);
});

test("a canonical-role demotion is returned exactly, never replaced with the previous owner role", async () => {
  const f = fixture({ member: { role: "viewer" } });
  const response = await f.handler(f.request());
  assert.equal(response.status, 200);
  assert.equal((await response.json()).role, "viewer");
});

test("current binding and membership are re-read for every request", async () => {
  let enabled = true;
  const f = fixture({ fetchImpl: async (url, init, records) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/userinfo")) return json({ sub: LEGACY_USER });
    if (path.endsWith("/pandora_mcp_legacy_identity_bindings")) return json(enabled ? [records.binding] : []);
    if (path.endsWith("/pandora_mcp_memberships")) return json([records.member]);
    return json(records.currentUser);
  } });
  assert.equal((await f.handler(f.request())).status, 200);
  enabled = false;
  assert.equal((await f.handler(f.request())).status, 403);
  assert.equal(f.calls.filter((call) => call.url.includes("pandora_mcp_legacy_identity_bindings")).length, 2);
});

test("missing or invalid workload identity stops before provider or private-config access", async () => {
  for (const options of [{ omitHeaders: ["authorization"] }, { headers: { authorization: "Bearer invalid" } }]) {
    const f = fixture();
    assert.equal((await f.handler(f.request(options))).status, 401);
    assert.equal(f.calls.length, 0);
    assert.equal(f.stats().configReads, 0);
  }
  const f = fixture({ workloadError: new Error("signature rejected") });
  assert.equal((await f.handler(f.request())).status, 401);
  assert.equal(f.calls.length, 0);
});

for (const [name, workloadClaims, audiences] of [
  ["preview", { environment: "preview" }],
  ["development", { environment: "development" }],
  ["foreign project", { project_id: "prj_foreign" }],
  ["foreign team", { owner_id: "team_foreign" }],
  ["mixed owner", { owner: "foreign" }],
  ["wrong subject", { sub: "owner:mbanatao:project:other:environment:production" }],
  ["foreign audience", {}, ["https://vercel.com/foreign"]],
]) test(`signed ${name} workload is denied before legacy verification`, async () => {
  const f = fixture({ workloadClaims, audiences });
  assert.equal((await f.handler(f.request())).status, 401);
  assert.equal(f.calls.length, 0);
  assert.equal(f.stats().configReads, 0);
});

for (const [name, claims] of [
  ["current issuer", { iss: "https://ezevdupejriywcwqaskl.supabase.co/auth/v1" }],
  ["foreign issuer", { iss: "https://attacker.invalid/auth/v1" }],
  ["other OAuth client", { client_id: "55555555-5555-4555-8555-555555555555" }],
  ["missing audience", { aud: undefined }],
  ["foreign audience", { aud: "https://attacker.invalid/mcp" }],
  ["multiple audiences", { aud: ["authenticated", "https://attacker.invalid/mcp"] }],
  ["empty audience array", { aud: [] }],
  ["missing session", { session_id: undefined }],
  ["nil session", { session_id: "00000000-0000-0000-0000-000000000000" }],
  ["malformed subject", { sub: "owner" }],
  ["expired bearer", { exp: Math.floor(NOW / 1000) }],
  ["future not-before", { nbf: Math.floor(NOW / 1000) + 60 }],
  ["future issued-at", { iat: Math.floor(NOW / 1000) + 3600 }],
  ["string expiry", { exp: "9999999999" }],
]) test(`${name} is denied before contacting either provider`, async () => {
  const f = fixture({ claims });
  assert.equal((await f.handler(f.request())).status, 401);
  assert.equal(f.calls.length, 0);
});

test("unsigned token is rejected before network", async () => {
  const f = fixture({ tokenHeader: { alg: "none" } });
  assert.equal((await f.handler(f.request())).status, 401);
  assert.equal(f.calls.length, 0);
});

test("only the authenticated and canonical-resource audiences are accepted", async () => {
  for (const aud of ["authenticated", "https://mcpmaster.vercel.app/mcp", ["authenticated"], ["https://mcpmaster.vercel.app/mcp"]]) {
    const f = fixture({ claims: { aud } });
    assert.equal((await f.handler(f.request())).status, 200);
  }
});

test("revoked legacy session fails closed before current private data is read", async () => {
  const f = fixture({ userinfoStatus: 403, userinfo: { error_code: "session_not_found" } });
  assert.equal((await f.handler(f.request())).status, 401);
  assert.equal(f.calls.length, 1);
  assert.equal(f.stats().configReads, 0);
});

test("userinfo subject must match the bearer subject", async () => {
  const f = fixture({ userinfo: { sub: OTHER_USER } });
  assert.equal((await f.handler(f.request())).status, 401);
  assert.equal(f.stats().configReads, 0);
});

for (const [name, options] of [
  ["no approved link", { bindingRows: [] }],
  ["other verified legacy user", { claims: { sub: OTHER_USER }, bindingRows: [] }],
  ["disabled link", { binding: { status: "disabled" } }],
  ["cross-organization link", { binding: { organization_id: OTHER_USER } }],
  ["wrong linked subject", { binding: { legacy_user_id: OTHER_USER } }],
  ["malformed current user", { binding: { current_user_id: "not-a-uuid" } }],
  ["missing membership", { memberRows: [] }],
  ["suspended membership", { member: { status: "disabled" } }],
  ["unknown role", { member: { role: "superuser" } }],
  ["wrong membership subject", { member: { user_id: OTHER_USER } }],
  ["deleted current user", { currentUserStatus: 404 }],
  ["banned current user", { currentUser: { banned_until: "2027-01-01T00:00:00Z" } }],
  ["malformed ban metadata", { currentUser: { banned_until: "invalid-date" } }],
  ["anonymous current user", { currentUser: { is_anonymous: true } }],
  ["unconfirmed current user", { currentUser: { email_confirmed_at: null } }],
  ["wrong current user", { currentUser: { id: OTHER_USER } }],
]) test(`${name} cannot acquire a current actor`, async () => {
  const f = fixture(options);
  const response = await f.handler(f.request());
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { ok: false, error: "not_allowed" });
});

test("upstream outages stay service failures and never disclose provider responses", async () => {
  const f = fixture({ userinfoStatus: 500, userinfo: { message: `private upstream ${SERVICE_KEY}` } });
  const response = await f.handler(f.request());
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { ok: false, error: "verification_unavailable" });
  assert.equal(f.stats().configReads, 0);
});

test("private-table privilege errors stay service failures", async () => {
  const f = fixture({ bindingStatus: 403 });
  assert.equal((await f.handler(f.request())).status, 503);
});

test("a wrong current service origin never receives a credential", async () => {
  const f = fixture({ serviceOrigin: "https://attacker.invalid" });
  assert.equal((await f.handler(f.request())).status, 503);
  assert.equal(f.calls.length, 1);
});

test("redirects and malformed or oversized upstream JSON fail closed", async () => {
  for (const fetchImpl of [
    async () => { throw new TypeError("redirect disallowed"); },
    async () => new Response("not-json", { status: 200 }),
    async () => new Response("x".repeat(17000), { status: 200 }),
    async () => json({ sub: LEGACY_USER }, 200, { "content-length": "1000000" }),
  ]) {
    const f = fixture({ fetchImpl });
    assert.equal((await f.handler(f.request())).status, 503);
    assert.equal(f.stats().configReads, 0);
  }
});

test("caller-supplied mapping fields, invalid JSON and oversized request are rejected", async () => {
  for (const [options, status] of [
    [{ body: { userId: CURRENT_USER } }, 400],
    [{ rawBody: "[1]" }, 400],
    [{ rawBody: "{" }, 400],
    [{ rawBody: " ".repeat(300) }, 413],
    [{ headers: { "content-type": "text/plain" } }, 400],
  ]) {
    const f = fixture();
    assert.equal((await f.handler(f.request(options))).status, status);
    assert.equal(f.calls.length, 0);
  }
});

test("only POST is accepted", async () => {
  const f = fixture();
  assert.equal((await f.handler(f.request({ method: "GET" }))).status, 405);
  assert.equal(f.stats().verifications, 0);
  assert.equal(f.calls.length, 0);
});

test("verified granular scopes and assurance are preserved without inventing permissions", async () => {
  const f = fixture({ claims: { scope: "openid email profile", scp: ["pandora:read", "pandora:read"], aal: "aal2" } });
  const response = await f.handler(f.request());
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.scopes, ["openid", "email", "profile", "pandora:read"]);
  assert.equal(body.aal, "aal2");
});

test("malformed or unbounded signed scopes cannot acquire an actor", async () => {
  for (const claims of [{ scopes: ["invalid scope"] }, { scopes: "openid" }, { scope: ["openid"] }, { scp: [null] }, { scope: "a ".repeat(65) }]) {
    const f = fixture({ claims });
    assert.equal((await f.handler(f.request())).status, 401);
    assert.equal(f.stats().configReads, 0);
  }
});

test("workload verification service failure is not misreported as user token expiry", async () => {
  const f = fixture({ workloadError: new core.BridgeError(503, "verification_unavailable") });
  assert.equal((await f.handler(f.request())).status, 503);
  assert.equal(f.calls.length, 0);
});
