"use strict";

Object.defineProperty(exports, "__esModule", { value: true });
exports.alwaysOnMemoryTools = void 0;
exports.executeMemoryPulse = executeMemoryPulse;
exports.shouldAutoFeedCompletedPlan = shouldAutoFeedCompletedPlan;
exports.sanitizeAutoFeedPayload = sanitizeAutoFeedPayload;
exports.sanitizeUpstreamError = sanitizeUpstreamError;
exports.getLastAutoFeedDiagnostic = getLastAutoFeedDiagnostic;
exports.feedCompletedPlanToAlwaysOn = feedCompletedPlanToAlwaysOn;

const zod_1 = require("zod");
const supabase_control_resolver_js_1 = require("../runtime/supabase-control-resolver.js");
const source_authority_js_1 = require("../runtime/source-authority.js");

const CANONICAL_MEMORY_SUPABASE_REF = "xyefkykwuppbweabvvmk";
const SUPABASE_MANAGEMENT_ORIGIN = "https://api.supabase.com/v1";
const DEFAULT_PULSE_TIMEOUT_MS = 12_000;
const DEFAULT_AUTOFEED_TIMEOUT_MS = 3_500;
const MAX_RESPONSE_BYTES = 500_000;
const MAX_UPSTREAM_MESSAGE_LENGTH = 200;

let lastAutoFeedDiagnostic = null;

const NamespaceSchema = zod_1.z.enum(["real_life", "au"]);
const ProjectKeySchema = zod_1.z.string().trim().regex(/^[a-z0-9][a-z0-9._-]{1,95}$/);
const PulseArgsSchema = zod_1.z.object({
    namespace: NamespaceSchema.default("real_life"),
    projectKey: ProjectKeySchema.optional(),
    findingsLimit: zod_1.z.number().int().min(1).max(50).default(15),
    inboxLimit: zod_1.z.number().int().min(1).max(50).default(10),
}).strict();

function sqlLiteral(value) {
    if (value === null || value === undefined) return "NULL";
    return `'${String(value).replace(/'/g, "''")}'`;
}

function safeScalar(value, maxLength = 120) {
    if (typeof value !== "string") return undefined;
    const trimmed = value.replace(/\s+/g, " ").trim();
    if (!trimmed || trimmed.length > maxLength) return undefined;
    if (/^(?:gh[pousr]_|github_pat_|sbp_|sb_secret_|sk-|vercel_|vck_|vcp_|eyJ)/i.test(trimmed)) return undefined;
    return trimmed;
}

function redactSecretsInText(value) {
    return String(value)
        .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [REDACTED]")
        .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,}|sbp_[A-Za-z0-9]{12,}|sb_secret_[A-Za-z0-9_-]{12,}|sb_publishable_[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9_-]{12,}|vercel_[A-Za-z0-9_-]{8,}|vck_[A-Za-z0-9_-]{8,}|vcp_[A-Za-z0-9_-]{8,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/gi, "[REDACTED]")
        .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/gi, "[REDACTED]");
}

function safeUpstreamCode(value) {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 64) return undefined;
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(trimmed)) return undefined;
    if (/^(?:gh[pousr]_|github_pat_|sbp_|sb_secret_|sk-|vercel_|vck_|vcp_|eyJ)/i.test(trimmed)) return undefined;
    return trimmed;
}

function safeUpstreamMessage(value) {
    if (typeof value !== "string") return undefined;
    const cleaned = redactSecretsInText(value)
        .replace(/\s+/g, " ")
        .trim();
    if (!cleaned) return undefined;
    return cleaned.length > MAX_UPSTREAM_MESSAGE_LENGTH
        ? `${cleaned.slice(0, MAX_UPSTREAM_MESSAGE_LENGTH - 3)}...`
        : cleaned;
}

function sanitizeUpstreamError(status, responseText) {
    const result = { upstreamStatus: status };
    if (typeof responseText !== "string" || !responseText.trim()) {
        return result;
    }
    let parsed = null;
    try {
        const candidate = JSON.parse(responseText);
        if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
            parsed = candidate;
        }
    } catch {
        // Non-JSON upstream error body; fall through to bounded text sanitization.
    }
    if (parsed) {
        const nested = parsed.error && typeof parsed.error === "object" && !Array.isArray(parsed.error)
            ? parsed.error
            : undefined;
        const code = [
            parsed.code,
            parsed.error_code,
            parsed.sqlstate,
            nested?.code,
            nested?.error_code,
            nested?.sqlstate,
        ].map(safeUpstreamCode).find(Boolean);
        const message = [
            parsed.message,
            nested?.message,
            typeof parsed.error === "string" ? parsed.error : undefined,
            parsed.detail,
            parsed.hint,
        ].map(safeUpstreamMessage).find(Boolean);
        if (code) result.upstreamCode = code;
        if (message) result.upstreamMessage = message;
        return result;
    }
    const fallbackMessage = safeUpstreamMessage(responseText);
    if (fallbackMessage) result.upstreamMessage = fallbackMessage;
    return result;
}

