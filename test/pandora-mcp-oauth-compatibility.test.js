"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createPandoraMcpHandler } = require("../dist/pandora-mcp-handler.js");
const {
  SupabaseBearerAuthenticator,
} = require("../apps/meta-business-mcp/dist/auth/supabase-bearer.js");

const USER_ID = "e5f5744e-554b-4f92-aad2-3f58ae6a33ad";
const ORGANIZATION_ID = "2270b266-59da-4c39-bfd9-9f8d08352af0";
const RESOURCE_ORIGIN = "https://mcpmaster.vercel.app";
const IDENTITY_SCOPES = ["openid", "email", "profile"];
const MCP_SCOPES = [...IDENTITY_SCOPES];
const CHALLENGE = `Bearer resource_metadata="${RESOURCE_ORIGIN}/.well-known/oauth-protected-resource/mcp", scope="${MCP_SCOPES.join(" ")}"`;
const ALLOWED_HEADERS = "Authorization,Content-Type,Mcp-Protocol-Version,Last-Event-ID,X-Request-Id";
const ALLOWED_METHODS = "GET,POST,DELETE,OPTIONS";
const EXPOSED_HEADERS = "WWW-Authenticate,Mcp-Protocol-Version,X-Request-Id";

function responseRecorder() {
  return {
    headers: {},
    statusCode: 200,
    body: undefined,
    ended: false,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; this.ended = true; return this; },
    end() { this.ended = true; return this; },
  };
}

async function invoke(handler, request) {
  const response = responseRecorder();
  await handler({ headers: {}, url: "/mcp", ...request }, response);
  return response;
}

function handlerWith(authenticator, membershipResolver = {
  async resolve() {
    return { organizationId: ORGANIZATION_ID, userId: USER_ID, role: "owner" };
  },
}) {
  return createPandoraMcpHandler({
    organizationId: ORGANIZATION_ID,
    authenticator,
    membershipResolver,
    ledger: {
      async listPlans() { return []; },
    },
    workloadToken: () => "server-side-workload-token",
  });
}

function assertMcpHeaders(response) {
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal(response.headers["cdn-cache-control"], "no-store");
  assert.equal(response.headers["access-control-allow-headers"], ALLOWED_HEADERS);
  assert.equal(response.headers["access-control-allow-methods"], ALLOWED_METHODS);
  assert.equal(response.headers["access-control-expose-headers"], EXPOSED_HEADERS);
  assert.match(response.headers["x-request-id"], /^[0-9a-f-]{36}$/i);
}

function assertUnauthenticated(response, message = "A valid bearer access token is required") {
  assert.equal(response.statusCode, 401);
  assert.equal(response.headers["www-authenticate"], CHALLENGE);
  assert.deepEqual(response.body, {
    jsonrpc: "2.0",
    id: null,
    error: { code: -32001, message },
  });
  assertMcpHeaders(response);
}

test("only protected-resource discovery is public and matches the live metadata contract", async () => {
  let authentications = 0;
  const handler = handlerWith({
    async authenticate() { authentications += 1; throw new Error("must not authenticate metadata"); },
  });
  const expected = {
    resource: `${RESOURCE_ORIGIN}/mcp`,
    resource_name: "Pandora",
    authorization_servers: ["https://ezevdupejriywcwqaskl.supabase.co/auth/v1"],
    scopes_supported: MCP_SCOPES,
    bearer_methods_supported: ["header"],
    resource_documentation: `${RESOURCE_ORIGIN}/control-tower`,
  };

  for (const request of [
    { method: "GET", url: "/.well-known/oauth-protected-resource" },
    { method: "GET", url: "/.well-known/oauth-protected-resource/mcp" },
    { method: "GET", url: "/api/mcp?metadata=root", query: { metadata: "root" } },
    { method: "GET", url: "/api/mcp?metadata=mcp", query: { metadata: "mcp" } },
  ]) {
    const response = await invoke(handler, request);
    assert.equal(response.statusCode, 200, request.url);
    assert.deepEqual(response.body, expected, request.url);
    assert.equal(response.headers["www-authenticate"], undefined, request.url);
    assertMcpHeaders(response);
  }
  assert.equal(authentications, 0);
});

