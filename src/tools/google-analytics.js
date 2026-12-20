"use strict";

Object.defineProperty(exports, "__esModule", { value: true });
exports.googleAnalyticsTools = exports.GoogleAnalyticsMCPServer = exports.GoogleAnalyticsApiError = void 0;
exports.executeGoogleAnalyticsTool = executeGoogleAnalyticsTool;

const crypto_1 = require("node:crypto");
const zod_1 = require("zod");
const provider_execution_state_machine_js_1 = require("../runtime/provider-execution-state-machine.js");

const DATA_API_ORIGIN = "https://analyticsdata.googleapis.com";
const ADMIN_API_ORIGIN = "https://analyticsadmin.googleapis.com";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_ANALYTICS_SCOPE = "https://www.googleapis.com/auth/analytics.edit";
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RESPONSE_BYTES = 1_000_000;
const SAFE_SEGMENT_PATTERN = /^[A-Za-z0-9._:@~-]+$/;
const ALLOWED_REPORT_TYPES = new Set([
    "runReport",
    "runRealtimeReport",
    "runPivotReport",
    "batchRunReports",
    "getMetadata",
]);
const ALLOWED_ADMIN_VERSIONS = new Set(["v1beta", "v1alpha"]);

const AccountConfigurationSchema = zod_1.z.object({
    id: zod_1.z.string().regex(/^[a-z][a-z0-9_-]{1,63}$/),
    label: zod_1.z.string().min(1).max(160),
    authMode: zod_1.z.enum(["service_account", "oauth_refresh", "bearer"]).default("service_account"),
    credential: zod_1.z.string().min(10),
    defaultPropertyId: zod_1.z.string().regex(/^[0-9]+$/).optional(),
    allowedPropertyIds: zod_1.z.array(zod_1.z.string().regex(/^(?:\*|[0-9]+)$/)).default(["*"]),
    allowMutations: zod_1.z.boolean().default(false),
    grantedScopes: zod_1.z.array(zod_1.z.string().trim().min(1)).default([]),
});

const RuntimeConfigurationSchema = zod_1.z.object({
    accounts: zod_1.z.array(AccountConfigurationSchema).max(50),
    timeoutMs: zod_1.z.number().int().min(250).max(30_000).default(DEFAULT_TIMEOUT_MS),
    maxResponseBytes: zod_1.z.number().int().min(1024).max(2_000_000).default(DEFAULT_MAX_RESPONSE_BYTES),
}).superRefine((configuration, context) => {
    const ids = new Set();
    for (const account of configuration.accounts) {
        if (ids.has(account.id)) {
            context.addIssue({
                code: zod_1.z.ZodIssueCode.custom,
                path: ["accounts"],
                message: `duplicate Google Analytics account id: ${account.id}`,
            });
        }
        ids.add(account.id);
    }
});

class GoogleAnalyticsApiError extends Error {
    constructor(message, status) {
        super(message);
        this.name = "GoogleAnalyticsApiError";
        this.status = status;
    }
}
exports.GoogleAnalyticsApiError = GoogleAnalyticsApiError;

function localPolicyDenial(message, status = 403) {
    return (0, provider_execution_state_machine_js_1.markProviderOutcome)(
        new GoogleAnalyticsApiError(message, status),
        "failed_before_side_effects",
        "local_policy_denial",
    );
}

function validatePathSegments(pathSegments) {
    if (!Array.isArray(pathSegments) || pathSegments.length === 0 || pathSegments.length > 20) {
        throw localPolicyDenial("Google Analytics Admin API requires 1 to 20 safe pathSegments", 400);
    }
    return pathSegments.map((segment) => {
        if (typeof segment !== "string" || !segment || segment === "." || segment === ".." || !SAFE_SEGMENT_PATTERN.test(segment)) {
            throw localPolicyDenial(`Invalid Google Analytics path segment: ${String(segment)}`, 400);
        }
        return encodeURIComponent(segment);
    });
}

function appendQueryParams(url, query) {
    if (!query || typeof query !== "object" || Array.isArray(query)) return;
    for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null) continue;
        if (Array.isArray(value)) {
            for (const entry of value) {
                if (entry !== undefined && entry !== null) {
                    url.searchParams.append(key, String(entry));
                }
            }
        } else {
            url.searchParams.set(key, String(value));
        }
    }
}

function base64Url(input) {
    return Buffer.from(input).toString("base64url");
}