function getLastAutoFeedDiagnostic() {
    return lastAutoFeedDiagnostic ? { ...lastAutoFeedDiagnostic } : null;
}

function selectMemorySupabaseAccount(accounts) {
    if (!Array.isArray(accounts) || accounts.length === 0) return undefined;
    return accounts.find((account) => account?.id === "pandoras-box-memory" && account?.token)
        || accounts.find((account) => account?.token && Array.isArray(account.allowedProjectRefs)
            && (account.allowedProjectRefs.includes(CANONICAL_MEMORY_SUPABASE_REF) || account.allowedProjectRefs.includes("*")));
}

async function resolveMemorySupabaseAccount(configuration, fetchFn) {
    const direct = selectMemorySupabaseAccount(configuration?.supabase?.accounts);
    if (direct) return direct;
    if (process.env.SUPABASE_ACCOUNTS_JSON?.trim()) {
        try {
            const parsed = JSON.parse(process.env.SUPABASE_ACCOUNTS_JSON);
            if (Array.isArray(parsed)) {
                const hydrated = parsed.map((entry) => ({
                    ...entry,
                    token: entry?.token || (typeof entry?.tokenEnv === "string" ? process.env[entry.tokenEnv]?.trim() : undefined),
                }));
                const envAccount = selectMemorySupabaseAccount(hydrated);
                if (envAccount) return envAccount;
            }
        } catch {
            // Fall through to OIDC control resolver.
        }
    }
    const oidcToken = configuration?.oidcToken?.trim() || process.env.VERCEL_OIDC_TOKEN?.trim();
    if (!oidcToken || oidcToken.length < 20) {
        throw Object.assign(new Error("Pandora Always-On Memory requires Vercel OIDC runtime identity"), {
            status: 503,
            code: "always_on_identity_unavailable",
        });
    }
    const resolved = await new supabase_control_resolver_js_1.SupabaseControlResolver({ fetchFn }).resolve(oidcToken);
    const account = selectMemorySupabaseAccount(resolved.accounts);
    if (!account) {
        throw Object.assign(new Error("Tokyo Memory Supabase account is not available"), {
            status: 503,
            code: "always_on_account_unavailable",
        });
    }
    return account;
}

