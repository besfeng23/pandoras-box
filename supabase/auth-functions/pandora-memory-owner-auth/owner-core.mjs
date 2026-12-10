import {
  BridgeError,
  createLegacyAuthHandler,
  decodeLegacyCandidate,
  LEGACY_ISSUER,
  LEGACY_CLIENT_ID,
  CURRENT_ORIGIN,
  CURRENT_ORGANIZATION_ID,
} from "./legacy-bridge-core.mjs";

export { CURRENT_ORIGIN, CURRENT_ORGANIZATION_ID, LEGACY_ISSUER, LEGACY_CLIENT_ID };
export const AUTH_ISSUER = `${CURRENT_ORIGIN}/auth/v1`;
export const LIMITS = Object.freeze({ requestBytes: 256, tokenBytes: 8192, totalMs: 10000, providerMs: 4000, requestMs: 2000 });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const AUDIENCES = new Set(["authenticated", "https://mcpmaster.vercel.app/mcp"]);
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isUuid = (value) => typeof value === "string" && UUID.test(value);
const error = (status = 503, code = "verification_unavailable") => new BridgeError(status, code);
const deny = (status = 401, code = "unauthorized") => { throw error(status, code); };
const ERROR_STATUSES = Object.freeze({ invalid_request: 400, unauthorized: 401,
  owner_required: 403, not_allowed: 403, request_timeout: 408,
  request_too_large: 413, verification_unavailable: 503 });

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

function cancel(streamOrReader) {
  try { Promise.resolve(streamOrReader?.cancel()).catch(() => {}); } catch { /* Cleanup must not extend the deadline. */ }
}

class Budget {
  constructor(milliseconds) {
    this.deadline = Date.now() + milliseconds;
    this.controller = new AbortController();
  }
  remaining() { return Math.max(0, this.deadline - Date.now()); }
  close() { this.controller.abort(); }
  async run(operation, maximumMs = this.remaining(), failure = error()) {
    if (this.controller.signal.aborted || this.remaining() <= 0 || maximumMs <= 0) throw failure;
    return await new Promise((resolve, reject) => {
      let settled = false;
      let timer;
      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.controller.signal.removeEventListener("abort", aborted);
        callback(value);
      };
      const aborted = () => finish(reject, failure);
      this.controller.signal.addEventListener("abort", aborted, { once: true });
      timer = setTimeout(() => { finish(reject, failure); this.close(); }, Math.min(maximumMs, this.remaining()));
      Promise.resolve().then(() => {
        if (this.controller.signal.aborted) throw failure;
        return operation();
      }).then((value) => finish(resolve, value), (cause) => finish(reject, cause));
    });
  }
}

function declaredLength(headers, maximum, failure) {
  const value = headers.get("content-length");
  if (value === null) return;
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw failure;
  if (Number(value) > maximum) throw failure;
}

async function readBounded(body, maximum, budget, maximumMs, failure, overflow = failure) {
  if (!body) return "";
  const reader = body.getReader();
  const deadline = Date.now() + maximumMs;
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const remaining = Math.max(0, deadline - Date.now());
      const { done, value } = await budget.run(() => reader.read(), remaining, failure);
      if (done) break;
      if (!(value instanceof Uint8Array)) throw failure;
      length += value.byteLength;
      if (length > maximum) throw overflow;
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } finally {
    cancel(reader);
    try { reader.releaseLock(); } catch { /* A non-cooperative stream is already abandoned. */ }
  }
}

function bearer(header) {
  if (typeof header !== "string" || header.length > LIMITS.tokenBytes + 7) deny();
  const match = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i.exec(header);
  if (!match || match[1].length > LIMITS.tokenBytes) deny();
  return match[1];
}

function decodePart(part) {
  try {
    const encoded = part.replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Uint8Array.from(atob(encoded.padEnd(Math.ceil(encoded.length / 4) * 4, "=")), (value) => value.charCodeAt(0));
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!isRecord(value)) deny();
    return value;
  } catch { return deny(); }
}

// Claims select one fixed verifier. They become trusted only after that Auth
// server verifies this exact bearer and returns the matching live subject.
function candidateClaims(token, now) {
  const parts = token.split(".");
  const header = decodePart(parts[0]);
  if (!["ES256", "RS256", "HS256"].includes(header.alg)) deny();
  const claims = decodePart(parts[1]);
  if (claims.iss === LEGACY_ISSUER) return decodeLegacyCandidate(token, now);
  const audiences = typeof claims.aud === "string" ? [claims.aud] : claims.aud;
  const seconds = Math.floor(now / 1000);
  if (claims.iss !== AUTH_ISSUER || !isUuid(claims.sub) || !isUuid(claims.session_id)
    || !isUuid(claims.client_id) || !Array.isArray(audiences) || audiences.length !== 1 || !AUDIENCES.has(audiences[0])
    || !Number.isSafeInteger(claims.exp) || claims.exp <= seconds
    || !Number.isSafeInteger(claims.iat) || claims.iat <= 0 || claims.iat > seconds + 30 || claims.exp <= claims.iat
    || (claims.nbf !== undefined && (!Number.isSafeInteger(claims.nbf) || claims.nbf > seconds))) deny();
  return claims;
}

