"use strict";

Object.defineProperty(exports, "__esModule", { value: true });
exports.vercelTools = exports.VercelMCPServer = exports.VercelApiError = void 0;
exports.executeVercelTool = executeVercelTool;

const zod_1 = require("zod");
const provider_execution_state_machine_js_1 = require("../runtime/provider-execution-state-machine.js");

const VERCEL_API_ORIGIN = "https://api.vercel.com";
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RESPONSE_BYTES = 1_000_000;
const SAFE_SEGMENT_PATTERN = /^[A-Za-z0-9._:@~-]+$/;

const AccountConfigurationSchema = zod_1.z.object({
    id: zod_1.z.string().regex(/^[a-z][a-z0-9_-]{1,63}$/),
    label: zod_1.z.string().min(1).max(160),
    authMode: zod_1.z.literal("api_token").default("api_token"),
    token: zod_1.z.string().min(10),
    baseUrl: zod_1.z.literal(VERCEL_API_ORIGIN).default(VERCEL_API_ORIGIN),
    defaultTeamId: zod_1.z.string().min(1).max(128).optional(),
    allowedTeamIds: zod_1.z.array(zod_1.z.string().min(1).max(128)).default(["*"]),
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
                message: `duplicate Vercel account id: ${account.id}`,
            });
        }
        ids.add(account.id);
    }
});

class VercelApiError extends Error {
    constructor(message, status) {
        super(message);
        this.name = "VercelApiError";
        this.status = status;
    }
}
exports.VercelApiError = VercelApiError;

function localPolicyDenial(message, status = 403) {
    return (0, provider_execution_state_machine_js_1.markProviderOutcome)(
        new VercelApiError(message, status),
        "failed_before_side_effects",
        "local_policy_denial",
    );
}

function validatePathSegments(pathSegments) {
    if (!Array.isArray(pathSegments) || pathSegments.length === 0 || pathSegments.length > 20) {
        throw localPolicyDenial("Vercel API requires 1 to 20 safe pathSegments", 400);
    }
    return pathSegments.map((segment) => {
        if (typeof segment !== "string" || !segment || segment === "." || segment === ".." || !SAFE_SEGMENT_PATTERN.test(segment)) {
            throw localPolicyDenial(`Invalid Vercel API path segment: ${String(segment)}`, 400);
        }
        return encodeURIComponent(segment);
    });
}

