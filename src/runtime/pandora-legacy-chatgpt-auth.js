"use strict";

// This compatibility lane is separate from the dedicated Red Apple issuer.
// Decoded claims select a verifier only; the Edge function verifies the bearer,
// live OAuth session, exact migration binding, current user, and membership.
const LEGACY_ISSUER = "https://jcyqixttuebxqqfkjonq.supabase.co/auth/v1";
const LEGACY_CHATGPT_CLIENT_ID = "e96182a8-4253-4ecb-b380-2521b17556d1";
const BRIDGE_URL = "https://ezevdupejriywcwqaskl.supabase.co/functions/v1/pandora-mcp-legacy-auth";
const AUTHENTICATION = "legacy_chatgpt_migration";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ROLES = new Set(["owner", "admin", "operator", "member", "viewer"]);
const SCOPE = /^[a-z0-9:*._-]{1,128}$/i;
const MAX_RESPONSE_BYTES = 16 * 1024;
const certifiedMemberships = new WeakMap();

class LegacyChatGptAuthenticationError extends Error {
    constructor(message, status = 401) {
        super(message);
        this.name = "LegacyChatGptAuthenticationError";
        this.status = status;
    }
}

function routingClaims(authorization) {
    if (typeof authorization !== "string") return undefined;
    const match = /^Bearer\s+([^\s]+)$/i.exec(authorization.trim());
    if (!match || match[1].length < 20 || match[1].length > 8192) return undefined;
    const parts = match[1].split(".");
    if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) return undefined;
    try {
        const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
        if (!claims || typeof claims !== "object" || Array.isArray(claims)
            || claims.iss !== LEGACY_ISSUER
            || claims.client_id !== LEGACY_CHATGPT_CLIENT_ID
            || typeof claims.sub !== "string" || !UUID.test(claims.sub)) return undefined;
        return { accessToken: match[1], subject: claims.sub };
    } catch {
        return undefined;
    }
}

function unavailable() {
    return new LegacyChatGptAuthenticationError("The legacy authentication service is unavailable", 503);
}

async function boundedJson(response) {
    const length = Number(response.headers.get("content-length"));
    if (Number.isFinite(length) && length > MAX_RESPONSE_BYTES) throw unavailable();
    const reader = response.body?.getReader();
    if (!reader) throw unavailable();
    let size = 0;
    const chunks = [];
    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > MAX_RESPONSE_BYTES) {
                await reader.cancel();
                throw unavailable();
            }
            chunks.push(Buffer.from(value));
        }
        return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
        throw unavailable();
    } finally {
        reader.releaseLock();
    }
}

function verifiedResponse(record, subject, organizationId) {
    if (!record || typeof record !== "object" || Array.isArray(record)
        || record.authentication !== AUTHENTICATION
        || record.legacyClientId !== LEGACY_CHATGPT_CLIENT_ID
        || record.legacySubject !== subject
        || record.organizationId !== organizationId
        || typeof record.userId !== "string" || !UUID.test(record.userId)
        || !ROLES.has(record.role)
        || !Array.isArray(record.scopes) || record.scopes.length > 64
        || !record.scopes.every((scope) => typeof scope === "string" && SCOPE.test(scope))
        || typeof record.scopeClaimsPresent !== "boolean"
        || ![null, "aal1", "aal2"].includes(record.aal)) throw unavailable();
    const identity = Object.freeze({
        userId: record.userId,
        scopes: Object.freeze([...new Set(record.scopes)]),
        scopeClaimsPresent: record.scopeClaimsPresent,
        ...(record.aal ? { aal: record.aal } : {}),
    });
    certifiedMemberships.set(identity, Object.freeze({
        organizationId,
        userId: record.userId,
        role: record.role,
    }));
    return identity;
}

function legacyChatGptMembership(identity) {
    return identity && typeof identity === "object" ? certifiedMemberships.get(identity) : undefined;
}

function createPandoraLegacyChatGptBridge(options = {}) {
    // An absent or malformed feature flag must never enable another issuer.
    const enabled = options.enabled === true;
    const fetchFn = options.fetchFn ?? fetch;
    // Outlast the Edge verifier's bounded OIDC, session, and identity reads.
    const timeoutMs = options.timeoutMs ?? 20000;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 500 || timeoutMs > 20000) {
        throw new Error("Legacy authentication timeout must be between 500 and 20000 milliseconds");
    }
    return Object.freeze({
        isCandidate(authorization) {
            return enabled && Boolean(routingClaims(authorization));
        },
        async authenticate(authorization, context) {
            const candidate = enabled ? routingClaims(authorization) : undefined;
            if (!candidate) throw new LegacyChatGptAuthenticationError("A supported legacy ChatGPT bearer is required");
            if (!context || typeof context.organizationId !== "string" || !UUID.test(context.organizationId)
                || typeof context.workloadToken !== "function") throw unavailable();
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), timeoutMs);
            try {
                const token = await context.workloadToken();
                if (typeof token !== "string" || !token.trim() || /\s/.test(token.trim())) throw unavailable();
                const response = await fetchFn(BRIDGE_URL, {
                    method: "POST",
                    headers: {
                        accept: "application/json",
                        "content-type": "application/json",
                        authorization: `Bearer ${token.trim()}`,
                        "x-pandora-legacy-authorization": `Bearer ${candidate.accessToken}`,
                    },
                    body: "{}",
                    redirect: "error",
                    cache: "no-store",
                    signal: controller.signal,
                });
                if (response.status === 401) {
                    throw new LegacyChatGptAuthenticationError("The legacy ChatGPT bearer is invalid, expired, or revoked");
                }
                if (response.status === 403) {
                    throw new LegacyChatGptAuthenticationError("An active linked Pandora membership is required", 403);
                }
                if (!response.ok) throw unavailable();
                return verifiedResponse(await boundedJson(response), candidate.subject, context.organizationId);
            } catch (error) {
                if (error instanceof LegacyChatGptAuthenticationError) throw error;
                throw unavailable();
            } finally {
                clearTimeout(timeout);
            }
        },
    });
}

module.exports = { createPandoraLegacyChatGptBridge, legacyChatGptMembership };