test("unauthenticated MCP methods challenge before protocol parsing or tool discovery", async () => {
  let authentications = 0;
  const handler = handlerWith({
    async authenticate() { authentications += 1; throw new Error("missing authorization must be rejected first"); },
  });
  const initialize = {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } },
  };

  for (const request of [
    { method: "GET", url: "/mcp" },
    { method: "GET", url: "/api/mcp" },
    { method: "HEAD", url: "/mcp" },
    { method: "POST", url: "/mcp", body: initialize },
    { method: "POST", url: "/mcp", body: { jsonrpc: "2.0", id: 2, method: "tools/list" } },
    { method: "POST", url: "/mcp", body: { jsonrpc: "1.0", id: 3, method: "initialize" } },
    { method: "POST", url: "/mcp", body: { jsonrpc: "2.0", id: 4, method: "unknown/method" } },
    { method: "POST", url: "/mcp", body: "not-json" },
    { method: "DELETE", url: "/mcp" },
    { method: "PUT", url: "/mcp" },
    { method: "GET", url: "/mcp?metadata=", query: { metadata: "" } },
    { method: "GET", url: "/mcp?metadata=bogus", query: { metadata: "bogus" } },
    { method: "GET", url: "/mcp?metadata=mcp&metadata=bogus", query: { metadata: ["mcp", "bogus"] } },
  ]) {
    assertUnauthenticated(await invoke(handler, request));
  }
  assert.equal(authentications, 0);
});

test("malformed and rejected bearer credentials retain the exact challenge and JSON-RPC code", async () => {
  let fetches = 0;
  const authenticator = new SupabaseBearerAuthenticator({
    supabaseUrl: "https://example.supabase.co",
    publishableKey: "sb_publishable_example0123456789012345",
    async fetchFn() {
      fetches += 1;
      return new Response(JSON.stringify({ message: "invalid" }), { status: 401 });
    },
  });
  const handler = handlerWith(authenticator);

  for (const authorization of ["Basic abc", "Bearer short"]) {
    const response = await invoke(handler, { method: "GET", headers: { authorization } });
    assertUnauthenticated(response);
  }
  assert.equal(fetches, 0);

  const rejected = await invoke(handler, {
    method: "GET",
    headers: { authorization: "Bearer abcdefghijklmnopqrstuvwxyz1234567890" },
  });
  assertUnauthenticated(rejected, "The bearer access token is invalid or expired");
  assert.equal(fetches, 1);
});

test("OPTIONS remains a public no-content preflight with the live MCP headers", async () => {
  let authentications = 0;
  const handler = handlerWith({
    async authenticate() { authentications += 1; throw new Error("must not authenticate preflight"); },
  });
  const response = await invoke(handler, { method: "OPTIONS" });
  assert.equal(response.statusCode, 204);
  assert.equal(response.body, undefined);
  assert.equal(response.headers["www-authenticate"], undefined);
  assertMcpHeaders(response);
  assert.equal(authentications, 0);
});

test("CORS preflight echoes only an exact configured origin and rejects every other origin", async () => {
  const handler = handlerWith({
    async authenticate() { throw new Error("must not authenticate preflight"); },
  });
  const allowed = await invoke(handler, {
    method: "OPTIONS",
    headers: { origin: RESOURCE_ORIGIN },
  });
  assert.equal(allowed.statusCode, 204);
  assert.equal(allowed.headers["access-control-allow-origin"], RESOURCE_ORIGIN);
  assert.equal(allowed.headers.vary, "Origin");
  assertMcpHeaders(allowed);

  const forbidden = await invoke(handler, {
    method: "OPTIONS",
    headers: { origin: "https://attacker.example" },
  });
  assert.equal(forbidden.statusCode, 403);
  assert.deepEqual(forbidden.body, {
    jsonrpc: "2.0",
    id: null,
    error: { code: -32003, message: "Forbidden origin" },
  });
  assert.equal(forbidden.headers["access-control-allow-origin"], undefined);
  assert.equal(forbidden.headers["access-control-allow-headers"], undefined);
  assert.equal(forbidden.headers["access-control-allow-methods"], undefined);
  assert.equal(forbidden.headers["access-control-expose-headers"], undefined);
  assert.equal(forbidden.headers["www-authenticate"], undefined);
  assert.equal(forbidden.headers["cache-control"], "no-store");

  const forbiddenGet = await invoke(handler, {
    method: "GET",
    headers: { origin: "https://attacker.example" },
  });
  assert.equal(forbiddenGet.statusCode, 403);
  assert.equal(forbiddenGet.body.error.code, -32003);
});