function buildServiceAccountJwt(serviceAccount) {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const payload = base64Url(JSON.stringify({
        iss: serviceAccount.client_email,
        scope: GOOGLE_ANALYTICS_SCOPE,
        aud: GOOGLE_TOKEN_URL,
        iat: nowSeconds,
        exp: nowSeconds + 3600,
    }));
    const unsigned = `${header}.${payload}`;
    const signer = (0, crypto_1.createSign)("RSA-SHA256");
    signer.update(unsigned, "utf8");
    const signature = signer.sign(serviceAccount.private_key, "base64url");
    return `${unsigned}.${signature}`;
}

class GoogleAnalyticsMCPServer {
    constructor(configuration, fetchFn = globalThis.fetch) {
        this.config = RuntimeConfigurationSchema.parse(configuration);
        this.fetchFn = fetchFn;
    }

    listAccounts() {
        return this.config.accounts.map((account) => ({
            id: account.id,
            label: account.label,
            authMode: account.authMode,
            ...(account.defaultPropertyId ? { defaultPropertyId: account.defaultPropertyId } : {}),
            allowedPropertyIds: [...account.allowedPropertyIds],
            allowMutations: account.allowMutations,
            grantedScopes: [...account.grantedScopes],
            credentialConfigured: Boolean(account.credential),
        }));
    }

    account(accountId) {
        const account = this.config.accounts.find((candidate) => candidate.id === accountId);
        if (!account) {
            throw localPolicyDenial(`Unknown Google Analytics account: ${accountId}`, 404);
        }
        return account;
    }

    resolvePropertyId(account, requestedPropertyId) {
        const raw = requestedPropertyId !== undefined && requestedPropertyId !== null
            ? String(requestedPropertyId).trim().replace(/^properties\//, "")
            : account.defaultPropertyId;
        if (!raw || !/^[0-9]+$/.test(raw)) {
            throw localPolicyDenial(`Valid numeric GA4 propertyId is required for account ${account.id}`, 400);
        }
        const allowed = account.allowedPropertyIds || [];
        if (!allowed.includes("*") && !allowed.includes(raw)) {
            throw localPolicyDenial(`Google Analytics account ${account.id} is not allowed to access property ${raw}`, 403);
        }
        return raw;
    }

    async resolveAccessToken(account) {
        if (account.authMode === "bearer") {
            return account.credential.trim();
        }
        let parsed;
        try {
            parsed = JSON.parse(account.credential);
        } catch {
            throw new GoogleAnalyticsApiError(`Google Analytics account ${account.id} credential must be valid JSON`, 500);
        }
        let params;
        if (account.authMode === "service_account") {
            if (typeof parsed?.client_email !== "string" || typeof parsed?.private_key !== "string") {
                throw new GoogleAnalyticsApiError(`Google Analytics service_account credential for ${account.id} requires client_email and private_key`, 500);
            }
            const assertion = buildServiceAccountJwt(parsed);
            params = new URLSearchParams({
                grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
                assertion,
            });
        } else {
            if (typeof parsed?.client_id !== "string" || typeof parsed?.client_secret !== "string" || typeof parsed?.refresh_token !== "string") {
                throw new GoogleAnalyticsApiError(`Google Analytics oauth_refresh credential for ${account.id} requires client_id, client_secret, and refresh_token`, 500);
            }
            params = new URLSearchParams({
                grant_type: "refresh_token",
                client_id: parsed.client_id,
                client_secret: parsed.client_secret,
                refresh_token: parsed.refresh_token,
            });
        }
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);
        try {
            const response = await this.fetchFn(GOOGLE_TOKEN_URL, {
                method: "POST",
                headers: {
                    "Content-Type": "application/x-www-form-urlencoded",
                    Accept: "application/json",
                },
                body: params.toString(),
                signal: controller.signal,
                redirect: "error",
            });
            const text = await response.text();
            let tokenPayload;
            try {
                tokenPayload = text ? JSON.parse(text) : null;
            } catch {
                tokenPayload = null;
            }
            if (!response.ok || typeof tokenPayload?.access_token !== "string" || !tokenPayload.access_token) {
                throw new GoogleAnalyticsApiError(`Google OAuth token exchange failed with ${response.status}`, response.status >= 400 ? response.status : 502);
            }
            return tokenPayload.access_token;
        } catch (error) {
            if (error instanceof GoogleAnalyticsApiError) throw error;
            if (error instanceof Error && error.name === "AbortError") {
                throw new GoogleAnalyticsApiError("Google OAuth token exchange timed out", 504);
            }
            throw new GoogleAnalyticsApiError("Google OAuth token exchange failed", 502);
        } finally {
            clearTimeout(timeout);
        }
    }