async function queryTokyoAlwaysOn(account, sql, readOnly, timeoutMs, fetchFn) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetchFn(
            `${SUPABASE_MANAGEMENT_ORIGIN}/projects/${CANONICAL_MEMORY_SUPABASE_REF}/database/query`,
            {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${account.token}`,
                    Accept: "application/json",
                    "Content-Type": "application/json",
                    "User-Agent": "MCPMaster-Pandora-AlwaysOn/1.0",
                },
                body: JSON.stringify({ query: sql, read_only: readOnly }),
                signal: controller.signal,
                redirect: "error",
            },
        );
        const text = await response.text();
        if (Buffer.byteLength(text, "utf8") > MAX_RESPONSE_BYTES) {
            throw Object.assign(new Error("Always-On Memory response exceeded size limit"), {
                status: 502,
                code: "always_on_response_too_large",
            });
        }
        if (!response.ok) {
            const upstream = sanitizeUpstreamError(response.status, text);
            const detail = [upstream.upstreamCode, upstream.upstreamMessage].filter(Boolean).join(": ");
            console.warn("[pandora-always-on] query failed", {
                status: response.status,
                readOnly: Boolean(readOnly),
                upstreamCode: upstream.upstreamCode || null,
                upstreamMessage: upstream.upstreamMessage || null,
            });
            throw Object.assign(
                new Error(`Always-On Memory database query failed (${response.status})${detail ? `: ${detail}` : ""}`),
                {
                    status: response.status >= 500 ? 503 : response.status,
                    code: "always_on_query_failed",
                    upstreamStatus: response.status,
                    ...(upstream.upstreamCode ? { upstreamCode: upstream.upstreamCode } : {}),
                    ...(upstream.upstreamMessage ? { upstreamMessage: upstream.upstreamMessage } : {}),
                    failure: {
                        safeErrorCode: "always_on_query_failed",
                        validationCategory: "provider_execution",
                        upstreamStatus: response.status,
                        ...(upstream.upstreamCode ? { upstreamCode: upstream.upstreamCode } : {}),
                        ...(upstream.upstreamMessage ? { upstreamMessage: upstream.upstreamMessage } : {}),
                    },
                },
            );
        }
        const parsed = text.trim() ? JSON.parse(text) : [];
        return Array.isArray(parsed) ? parsed[0] : parsed;
    } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
            throw Object.assign(new Error("Always-On Memory query timed out"), {
                status: 504,
                code: "always_on_timeout",
            });
        }
        throw error;
    } finally {
        clearTimeout(timeout);
    }
}

async function executeMemoryPulse(args, configuration, fetchFn = globalThis.fetch) {
    const input = PulseArgsSchema.parse(args || {});
    if (!Array.isArray(configuration?.grantedScopes) || !configuration.grantedScopes.includes("memory:read")) {
        throw Object.assign(new Error("Pandora Memory read scope is not granted"), {
            status: 403,
            code: "scope_not_allowed",
        });
    }
    if (!Array.isArray(configuration?.allowedNamespaces) || !configuration.allowedNamespaces.includes(input.namespace)) {
        throw Object.assign(new Error(`Pandora Memory namespace is not allowed: ${input.namespace}`), {
            status: 403,
            code: "namespace_not_allowed",
        });
    }
    const account = await resolveMemorySupabaseAccount(configuration, fetchFn);
    const sql = `SELECT pandora_memory_native.always_on_pulse_v1(${input.projectKey ? sqlLiteral(input.projectKey) : "NULL"}, ${sqlLiteral(input.namespace)}, ${input.findingsLimit}, ${input.inboxLimit}) AS pulse;`;
    const row = await queryTokyoAlwaysOn(account, sql, true, configuration?.timeoutMs || DEFAULT_PULSE_TIMEOUT_MS, fetchFn);
    const pulse = row?.pulse;
    if (!pulse || typeof pulse !== "object" || pulse.ok !== true) {
        throw Object.assign(new Error("Always-On Memory pulse returned an invalid payload"), {
            status: 502,
            code: "always_on_pulse_invalid",
        });
    }
    return pulse;
}

function shouldAutoFeedCompletedPlan(tool, args) {
    if (typeof tool !== "string" || !tool.trim()) return false;
    if (tool === "supabase.write-project-api") {
        if (args?.body?.read_only === true) return false;
        const query = typeof args?.body?.query === "string" ? args.body.query : "";
        if (/always_on_(?:enqueue_event|drain_queue|scholar_pass|guardian_check|pulse)_v1/i.test(query)) {
            return false;
        }
    }
    if (tool === "supabase.database-query") {
        if (args?.readOnly === true) return false;
        const sql = typeof args?.sql === "string" ? args.sql : "";
        if (/always_on_(?:enqueue_event|drain_queue|scholar_pass|guardian_check|pulse)_v1/i.test(sql)) {
            return false;
        }
    }
    return true;
}

function sanitizeAutoFeedPayload(input) {
    const args = input?.args && typeof input.args === "object" && !Array.isArray(input.args) ? input.args : {};
    const owner = safeScalar(args.owner, 80);
    const repo = safeScalar(args.repo, 100);
    const projectRef = typeof args.projectRef === "string" && /^[a-z0-9]{20}$/.test(args.projectRef.trim())
        ? args.projectRef.trim()
        : undefined;
    const accountId = safeScalar(args.accountId, 80);
    const method = typeof args.method === "string" && /^(?:GET|HEAD|POST|PUT|PATCH|DELETE)$/.test(args.method)
        ? args.method
        : undefined;
    const pathPreview = Array.isArray(args.pathSegments)
        ? args.pathSegments
            .slice(0, 5)
            .filter((segment) => typeof segment === "string" && /^[A-Za-z0-9._:@~-]{1,64}$/.test(segment))
            .join("/")
            .slice(0, 120)
        : undefined;
    const resolvedProjectKey = (0, source_authority_js_1.memoryProjectKeyForPlanArgs)(args) || "mcpmaster-pandoras-box";
    return {
        plan_id: safeScalar(input?.planId, 64) || null,
        tool: safeScalar(input?.tool, 100) || "unknown",
        risk: safeScalar(input?.risk, 24) || "write",
        duration_ms: Number.isFinite(input?.durationMs) ? Math.max(0, Math.floor(input.durationMs)) : 0,
        outcome_type: safeScalar(input?.outcomeType, 64) || "completed",
        target_project_key: resolvedProjectKey,
        ...(owner && repo ? { target_repo: `${owner}/${repo}` } : {}),
        ...(projectRef ? { target_project_ref: projectRef } : {}),
        ...(accountId ? { target_account_id: accountId } : {}),
        ...(method ? { http_method: method } : {}),
        ...(pathPreview ? { path_preview: pathPreview } : {}),
    };
}

async function feedCompletedPlanToAlwaysOn(input, options = {}) {
    if (process.env.PANDORA_ALWAYS_ON_AUTOFEED === "false") {
        return { ok: false, skipped: true, reason: "disabled" };
    }
    if (!options.force && !options.supabase && !options.fetchFn && process.env.VERCEL !== "1") {
        return { ok: false, skipped: true, reason: "non_production_runtime" };
    }
    if (!shouldAutoFeedCompletedPlan(input?.tool, input?.args)) {
        return { ok: false, skipped: true, reason: "excluded_action" };
    }
    const planId = safeScalar(input?.planId, 64);
    if (!planId) {
        return { ok: false, skipped: true, reason: "missing_plan_id" };
    }
    const fetchFn = options.fetchFn || globalThis.fetch;
    const timeoutMs = options.timeoutMs || DEFAULT_AUTOFEED_TIMEOUT_MS;
    const safeTool = safeScalar(input?.tool, 100) || "unknown";
    try {
        const account = await resolveMemorySupabaseAccount({
            oidcToken: options.vercelOidcToken,
            supabase: options.supabase,
        }, fetchFn);
        const payload = sanitizeAutoFeedPayload(input);
        const projectKey = ProjectKeySchema.safeParse(payload.target_project_key).success
            ? payload.target_project_key
            : "mcpmaster-pandoras-box";
        const actor = safeScalar(input?.actorIdentity, 120) || "pandora_gateway";
        const idempotencyKey = `gateway-plan:${planId}`;
        const sourceRef = `pandora-plan:${planId}`;
        const sql = `SELECT pandora_memory_native.always_on_enqueue_event_v1(${sqlLiteral(projectKey)}, 'pandora_gateway', 'pandora.plan.completed', ${sqlLiteral(idempotencyKey)}, ${sqlLiteral(JSON.stringify(payload))}::jsonb, ${sqlLiteral(sourceRef)}, ${sqlLiteral(actor)}, 'real_life') AS result;`;
        const row = await queryTokyoAlwaysOn(account, sql, false, timeoutMs, fetchFn);
        const outcome = row?.result || { ok: true };
        lastAutoFeedDiagnostic = {
            status: "delivered",
            planId,
            tool: safeTool,
            observedAt: new Date().toISOString(),
        };
        return outcome;
    } catch (error) {
        const reason = safeUpstreamCode(error?.code) || "transport_error";
        const upstreamStatus = Number.isInteger(error?.upstreamStatus)
            ? error.upstreamStatus
            : Number.isInteger(error?.status)
                ? error.status
                : null;
        const upstreamCode = safeUpstreamCode(error?.upstreamCode) || null;
        const upstreamMessage = safeUpstreamMessage(error?.upstreamMessage) || null;
        lastAutoFeedDiagnostic = {
            status: "skipped",
            planId,
            tool: safeTool,
            reason,
            upstreamStatus,
            upstreamCode,
            upstreamMessage,
            observedAt: new Date().toISOString(),
        };
        console.warn("[pandora-always-on] auto-feed skipped", lastAutoFeedDiagnostic);
        return {
            ok: false,
            skipped: true,
            reason,
            ...(upstreamStatus !== null ? { upstreamStatus } : {}),
            ...(upstreamCode ? { upstreamCode } : {}),
            ...(upstreamMessage ? { upstreamMessage } : {}),
        };
    }
}

exports.alwaysOnMemoryTools = {
    "memory.pulse": {
        description: "Read the live Always-On Memory pulse from Tokyo Supabase: Guardian health status, queue depth, active background pg_cron timers, open incidents, Scholar findings (stale canon, duplicates, pending-review backlog), and recent Always-On inbox events. Read-only and never modifies or promotes Memory.",
        parameters: {
            type: "object",
            properties: {
                namespace: {
                    type: "string",
                    enum: ["real_life", "au"],
                    default: "real_life",
                    description: "Exact Pandora Memory namespace; defaults to real_life",
                },
                projectKey: {
                    type: "string",
                    pattern: "^[a-z0-9][a-z0-9._-]{1,95}$",
                    description: "Optional Pandora Memory project key filter (omit for all projects)",
                },
                findingsLimit: {
                    type: "integer",
                    minimum: 1,
                    maximum: 50,
                    default: 15,
                    description: "Maximum open Scholar findings to return (1-50, default 15)",
                },
                inboxLimit: {
                    type: "integer",
                    minimum: 1,
                    maximum: 50,
                    default: 10,
                    description: "Maximum recent Always-On inbox events to return (1-50, default 10)",
                },
            },
            additionalProperties: false,
        },
    },
};
