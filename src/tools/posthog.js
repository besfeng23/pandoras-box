"use strict";

Object.defineProperty(exports, "__esModule", { value: true });
exports.posthogTools = exports.PostHogMCPServer = exports.PostHogApiError = void 0;
exports.executePostHogTool = executePostHogTool;

const zod_1 = require("zod");
const provider_execution_state_machine_js_1 = require("../runtime/provider-execution-state-machine.js");

const ALLOWED_POSTHOG_HOSTS = new Set([
    "https://us.posthog.com",
    "https://eu.posthog.com",
    "https://app.posthog.com",
]);
const DEFAULT_POSTHOG_HOST = "https://us.posthog.com";
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RESPONSE_BYTES = 1_000_000;
const SAFE_SEGMENT_PATTERN = /^[A-Za-z0-9._:@~-]+$/;

const AccountConfigurationSchema = zod_1.z.object({
    id: zod_1.z.string().regex(/^[a-z][a-z0-9_-]{1,63}$/),
    label: zod_1.z.string().min(1).max(160),
    authMode: zod_1.z.literal("personal_api_key").default("personal_api_key"),
    token: zod_1.z.string().min(10),
    host: zod_1.z.string().refine((value) => ALLOWED_POSTHOG_HOSTS.has(value), {
        message: "PostHog host must be https://us.posthog.com, https://eu.posthog.com, or https://app.posthog.com",
    }).default(DEFAULT_POSTHOG_HOST),
    defaultProjectId: zod_1.z.string().regex(/^[0-9]+$/).optional(),
    allowedProjectIds: zod_1.z.array(zod_1.z.string().regex(/^(?:\*|[0-9]+)$/)).default(["*"]),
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
                message: `duplicate PostHog account id: ${account.id}`,
            });
        }
        ids.add(account.id);
    }
});

class PostHogApiError extends Error {
    constructor(message, status) {
        super(message);
        this.name = "PostHogApiError";
        this.status = status;
    }
}
exports.PostHogApiError = PostHogApiError;

function localPolicyDenial(message, status = 403) {
    return (0, provider_execution_state_machine_js_1.markProviderOutcome)(
        new PostHogApiError(message, status),
        "failed_before_side_effects",
        "local_policy_denial",
    );
}