    async request(account, url, method, body) {
        const accessToken = await this.resolveAccessToken(account);
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);
        try {
            const response = await this.fetchFn(url.toString(), {
                method,
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    Accept: "application/json",
                    ...(body === undefined ? {} : { "Content-Type": "application/json" }),
                    "User-Agent": "MCPMaster-GoogleAnalytics-Control/1.0",
                },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
                signal: controller.signal,
                redirect: "error",
            });
            const declaredLength = Number(response.headers?.get("content-length") || "0");
            if (Number.isFinite(declaredLength) && declaredLength > this.config.maxResponseBytes) {
                throw new GoogleAnalyticsApiError("Google Analytics API response exceeded size limit", 502);
            }
            const text = method === "HEAD" ? "" : await response.text();
            if (Buffer.byteLength(text, "utf8") > this.config.maxResponseBytes) {
                throw new GoogleAnalyticsApiError("Google Analytics API response exceeded size limit", 502);
            }
            if (!response.ok) {
                let detail = "";
                try {
                    const parsed = text ? JSON.parse(text) : null;
                    const msg = parsed?.error?.message || parsed?.message;
                    if (typeof msg === "string" && msg.trim()) detail = `: ${msg.trim().slice(0, 200)}`;
                } catch {
                    // Ignore malformed error payloads.
                }
                throw new GoogleAnalyticsApiError(`Google Analytics API request failed with ${response.status}${detail}`, response.status);
            }
            if (!text.trim()) {
                return { ok: true, status: response.status };
            }
            try {
                return JSON.parse(text);
            } catch {
                return { ok: true, status: response.status, text: text.slice(0, 16_000) };
            }
        } catch (error) {
            if (error instanceof GoogleAnalyticsApiError) throw error;
            if (error instanceof Error && error.name === "AbortError") {
                throw new GoogleAnalyticsApiError("Google Analytics API request timed out", 504);
            }
            throw new GoogleAnalyticsApiError("Google Analytics API request failed", 502);
        } finally {
            clearTimeout(timeout);
        }
    }

    async runReport(accountId, propertyId, reportType = "runReport", body = {}) {
        const account = this.account(accountId);
        const resolvedPropertyId = this.resolvePropertyId(account, propertyId);
        if (!ALLOWED_REPORT_TYPES.has(reportType)) {
            throw localPolicyDenial(`Unsupported GA4 reportType: ${String(reportType)}`, 400);
        }
        if (reportType === "getMetadata") {
            const url = new URL(`${DATA_API_ORIGIN}/v1beta/properties/${encodeURIComponent(resolvedPropertyId)}/metadata`);
            return this.request(account, url, "GET");
        }
        const url = new URL(`${DATA_API_ORIGIN}/v1beta/properties/${encodeURIComponent(resolvedPropertyId)}:${reportType}`);
        return this.request(account, url, "POST", body || {});
    }

    async callAdminApi(accountId, method, pathSegments, options = {}) {
        const account = this.account(accountId);
        const isMutation = !["GET", "HEAD"].includes(method);
        if (isMutation && !account.allowMutations) {
            throw localPolicyDenial(`Mutations are disabled for Google Analytics account ${account.id}`, 403);
        }
        const version = options.apiVersion && ALLOWED_ADMIN_VERSIONS.has(options.apiVersion)
            ? options.apiVersion
            : "v1beta";
        const encoded = validatePathSegments(pathSegments);
        const url = new URL(`${ADMIN_API_ORIGIN}/${version}/${encoded.join("/")}`);
        appendQueryParams(url, options.query);
        return this.request(account, url, method, options.body);
    }
}
exports.GoogleAnalyticsMCPServer = GoogleAnalyticsMCPServer;