function providerRoute(url) {
  if (url.username || url.password || url.hash || url.port || url.protocol !== "https:") deny(503, "verification_unavailable");
  if (url.toString() === `${LEGACY_ISSUER}/oauth/userinfo`) return 16384;
  if (url.origin !== CURRENT_ORIGIN) deny(503, "verification_unavailable");
  if (url.pathname === "/auth/v1/oauth/userinfo" && !url.search) return 16384;
  if (/^\/auth\/v1\/admin\/users\/[0-9a-f-]{36}$/i.test(url.pathname) && !url.search) return 65536;
  if (["/rest/v1/pandora_mcp_memberships", "/rest/v1/pandora_mcp_legacy_identity_bindings"].includes(url.pathname)) return 8192;
  return deny(503, "verification_unavailable");
}

function boundedFetch(fetchImpl, budget) {
  return async (input, init = {}) => {
    const url = new URL(input);
    const maximum = providerRoute(url);
    if ((init.method ?? "GET") !== "GET" || init.body !== undefined) deny(503, "verification_unavailable");
    const deadline = Date.now() + LIMITS.providerMs;
    let response;
    try {
      response = await budget.run(() => {
        const pending = Promise.resolve(fetchImpl(url.toString(), { ...init, method: "GET", redirect: "error", cache: "no-store", signal: budget.controller.signal }));
        pending.then((late) => { if (budget.controller.signal.aborted) cancel(late?.body); }, () => {});
        return pending;
      }, LIMITS.providerMs);
      if (response.redirected || response.status >= 300 && response.status < 400) throw error();
      if (!response.ok) {
        cancel(response.body);
        return new Response(null, { status: response.status });
      }
      declaredLength(response.headers, maximum, error());
      const type = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      if (type !== "application/json") throw error();
      const raw = await readBounded(response.body, maximum, budget, Math.max(0, deadline - Date.now()), error());
      JSON.parse(raw);
      return new Response(raw, { status: response.status, headers: { "content-type": "application/json" } });
    } catch {
      cancel(response?.body);
      throw error();
    }
  };
}

function serviceConfig(getServiceConfig) {
  const config = getServiceConfig();
  if (!config || config.supabaseUrl !== CURRENT_ORIGIN || typeof config.key !== "string" || !config.key) throw error();
  return config;
}

function currentMembershipUrl(subject) {
  const url = new URL("/rest/v1/pandora_mcp_memberships", CURRENT_ORIGIN);
  for (const [key, value] of Object.entries({ select: "organization_id,user_id,role,status", organization_id: `eq.${CURRENT_ORGANIZATION_ID}`, user_id: `eq.${subject}`, status: "eq.active", limit: "2" })) url.searchParams.set(key, value);
  return url.toString();
}

async function verifyModern(claims, token, fetchRead, getServiceConfig, now) {
  const userinfo = await fetchRead(`${AUTH_ISSUER}/oauth/userinfo`, { headers: { accept: "application/json", authorization: `Bearer ${token}` } });
  if (userinfo.status === 401 || userinfo.status === 403) deny();
  if (userinfo.status !== 200) throw error();
  const verified = await userinfo.json();
  if (!isRecord(verified)) throw error();
  if (verified.sub !== claims.sub) deny();
  // Userinfo verifies the signed OAuth token and its live session. Private
  // service reads begin only after that exact subject has been established.
  const config = serviceConfig(getServiceConfig);
  const headers = { accept: "application/json", apikey: config.key, authorization: `Bearer ${config.key}` };
  const [memberResponse, userResponse] = await Promise.all([
    fetchRead(currentMembershipUrl(claims.sub), { headers }),
    fetchRead(`${AUTH_ISSUER}/admin/users/${claims.sub}`, { headers }),
  ]);
  if (memberResponse.status !== 200 || ![200, 404].includes(userResponse.status)) throw error();
  if (userResponse.status === 404) deny(403, "owner_required");
  const members = await memberResponse.json();
  const payload = await userResponse.json();
  if (!Array.isArray(members) || members.length > 1) throw error();
  const member = members[0];
  if (!isRecord(member) || member.user_id !== claims.sub || member.organization_id !== CURRENT_ORGANIZATION_ID
    || member.role !== "owner" || member.status !== "active") deny(403, "owner_required");
  const user = isRecord(payload?.user) ? payload.user : payload;
  if (!isRecord(user) || user.id !== claims.sub || user.deleted_at != null || user.is_anonymous !== false
    || typeof user.email_confirmed_at !== "string" || !Number.isFinite(Date.parse(user.email_confirmed_at))
    || user.banned_until != null && (!Number.isFinite(Date.parse(user.banned_until)) || Date.parse(user.banned_until) > now)) deny(403, "owner_required");
  return claims.sub;
}