function appendQueryParams(url, query, effectiveTeamId) {
    if (effectiveTeamId && !(query && Object.prototype.hasOwnProperty.call(query, "teamId"))) {
        url.searchParams.set("teamId", effectiveTeamId);
    }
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

class VercelMCPServer {
    constructor(configuration, fetchFn = globalThis.fetch) {
        this.config = RuntimeConfigurationSchema.parse(configuration);
        this.fetchFn = fetchFn;
    }

    listAccounts() {
        return this.config.accounts.map((account) => ({
            id: account.id,
            label: account.label,
            authMode: account.authMode,
            baseUrl: account.baseUrl,
            ...(account.defaultTeamId ? { defaultTeamId: account.defaultTeamId } : {}),
            allowedTeamIds: [...account.allowedTeamIds],
            allowMutations: account.allowMutations,
            grantedScopes: [...account.grantedScopes],
            credentialConfigured: Boolean(account.token),
        }));
    }

    account(accountId) {
        const account = this.config.accounts.find((candidate) => candidate.id === accountId);
        if (!account) {
            throw localPolicyDenial(`Unknown Vercel account: ${accountId}`, 404);
        }
        if (account.baseUrl !== VERCEL_API_ORIGIN) {
            throw localPolicyDenial("Vercel API origin is not trusted", 403);
        }
        return account;
    }

    resolveTeamId(account, requestedTeamId) {
        const teamId = typeof requestedTeamId === "string" && requestedTeamId.trim()
            ? requestedTeamId.trim()
            : account.defaultTeamId;
        const allowed = account.allowedTeamIds || [];
        if (allowed.includes("*")) {
            return teamId;
        }
        if (!teamId || !allowed.includes(teamId)) {
            throw localPolicyDenial(
                `Vercel account ${account.id} is not allowed to access team ${teamId || "personal"}`,
                403,
            );
        }
        return teamId;
    }

    async callApi(accountId, method, pathSegments, options = {}) {
        const account = this.account(accountId);
        const isMutation = !["GET", "HEAD"].includes(method);
        if (isMutation && !account.allowMutations) {
            throw localPolicyDenial(`Mutations are disabled for Vercel account ${account.id}`, 403);
        }
        const effectiveTeamId = this.resolveTeamId(account, options.teamId);
        const encoded = validatePathSegments(pathSegments);
        const url = new URL(`${VERCEL_API_ORIGIN}/${encoded.join("/")}`);
        appendQueryParams(url, options.query, effectiveTeamId);

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);
        try {
            const response = await this.fetchFn(url.toString(), {
                method,
                headers: {
                    Authorization: `Bearer ${account.token}`,
                    Accept: "application/json",
                    ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
                    "User-Agent": "MCPMaster-Vercel-Control/1.0",
                },
                ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
                signal: controller.signal,
                redirect: "error",
            });
            const declaredLength = Number(response.headers?.get("content-length") || "0");
            if (Number.isFinite(declaredLength) && declaredLength > this.config.maxResponseBytes) {
                throw new VercelApiError("Vercel API response exceeded size limit", 502);
            }
            const text = method === "HEAD" ? "" : await response.text();
            if (Buffer.byteLength(text, "utf8") > this.config.maxResponseBytes) {
                throw new VercelApiError("Vercel API response exceeded size limit", 502);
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
                throw new VercelApiError(`Vercel API request failed with ${response.status}${detail}`, response.status);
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
            if (error instanceof VercelApiError) throw error;
            if (error instanceof Error && error.name === "AbortError") {
                throw new VercelApiError("Vercel API request timed out", 504);
            }
            throw new VercelApiError("Vercel API request failed", 502);
        } finally {
            clearTimeout(timeout);
        }
    }
}
exports.VercelMCPServer = VercelMCPServer;

exports.vercelTools = {
    "vercel.list-accounts": {
        description: "List configured Vercel accounts without exposing API tokens",
        parameters: {
            type: "object",
            properties: {},
            additionalProperties: false,
        },
    },
    "vercel.read-api": {
        description: "Call any GET or HEAD Vercel REST API endpoint under one configured account (projects, deployments, domains, env vars, logs, teams)",
        parameters: {
            type: "object",
            properties: {
                accountId: { type: "string", description: "Configured Pandora Vercel account ID" },
                method: { type: "string", enum: ["GET", "HEAD"], description: "HTTP read method (default GET)" },
                pathSegments: {
                    type: "array",
                    items: { type: "string" },
                    description: "Vercel API path segments, e.g. ['v9', 'projects'] or ['v6', 'deployments']",
                },
                teamId: { type: "string", description: "Optional Vercel team ID override" },
                query: { type: "object", description: "Optional query parameters" },
            },
            required: ["accountId", "pathSegments"],
        },
    },
    "vercel.write-api": {
        description: "Call any POST, PUT, or PATCH Vercel REST API endpoint under one configured account (create/update projects, env vars, domains, deployments)",
        parameters: {
            type: "object",
            properties: {
                accountId: { type: "string", description: "Configured Pandora Vercel account ID" },
                method: { type: "string", enum: ["POST", "PUT", "PATCH"], description: "HTTP write method" },
                pathSegments: {
                    type: "array",
                    items: { type: "string" },
                    description: "Vercel API path segments",
                },
                teamId: { type: "string", description: "Optional Vercel team ID override" },
                query: { type: "object", description: "Optional query parameters" },
                body: { description: "JSON request body" },
                confirmation: { type: "string", description: "Exact confirmation: METHOD VERCEL <accountId>/<path>" },
            },
            required: ["accountId", "method", "pathSegments", "confirmation"],
        },
    },
    "vercel.delete-api": {
        description: "Call any DELETE Vercel REST API endpoint under one configured account; classified as destructive",
        parameters: {
            type: "object",
            properties: {
                accountId: { type: "string", description: "Configured Pandora Vercel account ID" },
                pathSegments: {
                    type: "array",
                    items: { type: "string" },
                    description: "Vercel API path segments",
                },
                teamId: { type: "string", description: "Optional Vercel team ID override" },
                query: { type: "object", description: "Optional query parameters" },
                body: { description: "Optional JSON request body" },
                confirmation: { type: "string", description: "Exact confirmation: DELETE VERCEL <accountId>/<path>" },
            },
            required: ["accountId", "pathSegments", "confirmation"],
        },
    },
};

async function executeVercelTool(tool, args, configuration, fetchFn) {
    const server = new VercelMCPServer(configuration, fetchFn);
    switch (tool) {
        case "vercel.list-accounts":
            return server.listAccounts();
        case "vercel.read-api": {
            const method = args?.method === "HEAD" ? "HEAD" : "GET";
            return server.callApi(args.accountId, method, args.pathSegments, {
                teamId: args.teamId,
                query: args.query,
            });
        }
        case "vercel.write-api": {
            const method = ["POST", "PUT", "PATCH"].includes(args?.method) ? args.method : undefined;
            if (!method) throw localPolicyDenial("vercel.write-api requires method POST, PUT, or PATCH", 400);
            return server.callApi(args.accountId, method, args.pathSegments, {
                teamId: args.teamId,
                query: args.query,
                body: args.body,
            });
        }
        case "vercel.delete-api":
            return server.callApi(args.accountId, "DELETE", args.pathSegments, {
                teamId: args.teamId,
                query: args.query,
                body: args.body,
            });
        default:
            throw new VercelApiError(`Unknown Vercel tool: ${tool}`, 404);
    }
}
