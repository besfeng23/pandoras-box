const assert = require("node:assert/strict");
const test = require("node:test");

const {
  VercelConnectUserBroker,
  VercelConnectUserError,
} = require("../../../src/operator/vercel-connect-user.js");

const USER_ID = "e5f5744e-554b-4f92-aad2-3f58ae6a33ad";\nconst PROFILE_ID = "M5IVyTc8kD8ISMgLz72ojNc2";
const PLATFORM_TOKEN = "trusted-platform-workload-token-".padEnd(96, "t");
const PROVIDER_TOKEN = "provider-user-token-that-must-never-leave-the-server";
const CONNECTOR = "supabase/777";

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("Vercel Connect probe binds exact Pandora user and keeps provider token server-side", async () => {
  const calls = [];
  const broker = new VercelConnectUserBroker({
    connector: CONNECTOR,
    subjectId: USER_ID,
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      if (calls.length === 1) {
        return jsonResponse(200, {
          token: PROVIDER_TOKEN,
          tokenId: "tok_123",
          expiresAt: Date.now() + 60_000,
        });
      }
      return jsonResponse(200, {
        sub: USER_ID,
        email: "owner@example.com",
        email_verified: true,
      });
    },
  });

  const result = await broker.probe({
    userId: USER_ID,
    vercelOidcToken: PLATFORM_TOKEN,
  });

  assert.deepEqual(result, { subjectId: USER_ID, emailVerified: false });
  assert.equal("token" in result, false);
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    "https://api.vercel.com/v1/connect/token/supabase%2F777",
  );
  assert.equal(calls[0].options.headers.authorization, "Bearer " + PLATFORM_TOKEN);
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    subject: { type: "user", id: USER_ID },
  });
  assert.equal(
    calls[1].options.headers.authorization,
    "Bearer " + PROVIDER_TOKEN,
  );
});

test("configured Vercel profile subject overrides the application user UUID", async () => {
  let requestBody;
  const broker = new VercelConnectUserBroker({
    connector: CONNECTOR,
    subjectId: PROFILE_ID,
    fetchImpl: async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return jsonResponse(200, { token: PROVIDER_TOKEN });
    },
  });

  const result = await broker.probe({
    userId: USER_ID,
    vercelOidcToken: PLATFORM_TOKEN,
  });
  assert.deepEqual(result, { subjectId: PROFILE_ID, emailVerified: false });
  assert.deepEqual(requestBody, {
    subject: { type: "user", id: PROFILE_ID },
  });
});

test("Vercel Connect 4xx token response becomes an authorization-required state", async () => {
  const broker = new VercelConnectUserBroker({
    subjectId: USER_ID,
    fetchImpl: async () =>
      jsonResponse(422, {
        error: {
          code: "user_authorization_required",
          message: "User authorization is required",
        },
      }),
  });

  await assert.rejects(
    broker.probe({ userId: USER_ID, vercelOidcToken: PLATFORM_TOKEN }),
    (error) =>
      error instanceof VercelConnectUserError
      && error.code === "VERCEL_CONNECT_USER_NOT_READY"
      && error.status === 409,
  );
});

test("generic Vercel authentication failures do not become consent states", async () => {
  const broker = new VercelConnectUserBroker({
    subjectId: USER_ID,
    fetchImpl: async () =>
      jsonResponse(401, {
        error: { code: "unauthorized", message: "Not authorized" },
      }),
  });

  await assert.rejects(
    broker.probe({ userId: USER_ID, vercelOidcToken: PLATFORM_TOKEN }),
    (error) =>
      error instanceof VercelConnectUserError
      && error.code === "VERCEL_CONNECT_TOKEN_UNAVAILABLE"
      && error.status === 503,
  );
});

test("Vercel Connect authorization uses exact user and bounded HTTPS return URL", async () => {
  const calls = [];
  const broker = new VercelConnectUserBroker({
    subjectId: USER_ID,
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      return jsonResponse(200, {
        url: "https://vercel.com/connect/authorize/example",
        request: "req_123",
      });
    },
  });

  const result = await broker.startAuthorization({
    userId: USER_ID,
    vercelOidcToken: PLATFORM_TOKEN,
    returnUrl: "https://mcpmaster.vercel.app/?connect=pandoras-box",
  });

  assert.deepEqual(result, {
    url: "https://vercel.com/connect/authorize/example",
  });
  assert.equal("request" in result, false);
  assert.equal(
    calls[0].url,
    "https://api.vercel.com/v1/connect/authorize/mcpmaster.vercel.app%2Fpandoras-box",
  );
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    subject: { type: "user", id: USER_ID },
    returnUrl: "https://mcpmaster.vercel.app/?connect=pandoras-box",
  });
});

test("Vercel Connect rejects arbitrary non-user subjects before network access", async () => {
  let called = false;
  const broker = new VercelConnectUserBroker({
    subjectId: USER_ID,
    fetchImpl: async () => {
      called = true;
      return jsonResponse(200, {});
    },
  });

  await assert.rejects(
    broker.probe({
      userId: "bad subject",
      vercelOidcToken: PLATFORM_TOKEN,
    }),
    (error) =>
      error instanceof VercelConnectUserError
      && error.code === "VERCEL_CONNECT_SUBJECT_INVALID",
  );
  assert.equal(called, false);
});