test("verified identity-only bearer and exact organization membership reach MCP initialize", async () => {
  const accessToken = "verified-access-token-material-long-enough";
  const handler = handlerWith({
    async authenticate(authorization) {
      assert.equal(authorization, `Bearer ${accessToken}`);
      return {
        userId: USER_ID,
        accessToken,
        scopes: IDENTITY_SCOPES,
        scopeClaimsPresent: true,
        aal: "aal1",
      };
    },
  });
  const response = await invoke(handler, {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}` },
    body: { jsonrpc: "2.0", id: 9, method: "initialize", params: {} },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.result.protocolVersion, "2025-06-18");
  assert.equal(response.headers["www-authenticate"], undefined);
});


test("capability fabric and Memory owner tools preserve read scopes and plan-only decisions", async () => {
  const accessToken = "capability-fabric-test-access-token";
  const handler = handlerWith({
    async authenticate() {
      return {
        userId: USER_ID,
        accessToken,
        scopes: ["openid", "pandora:read"],
        scopeClaimsPresent: true,
        aal: "aal1",
      };
    },
  });

  const initialized = await invoke(handler, {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}` },
    body: { jsonrpc: "2.0", id: 20, method: "initialize", params: {} },
  });
  assert.equal(initialized.statusCode, 200);
  assert.deepEqual(initialized.body.result.serverInfo, {
    name: "Pandora MCP",
    version: "1.5.2-memory-project-scopes",
  });

  const listed = await invoke(handler, {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}` },
    body: { jsonrpc: "2.0", id: 21, method: "tools/list", params: {} },
  });
  assert.equal(listed.statusCode, 200);
  const tools = listed.body.result.tools;
  assert.equal(tools.length, 65);
  assert.equal(JSON.stringify(tools).includes("ProjectOS"), false);
  for (const name of [
    "pandora_capability_catalog",
    "pandora_capability_search",
    "pandora_capability_readiness",
    "pandora_skill_catalog",
    "pandora_skill_route",
    "pandora_skill_load",
  ]) {
    assert.equal(tools.filter((tool) => tool.name === name).length, 1, name);
  }

  const memoryReadScopes = {
    "memory.inspect": ["memory:read"],
    "memory.reviewSnapshot": ["memory:read", "memory:write"],
    "memory.reviewReceipt": ["memory:read"],
  };
  for (const name of Object.keys(memoryReadScopes)) {
    const matches = tools.filter((tool) => tool.name === name);
    assert.equal(matches.length, 1, name);
    assert.match(matches[0].description, /\[Pandora risk: read\]$/);
  }
  assert.equal(tools.some((tool) => tool.name === "memory.reviewCandidate"), false);
  const reviewPlans = tools.filter((tool) => tool.name === "pandora_plan_memory_reviewCandidate");
  assert.equal(reviewPlans.length, 1);
  assert.match(reviewPlans[0].description, /does not execute the operation until an authorized approval and execution call occur/);
  assert.equal(reviewPlans[0].inputSchema.additionalProperties, false);
  for (const field of ["expectedFingerprint", "expectedSnapshotSha256", "expectedReviewVersion", "decision", "idempotencyKey"]) {
    assert.ok(reviewPlans[0].inputSchema.required.includes(field), field);
  }

  const providerCatalog = await invoke(handler, {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}` },
    body: {
      jsonrpc: "2.0", id: 23, method: "tools/call",
      params: { name: "pandora_tool_catalog", arguments: {} },
    },
  });
  assert.equal(providerCatalog.statusCode, 200);
  const providerTools = providerCatalog.body.result.structuredContent.tools;
  for (const [name, requiredProviderScopes] of Object.entries(memoryReadScopes)) {
    const entries = providerTools.filter((tool) => tool.name === name);
    assert.equal(entries.length, 1, name);
    const { description: _description, ...policy } = entries[0];
    assert.deepEqual(policy, {
      name, provider: "memory", risk: "read", mutation: false,
      scope: "project", requiredProviderScopes,
    });
  }
  const reviewEntries = providerTools.filter((tool) => tool.name === "memory.reviewCandidate");
  assert.equal(reviewEntries.length, 1);
  const { description: _reviewDescription, ...reviewPolicy } = reviewEntries[0];
  assert.deepEqual(reviewPolicy, {
    name: "memory.reviewCandidate", provider: "memory", risk: "write", mutation: true,
    scope: "project", requiredProviderScopes: ["memory:read", "memory:write"],
  });

  const catalog = await invoke(handler, {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}` },
    body: {
      jsonrpc: "2.0",
      id: 22,
      method: "tools/call",
      params: { name: "pandora_capability_catalog", arguments: {} },
    },
  });
  assert.equal(catalog.statusCode, 200);
  assert.equal(catalog.body.result.structuredContent.packCount, 48);
  assert.equal(catalog.body.result.structuredContent.capabilityCount, 377);
  assert.equal(catalog.body.result.structuredContent.catalogPresenceGrantsAuthority, false);
});

test("skill runtime exposes 195 governed skills and generated skill bodies", async () => {
  const accessToken = "skill-runtime-test-access-token";
  const handler = handlerWith({
    async authenticate() {
      return {
        userId: USER_ID,
        accessToken,
        scopes: ["openid", "pandora:read"],
        scopeClaimsPresent: true,
        aal: "aal1",
      };
    },
  });

  const catalog = await invoke(handler, {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}` },
    body: {
      jsonrpc: "2.0",
      id: 24,
      method: "tools/call",
      params: { name: "pandora_skill_catalog", arguments: {} },
    },
  });
  assert.equal(catalog.statusCode, 200);
  assert.equal(catalog.body.result.structuredContent.count, 195);
  assert.equal(catalog.body.result.structuredContent.staticCoreSkillCount, 51);
  assert.equal(catalog.body.result.structuredContent.generatedCapabilitySkillCount, 144);
  assert.equal(catalog.body.result.structuredContent.grantsMutation, false);

  const routed = await invoke(handler, {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}` },
    body: {
      jsonrpc: "2.0",
      id: 25,
      method: "tools/call",
      params: {
        name: "pandora_skill_route",
        arguments: { intent: "hospitality reservation guest operations", limit: 8 },
      },
    },
  });
  assert.equal(routed.statusCode, 200);
  assert.equal(routed.body.result.structuredContent.grantsMutation, false);
  assert.ok(routed.body.result.structuredContent.selected.length > 0);

  const loaded = await invoke(handler, {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}` },
    body: {
      jsonrpc: "2.0",
      id: 26,
      method: "tools/call",
      params: {
        name: "pandora_skill_load",
        arguments: { skillId: "discover-hospitality-capabilities" },
      },
    },
  });
  assert.equal(loaded.statusCode, 200);
  assert.equal(loaded.body.result.structuredContent.generatedCapabilitySkill, true);
  assert.equal(loaded.body.result.structuredContent.governanceEmbedded, true);
  assert.equal(loaded.body.result.structuredContent.grantsMutation, false);
  assert.match(loaded.body.result.structuredContent.body, /## Pandora governance contract/);
});