exports.googleAnalyticsTools = {
    "ga.list-accounts": {
        description: "List configured Google Analytics (GA4) accounts without exposing credentials",
        parameters: {
            type: "object",
            properties: {},
            additionalProperties: false,
        },
    },
    "ga.run-report": {
        description: "Run a read-only GA4 Data API report (runReport, runRealtimeReport, runPivotReport, batchRunReports, or getMetadata) on a property",
        parameters: {
            type: "object",
            properties: {
                accountId: { type: "string", description: "Configured Pandora Google Analytics account ID" },
                propertyId: { type: "string", description: "Numeric GA4 property ID (uses account defaultPropertyId if omitted)" },
                reportType: {
                    type: "string",
                    enum: ["runReport", "runRealtimeReport", "runPivotReport", "batchRunReports", "getMetadata"],
                    description: "GA4 Data API report method (default runReport)",
                },
                body: {
                    type: "object",
                    description: "GA4 report request body (dateRanges, metrics, dimensions, limit, etc.)",
                },
            },
            required: ["accountId"],
        },
    },
    "ga.read-admin-api": {
        description: "Call any GET Google Analytics Admin API endpoint under one configured account (accountSummaries, properties, dataStreams, keyEvents, customDimensions)",
        parameters: {
            type: "object",
            properties: {
                accountId: { type: "string", description: "Configured Pandora Google Analytics account ID" },
                apiVersion: { type: "string", enum: ["v1beta", "v1alpha"], description: "GA Admin API version (default v1beta)" },
                pathSegments: {
                    type: "array",
                    items: { type: "string" },
                    description: "GA Admin API path segments, e.g. ['accountSummaries'] or ['properties', '123456', 'dataStreams']",
                },
                query: { type: "object", description: "Optional query parameters" },
            },
            required: ["accountId", "pathSegments"],
        },
    },
    "ga.write-admin-api": {
        description: "Call any POST or PATCH Google Analytics Admin API endpoint under one configured account (create/update properties, dataStreams, keyEvents, customDimensions)",
        parameters: {
            type: "object",
            properties: {
                accountId: { type: "string", description: "Configured Pandora Google Analytics account ID" },
                apiVersion: { type: "string", enum: ["v1beta", "v1alpha"], description: "GA Admin API version (default v1beta)" },
                method: { type: "string", enum: ["POST", "PATCH"], description: "HTTP write method" },
                pathSegments: {
                    type: "array",
                    items: { type: "string" },
                    description: "GA Admin API path segments",
                },
                query: { type: "object", description: "Optional query parameters (e.g. updateMask for PATCH)" },
                body: { description: "JSON request body" },
                confirmation: { type: "string", description: "Exact confirmation: METHOD GA <accountId>/<path>" },
            },
            required: ["accountId", "method", "pathSegments", "confirmation"],
        },
    },
    "ga.delete-admin-api": {
        description: "Call any DELETE Google Analytics Admin API endpoint under one configured account; classified as destructive",
        parameters: {
            type: "object",
            properties: {
                accountId: { type: "string", description: "Configured Pandora Google Analytics account ID" },
                apiVersion: { type: "string", enum: ["v1beta", "v1alpha"], description: "GA Admin API version (default v1beta)" },
                pathSegments: {
                    type: "array",
                    items: { type: "string" },
                    description: "GA Admin API path segments",
                },
                query: { type: "object", description: "Optional query parameters" },
                confirmation: { type: "string", description: "Exact confirmation: DELETE GA <accountId>/<path>" },
            },
            required: ["accountId", "pathSegments", "confirmation"],
        },
    },
};

async function executeGoogleAnalyticsTool(tool, args, configuration, fetchFn) {
    const server = new GoogleAnalyticsMCPServer(configuration, fetchFn);
    switch (tool) {
        case "ga.list-accounts":
            return server.listAccounts();
        case "ga.run-report":
            return server.runReport(args.accountId, args.propertyId, args.reportType || "runReport", args.body);
        case "ga.read-admin-api":
            return server.callAdminApi(args.accountId, "GET", args.pathSegments, {
                apiVersion: args.apiVersion,
                query: args.query,
            });
        case "ga.write-admin-api": {
            const method = ["POST", "PATCH"].includes(args?.method) ? args.method : undefined;
            if (!method) throw localPolicyDenial("ga.write-admin-api requires method POST or PATCH", 400);
            return server.callAdminApi(args.accountId, method, args.pathSegments, {
                apiVersion: args.apiVersion,
                query: args.query,
                body: args.body,
            });
        }
        case "ga.delete-admin-api":
            return server.callAdminApi(args.accountId, "DELETE", args.pathSegments, {
                apiVersion: args.apiVersion,
                query: args.query,
            });
        default:
            throw new GoogleAnalyticsApiError(`Unknown Google Analytics tool: ${tool}`, 404);
    }
}
