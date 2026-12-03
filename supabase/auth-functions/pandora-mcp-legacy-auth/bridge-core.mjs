// This read-only bridge preserves one explicitly registered legacy ChatGPT
// client's identity while authorization remains in the dedicated Auth project.
// A binding is an administrative account link, never an email-based match.
export const LEGACY_ISSUER = "https://jcyqixttuebxqqfkjonq.supabase.co/auth/v1";
export const LEGACY_CLIENT_ID = "e96182a8-4253-4ecb-b380-2521b17556d1";
export const CURRENT_ORIGIN = "https://ezevdupejriywcwqaskl.supabase.co";
export const CURRENT_ORGANIZATION_ID = "2270b266-59da-4c39-bfd9-9f8d08352af0";
const LEGACY_USERINFO_URL = `${LEGACY_ISSUER}/oauth/userinfo`;
const MAX_TOKEN_BYTES = 8192;
const MAX_REQUEST_BYTES = 256;
const PROVIDER_TIMEOUT_MS = 4000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MEMBER_ROLES = new Set(["owner", "admin", "operator", "member", "viewer"]);
const LEGACY_AUDIENCES = new Set(["authenticated", "https://mcpmaster.vercel.app/mcp"]);
const SCOPE = /^[a-z0-9:*._-]{1,128}$/i;

export class BridgeError extends Error {
  constructor(status, code) {
    super(code);
    this.name = "BridgeError";
    this.status = status;
    this.code = code;
  }
}

function deny(status = 401, code = "unauthorized") {
  throw new BridgeError(status, code);
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isUuid(value) {
  return typeof value === "string" && UUID.test(value);
}

function bearer(header) {
  if (typeof header !== "string" || header.length > MAX_TOKEN_BYTES + 7) deny();
  const match = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i.exec(header);
  if (!match || match[1].length > MAX_TOKEN_BYTES) deny();
  return match[1];
}

function decodePart(value) {
  try {
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
    const result = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!isRecord(result)) deny();
    return result;
  } catch {
    return deny();
  }
}

// These values only select the fixed verification path. They become trusted
// only after Supabase verifies this exact bearer and returns the same subject.
export function decodeLegacyCandidate(token, nowMilliseconds) {
  const parts = token.split(".");
  if (parts.length !== 3 || token.length > MAX_TOKEN_BYTES) deny();
  const header = decodePart(parts[0]);
  if (!["ES256", "RS256", "HS256"].includes(header.alg)) deny();
  const claims = decodePart(parts[1]);
  const audiences = typeof claims.aud === "string" ? [claims.aud] : claims.aud;
  const nowSeconds = Math.floor(nowMilliseconds / 1000);
  if (claims.iss !== LEGACY_ISSUER || claims.client_id !== LEGACY_CLIENT_ID
    || !Array.isArray(audiences) || audiences.length !== 1 || !LEGACY_AUDIENCES.has(audiences[0])
    || !isUuid(claims.sub) || !isUuid(claims.session_id)
    || !Number.isSafeInteger(claims.exp) || claims.exp <= nowSeconds
    || !Number.isSafeInteger(claims.iat) || claims.iat <= 0 || claims.iat > nowSeconds + 30
    || claims.exp <= claims.iat
    || (claims.nbf !== undefined && (!Number.isSafeInteger(claims.nbf) || claims.nbf > nowSeconds))) {
    deny();
  }
  return claims;
}

function verifiedScopeClaims(claims) {
  const scopeClaimsPresent = ["scope", "scp", "scopes"].some((key) => Object.hasOwn(claims, key));
  const scopes = [];
  for (const key of ["scope", "scp", "scopes"]) {
    if (!Object.hasOwn(claims, key)) continue;
    const value = claims[key];
    if ((key === "scope" && typeof value !== "string")
      || (key === "scopes" && !Array.isArray(value))) deny();
    const values = typeof value === "string" ? value.split(/\s+/).filter(Boolean) : value;
    if (!Array.isArray(values) || values.length > 64 || values.some((scope) => typeof scope !== "string" || !SCOPE.test(scope))) deny();
    scopes.push(...values);
  }
  if (scopes.length > 64) deny();
  return {
    scopes: [...new Set(scopes)],
    scopeClaimsPresent,
    aal: claims.aal === "aal1" || claims.aal === "aal2" ? claims.aal : null,
  };
}