test("capability fabric tools require pandora:read", async () => {
  const accessToken = "capability-scope-test-access-token";
  const handler = handlerWith({
    async authenticate() {
      return {
        userId: USER_ID,
        accessToken,
        scopes: ["openid", "pandora:plan"],
        scopeClaimsPresent: true,
        aal: "aal1",
      };
    },
  });

  const response = await invoke(handler, {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}` },
    body: {
      jsonrpc: "2.0",
      id: 23,
      method: "tools/call",
      params: {
        name: "pandora_capability_readiness",
        arguments: { capability: "git.read" },
      },
    },
  });
  assert.equal(response.statusCode, 403);
  assert.equal(response.headers["www-authenticate"], 'Bearer error="insufficient_scope", scope="pandora:read"');
});

test("unregistered legacy tool names are treated as unknown tools, not aliases", async () => {
  const accessToken = "legacy-tool-rejection-test-access-token";
  const handler = handlerWith({
    async authenticate() {
      return {
        userId: USER_ID,
        accessToken,
        scopes: MCP_SCOPES,
        scopeClaimsPresent: true,
        aal: "aal1",
      };
    },
  });

  for (const [id, name] of [
    [80, "projectos_tool_catalog"],
    [81, "projectos_plan_github_write_repository_api"],
  ]) {
    const response = await invoke(handler, {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}` },
      body: {
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name, arguments: {} },
      },
    });
    assert.equal(response.statusCode, 400, name);
    assert.deepEqual(response.body.error, {
      code: -32000,
      message: `Unknown Pandora MCP tool: ${name}`,
    }, name);
  }
});