export function createOwnerAuthHandler({ verifyWorkload, getServiceConfig, fetchImpl = fetch, now = Date.now, timeoutMs = LIMITS.totalMs }) {
  if (typeof verifyWorkload !== "function" || typeof getServiceConfig !== "function" || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > LIMITS.totalMs) throw new Error("Invalid owner-verifier dependencies");
  return async (request) => {
    const budget = new Budget(timeoutMs);
    try {
      if (request.method !== "POST") return jsonResponse(405, { ok: false, error: "method_not_allowed" });
      if (request.headers.has("origin") || new URL(request.url).search) deny(403, "not_allowed");
      const workload = bearer(request.headers.get("authorization"));
      const ownerToken = bearer(request.headers.get("x-pandora-owner-authorization"));
      try { await budget.run(() => verifyWorkload(workload)); }
      catch (cause) { if (cause instanceof BridgeError && cause.status === 503) throw cause; deny(); }
      const type = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      if (type !== "application/json" || request.headers.has("content-encoding") && request.headers.get("content-encoding") !== "identity") deny(400, "invalid_request");
      declaredLength(request.headers, LIMITS.requestBytes, error(413, "request_too_large"));
      let body;
      try { body = JSON.parse(await readBounded(request.body, LIMITS.requestBytes, budget, LIMITS.requestMs, error(408, "request_timeout"), error(413, "request_too_large"))); }
      catch (cause) {
        if (cause instanceof BridgeError) throw cause;
        deny(400, "invalid_request");
      }
      if (!isRecord(body) || Object.keys(body).length !== 0) deny(400, "invalid_request");
      const claims = candidateClaims(ownerToken, now());
      const fetchRead = boundedFetch(fetchImpl, budget);
      let subject;
      let authentication;
      if (claims.iss === LEGACY_ISSUER) {
        const legacy = createLegacyAuthHandler({
          // The exact workload was independently verified above. Reusing this
          // per-request proof does not accept a new identity or caller claim.
          verifyWorkload: async (token) => { if (token !== workload) deny(); },
          getServiceConfig: () => serviceConfig(getServiceConfig), fetchImpl: fetchRead, now,
        });
        const response = await budget.run(() => legacy(new Request(`${CURRENT_ORIGIN}/functions/v1/pandora-mcp-legacy-auth`, {
          method: "POST", headers: { authorization: `Bearer ${workload}`, "x-pandora-legacy-authorization": `Bearer ${ownerToken}`, "content-type": "application/json" }, body: "{}",
        })));
        if (response.status === 401) deny();
        if (response.status === 403) deny(403, "owner_required");
        if (!response.ok) throw error();
        const value = await response.json();
        if (!isRecord(value) || value.authentication !== "legacy_chatgpt_migration"
          || value.legacySubject !== claims.sub || value.legacyClientId !== LEGACY_CLIENT_ID
          || value.organizationId !== CURRENT_ORGANIZATION_ID || !isUuid(value.userId)) throw error();
        if (value.role !== "owner") deny(403, "owner_required");
        subject = value.userId;
        authentication = "legacy_chatgpt_migration";
      } else {
        subject = await verifyModern(claims, ownerToken, fetchRead, getServiceConfig, now());
        authentication = "dedicated_oauth";
      }
      if (budget.controller.signal.aborted || budget.remaining() <= 0) throw error();
      return jsonResponse(200, { ok: true, auth_issuer: AUTH_ISSUER, auth_subject: subject,
        organization_id: CURRENT_ORGANIZATION_ID, role: "owner", verified_at: new Date(now()).toISOString(), authentication });
    } catch (cause) {
      const known = cause instanceof BridgeError && Object.hasOwn(ERROR_STATUSES, cause.code)
        && ERROR_STATUSES[cause.code] === cause.status;
      return jsonResponse(known ? cause.status : 503, { ok: false, error: known ? cause.code : "verification_unavailable" });
    } finally { budget.close(); cancel(request.body); }
  };
}