async function readBounded(stream, maximumBytes, timeoutMs, status = 503) {
  if (!stream) return "";
  const reader = stream.getReader();
  let timeout;
  const chunks = [];
  let size = 0;
  try {
    const read = (async () => {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maximumBytes) deny(status, status === 413 ? "request_too_large" : "verification_unavailable");
        chunks.push(value);
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    })();
    return await Promise.race([
      read,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new BridgeError(status === 413 ? 408 : 503, "verification_unavailable")), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function boundedJsonFetch(fetchImpl, url, headers, maximumBytes = 16384) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  try {
    const result = await fetchImpl(url, {
      method: "GET",
      headers: { accept: "application/json", ...headers },
      redirect: "error",
      signal: controller.signal,
    });
    if (!result.ok) {
      await result.body?.cancel().catch(() => {});
      return { status: result.status, body: null };
    }
    const length = Number(result.headers.get("content-length") ?? "0");
    if (Number.isFinite(length) && length > maximumBytes) {
      await result.body?.cancel().catch(() => {});
      deny(503, "verification_unavailable");
    }
    const raw = await readBounded(result.body, maximumBytes, PROVIDER_TIMEOUT_MS);
    return { status: result.status, body: JSON.parse(raw) };
  } catch {
    return deny(503, "verification_unavailable");
  } finally {
    clearTimeout(timer);
  }
}

function singleRow(result) {
  if (result.status !== 200 || !Array.isArray(result.body)) deny(503, "verification_unavailable");
  if (result.body.length !== 1 || !isRecord(result.body[0])) deny(403, "not_allowed");
  return result.body[0];
}

function serviceHeaders(key) {
  return { apikey: key, authorization: `Bearer ${key}` };
}

function queryUrl(path, parameters) {
  const url = new URL(path, CURRENT_ORIGIN);
  for (const [key, value] of Object.entries(parameters)) url.searchParams.set(key, value);
  return url.toString();
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

/**
 * Creates the read-only handler. The verifier is injected for deterministic
 * negative tests; production supplies signature-verified Vercel OIDC validation.
 * No bearer, service credential, raw provider response, or email is returned.
 */
export function createLegacyAuthHandler({ verifyWorkload, getServiceConfig, fetchImpl = fetch, now = Date.now }) {
  return async (request) => {
    try {
      if (request.method !== "POST") return jsonResponse(405, { ok: false, error: "method_not_allowed" });
      const workload = bearer(request.headers.get("authorization"));
      try {
        await verifyWorkload(workload);
      } catch (error) {
        if (error instanceof BridgeError && error.status === 503) throw error;
        deny();
      }

      const type = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      if (type !== "application/json") deny(400, "invalid_request");
      const length = Number(request.headers.get("content-length") ?? "0");
      if (Number.isFinite(length) && length > MAX_REQUEST_BYTES) deny(413, "request_too_large");
      let input;
      try {
        input = JSON.parse(await readBounded(request.body, MAX_REQUEST_BYTES, 2000, 413));
      } catch (error) {
        if (error instanceof BridgeError) throw error;
        deny(400, "invalid_request");
      }
      if (!isRecord(input) || Object.keys(input).length !== 0) deny(400, "invalid_request");

      const legacyToken = bearer(request.headers.get("x-pandora-legacy-authorization"));
      const claims = decodeLegacyCandidate(legacyToken, now());
      const userinfo = await boundedJsonFetch(fetchImpl, LEGACY_USERINFO_URL, { authorization: `Bearer ${legacyToken}` });
      if (userinfo.status === 401 || userinfo.status === 403) deny();
      if (userinfo.status !== 200 || !isRecord(userinfo.body)) deny(503, "verification_unavailable");
      if (userinfo.body.sub !== claims.sub) deny();
      // Supabase has now verified the exact token signature, existing user and
      // referenced session. Claim extraction is deliberately after that result.
      const scopeClaims = verifiedScopeClaims(claims);

      const config = getServiceConfig();
      if (!config || config.supabaseUrl !== CURRENT_ORIGIN || typeof config.key !== "string" || !config.key) {
        deny(503, "verification_unavailable");
      }
      const headers = serviceHeaders(config.key);
      const binding = singleRow(await boundedJsonFetch(fetchImpl,
        queryUrl("/rest/v1/pandora_mcp_legacy_identity_bindings", {
          select: "legacy_issuer,legacy_client_id,legacy_user_id,current_user_id,organization_id,status",
          legacy_issuer: `eq.${LEGACY_ISSUER}`,
          legacy_client_id: `eq.${LEGACY_CLIENT_ID}`,
          legacy_user_id: `eq.${claims.sub}`,
          status: "eq.active",
          limit: "2",
        }), headers, 8192));
      if (binding.legacy_issuer !== LEGACY_ISSUER || binding.legacy_client_id !== LEGACY_CLIENT_ID
        || binding.legacy_user_id !== claims.sub || binding.status !== "active"
        || binding.organization_id !== CURRENT_ORGANIZATION_ID || !isUuid(binding.current_user_id)) {
        deny(403, "not_allowed");
      }

      const [memberResult, userResult] = await Promise.all([
        boundedJsonFetch(fetchImpl, queryUrl("/rest/v1/pandora_mcp_memberships", {
          select: "organization_id,user_id,role,status",
          organization_id: `eq.${CURRENT_ORGANIZATION_ID}`,
          user_id: `eq.${binding.current_user_id}`,
          status: "eq.active",
          limit: "2",
        }), headers, 8192),
        boundedJsonFetch(fetchImpl, `${CURRENT_ORIGIN}/auth/v1/admin/users/${binding.current_user_id}`, headers, 65536),
      ]);
      const member = singleRow(memberResult);
      if (member.organization_id !== CURRENT_ORGANIZATION_ID || member.user_id !== binding.current_user_id
        || member.status !== "active" || !MEMBER_ROLES.has(member.role)) deny(403, "not_allowed");
      if (userResult.status === 404) deny(403, "not_allowed");
      if (userResult.status !== 200 || !isRecord(userResult.body)) deny(503, "verification_unavailable");
      const user = isRecord(userResult.body.user) ? userResult.body.user : userResult.body;
      if (user.id !== binding.current_user_id || user.deleted_at != null || user.is_anonymous === true
        || typeof user.email_confirmed_at !== "string" || !Number.isFinite(Date.parse(user.email_confirmed_at))) {
        deny(403, "not_allowed");
      }
      if (user.banned_until != null && (!Number.isFinite(Date.parse(user.banned_until)) || Date.parse(user.banned_until) > now())) {
        deny(403, "not_allowed");
      }

      return jsonResponse(200, {
        userId: binding.current_user_id,
        organizationId: CURRENT_ORGANIZATION_ID,
        role: member.role,
        legacySubject: claims.sub,
        legacyClientId: LEGACY_CLIENT_ID,
        authentication: "legacy_chatgpt_migration",
        ...scopeClaims,
      });
    } catch (error) {
      const known = error instanceof BridgeError;
      return jsonResponse(known ? error.status : 503, { ok: false, error: known ? error.code : "verification_unavailable" });
    }
  };
}