function validatePathSegments(pathSegments) {
    if (!Array.isArray(pathSegments) || pathSegments.length === 0 || pathSegments.length > 20) {
        throw localPolicyDenial("PostHog API requires 1 to 20 safe pathSegments", 400);
    }
    return pathSegments.map((segment) => {
        if (typeof segment !== "string" || !segment || segment === "." || segment === ".." || !SAFE_SEGMENT_PATTERN.test(segment)) {
            throw localPolicyDenial(`Invalid PostHog API path segment: ${String(segment)}`, 400);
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

class PostHogMCPServer {
    constructor(configuration, fetchFn = globalThis.fetch) {
        this.config = RuntimeConfigurationSchema.parse(configuration);
        this.fetchFn = fetchFn;
    }

    listAccounts() {
        return this.config.accounts.map((account) => ({
            id: account.id,
            label: account.label,
            authMode: account.authMode,
            host: account.host,
            ...(account.defaultProjectId ? { defaultProjectId: account.defaultProjectId } : {}),
            allowedProjectIds: [...account.allowedProjectIds],
            allowMutations: account.allowMutations,
            grantedScopes: [...account.grantedScopes],
            credentialConfigured: Boolean(account.token),
        }));
    }

    account(accountId) {
        const account = this.config.accounts.find((candidate) => candidate.id === accountId);
        if (!account) {
            throw localPolicyDenial(`Unknown PostHog account: ${accountId}`, 404);
        }
        if (!ALLOWED_POSTHOG_HOSTS.has(account.host)) {
            throw localPolicyDenial("PostHog host is not trusted", 403);
        }
        return account;
    }

    resolveProjectId(account, requestedProjectId, required = false) {
        const raw = requestedProjectId !== undefined && requestedProjectId !== null
            ? String(requestedProjectId).trim()
            : account.defaultProjectId;
        if (!raw) {
            if (required) {
                throw localPolicyDenial(`PostHog projectId is required for account ${account.id}`, 400);
            }
            return undefined;
        }
        if (!/^[0-9]+$/.test(raw)) {
            throw localPolicyDenial(`Invalid PostHog projectId: ${raw}`, 400);
        }
        const allowed = account.allowedProjectIds || [];
        if (!allowed.includes("*") && !allowed.includes(raw)) {
            throw localPolicyDenial(`PostHog account ${account.id} is not allowed to access project ${raw}`, 403);
        }
        return raw;
    }

    buildUrl(account, projectId, pathSegments, query) {
        const encoded = validatePathSegments(pathSegments);
        const alreadyFullApi = pathSegments[0] === "api";
        const path = alreadyFullApi
            ? `/${encoded.join("/")}`
            : projectId
                ? `/api/projects/${encodeURIComponent(projectId)}/${encoded.join("/")}`
                : `/api/${encoded.join("/")}`;
        const url = new URL(`${account.host}${path.endsWith("/") ? path : `${path}/`}`);
        appendQueryParams(url, query);
        return url;
    }

    async request(account, url, method, body) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);
        try {
            const response = await this.fetchFn(url.toString(), {
                method,
                headers: {
                    Authorization: `Bearer ${account.token}`,
                    Accept: "application/json",
                    ...(body === undefined ? {} : { "Content-Type": "application/json" }),
                    "User-Agent": "MCPMaster-PostHog-Control/1.0",
                },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
                signal: controller.signal,
                redirect: "error",
            });
            const declaredLength = Number(response.headers?.get("content-length") || "0");
            if (Number.isFinite(declaredLength) && declaredLength > this.config.maxResponseBytes) {
                throw new PostHogApiError("PostHog API response exceeded size limit", 502);
            }
            const text = method === "HEAD" ? "" : await response.text();
            if (Buffer.byteLength(text, "utf8") > this.config.maxResponseBytes) {
                throw new PostHogApiError("PostHog API response exceeded size limit", 502);
            }
            if (!response.ok) {
                let detail = "";
                try {
                    const parsed = text ? JSON.parse(text) : null;
                    const msg = parsed?.detail || parsed?.message || parsed?.attr;
                    if (typeof msg === "string" && msg.trim()) detail = `: ${msg.trim().slice(0, 200)}`;
                } catch {
                    // Ignore malformed error payloads.
                }
                throw new PostHogApiError(`PostHog API request failed with ${response.status}${detail}`, response.status);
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
            if (error instanceof PostHogApiError) throw error;
            if (error instanceof Error && error.name === "AbortError") {
                throw new PostHogApiError("PostHog API request timed out", 504);
            }
            throw new PostHogApiError("PostHog API request failed", 502);
        } finally {
            clearTimeout(timeout);
        }
    }

    async runQuery(accountId, projectId, queryPayload) {
        const account = this.account(accountId);
        const resolvedProjectId = this.resolveProjectId(account, projectId, true);
        if (!queryPayload || typeof queryPayload !== "object" || Array.isArray(queryPayload)) {
            throw localPolicyDenial("PostHog query payload must be an object", 400);
        }
        const url = new URL(`${account.host}/api/projects/${encodeURIComponent(resolvedProjectId)}/query/`);
        return this.request(account, url, "POST", { query: queryPayload });
    }

    async callApi(accountId, method, pathSegments, options = {}) {
        const account = this.account(accountId);
        const isMutation = !["GET", "HEAD"].includes(method);
        if (isMutation && !account.allowMutations) {
            throw localPolicyDenial(`Mutations are disabled for PostHog account ${account.id}`, 403);
        }
        const resolvedProjectId = pathSegments?.[0] === "api"
            ? undefined
            : this.resolveProjectId(account, options.projectId, false);
        const url = this.buildUrl(account, resolvedProjectId, pathSegments, options.query);
        return this.request(account, url, method, options.body);
    }
}
exports.PostHogMCPServer = PostHogMCPServer;

exports.posthogTools = {
    "posthog.list-accounts": {
        description: "List configured PostHog accounts without exposing API keys",
        parameters: {
            type: "object",
            properties: {},
            additionalProperties: false,
        },
    },
    "posthog.query": {
        description: "Run a read-only PostHog analytics query (HogQLQuery, TrendsQuery, FunnelsQuery, WebOverviewQuery) against one project",
        parameters: {
            type: "object",
            properties: {
                accountId: { type: "string", description: "Configured Pandora PostHog account ID" },
                projectId: { type: "string", description: "Numeric PostHog project ID (uses account defaultProjectId if omitted)" },
                query: { type: "object", description: "PostHog Query API object, e.g. { kind: 'HogQLQuery', query: 'SELECT count() FROM events' }" },
            },
            required: ["accountId", "query"],
        },
    },
    "posthog.read-api": {
        description: "Call any GET or HEAD PostHog REST API endpoint under one configured account (projects, dashboards, insights, feature_flags, actions, events)",
        parameters: {
            type: "object",
            properties: {
                accountId: { type: "string", description: "Configured Pandora PostHog account ID" },
                projectId: { type: "string", description: "Optional numeric PostHog project ID (automatically scopes under /api/projects/{projectId}/ unless pathSegments starts with 'api')" },
                method: { type: "string", enum: ["GET", "HEAD"], description: "HTTP read method (default GET)" },
                pathSegments: {
                    type: "array",
                    items: { type: "string" },
                    description: "PostHog API path segments, e.g. ['dashboards'] or ['api', 'organizations', '@current', 'projects']",
                },
                query: { type: "object", description: "Optional query parameters" },
            },
            required: ["accountId", "pathSegments"],
        },
    },
    "posthog.write-api": {
        description: "Call any POST, PUT, or PATCH PostHog REST API endpoint under one configured account (create/update dashboards, insights, feature flags, actions, annotations)",
        parameters: {
            type: "object",
            properties: {
                accountId: { type: "string", description: "Configured Pandora PostHog account ID" },
                projectId: { type: "string", description: "Optional numeric PostHog project ID" },
                method: { type: "string", enum: ["POST", "PUT", "PATCH"], description: "HTTP write method" },
                pathSegments: {
                    type: "array",
                    items: { type: "string" },
                    description: "PostHog API path segments",
                },
                query: { type: "object", description: "Optional query parameters" },
                body: { description: "JSON request body" },
                confirmation: { type: "string", description: "Exact confirmation: METHOD POSTHOG <accountId>/<path>" },
            },
            required: ["accountId", "method", "pathSegments", "confirmation"],
        },
    },
    "posthog.delete-api": {
        description: "Call any DELETE PostHog REST API endpoint under one configured account; classified as destructive",
        parameters: {
            type: "object",
            properties: {
                accountId: { type: "string", description: "Configured Pandora PostHog account ID" },
                projectId: { type: "string", description: "Optional numeric PostHog project ID" },
                pathSegments: {
                    type: "array",
                    items: { type: "string" },
                    description: "PostHog API path segments",
                },
                query: { type: "object", description: "Optional query parameters" },
                body: { description: "Optional JSON request body" },
                confirmation: { type: "string", description: "Exact confirmation: DELETE POSTHOG <accountId>/<path>" },
            },
            required: ["accountId", "pathSegments", "confirmation"],
        },
    },
};

async function executePostHogTool(tool, args, configuration, fetchFn) {
    const server = new PostHogMCPServer(configuration, fetchFn);
    switch (tool) {
        case "posthog.list-accounts":
            return server.listAccounts();
        case "posthog.query":
            return server.runQuery(args.accountId, args.projectId, args.query);
        case "posthog.read-api": {
            const method = args?.method === "HEAD" ? "HEAD" : "GET";
            return server.callApi(args.accountId, method, args.pathSegments, {
                projectId: args.projectId,
                query: args.query,
            });
        }
        case "posthog.write-api": {
            const method = ["POST", "PUT", "PATCH"].includes(args?.method) ? args.method : undefined;
            if (!method) throw localPolicyDenial("posthog.write-api requires method POST, PUT, or PATCH", 400);
            return server.callApi(args.accountId, method, args.pathSegments, {
                projectId: args.projectId,
                query: args.query,
                body: args.body,
            });
        }
        case "posthog.delete-api":
            return server.callApi(args.accountId, "DELETE", args.pathSegments, {
                projectId: args.projectId,
                query: args.query,
                body: args.body,
            });
        default:
            throw new PostHogApiError(`Unknown PostHog tool: ${tool}`, 404);
    }
}