test("Vercel workload identity is captured before privileged caller headers are scrubbed", async () => {
  const contextSymbol = Symbol.for("@vercel/request-context");
  const previousContext = globalThis[contextSymbol];
  const previousEnvironmentToken = process.env.VERCEL_OIDC_TOKEN;
  const tokenHeader = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const tokenPayload = Buffer.from(JSON.stringify({
    exp: Math.floor(Date.now() / 1000) + 3600,
  })).toString("base64url");
  const platformToken = `${tokenHeader}.${tokenPayload}.platform-signature`;
  const accessToken = "pandora-mcp-oidc-capture-test-access-token";
  const headers = {
    authorization: `Bearer ${accessToken}`,
    "x-vercel-oidc-token": platformToken,
  };
  let observedWorkloadToken;
  delete process.env.VERCEL_OIDC_TOKEN;
  globalThis[contextSymbol] = {
    get() {
      return { headers };
    },
  };
  try {
    const handler = createPandoraMcpHandler({
      organizationId: ORGANIZATION_ID,
      authenticator: {
        async authenticate(header) {
          assert.equal(header, `Bearer ${accessToken}`);
          return {
            userId: USER_ID,
            accessToken,
            scopes: IDENTITY_SCOPES,
            scopeClaimsPresent: true,
          };
        },
      },
      membershipResolver: {
        async resolve() {
          return { organizationId: ORGANIZATION_ID, userId: USER_ID, role: "owner" };
        },
      },
      ledger: {
        async listPlans(token) {
          observedWorkloadToken = token;
          return [];
        },
      },
    });
    const response = await invoke(handler, {
      method: "POST",
      headers,
      body: {
        jsonrpc: "2.0",
        id: 91,
        method: "tools/call",
        params: { name: "pandora_list_plans", arguments: {} },
      },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(observedWorkloadToken, platformToken);
    assert.equal(headers["x-vercel-oidc-token"], undefined);
  } finally {
    if (previousContext === undefined) delete globalThis[contextSymbol];
    else globalThis[contextSymbol] = previousContext;
    if (previousEnvironmentToken === undefined) delete process.env.VERCEL_OIDC_TOKEN;
    else process.env.VERCEL_OIDC_TOKEN = previousEnvironmentToken;
  }
});

test("MCP catch logging exposes safe failure metadata without logging exception messages", async () => {
  const secretLikeMessage = "do-not-log-this-sensitive-upstream-detail";
  const captured = [];
  const originalError = console.error;
  console.error = (...args) => captured.push(args);
  try {
    const handler = handlerWith({
      async authenticate() {
        throw Object.assign(new Error(secretLikeMessage), {
          status: 503,
          code: "project_not_allowed",
        });
      },
    });
    const response = await invoke(handler, {
      method: "POST",
      headers: { authorization: "Bearer pandora-mcp-safe-log-test-access-token" },
      body: { jsonrpc: "2.0", id: 92, method: "initialize", params: {} },
    });
    assert.equal(response.statusCode, 503);
    assert.equal(captured.length, 1);
    const logged = JSON.stringify(captured);
    assert.match(logged, /project_not_allowed/);
    assert.match(logged, /status/);
    assert.doesNotMatch(logged, new RegExp(secretLikeMessage));
  } finally {
    console.error = originalError;
  }
});
