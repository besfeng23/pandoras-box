"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MissingConfigurationError = exports.UnknownToolError = void 0;
exports.sanitizeProviderConnections = sanitizeProviderConnections;
exports.buildProviderConnectionMetadata = buildProviderConnectionMetadata;
exports.buildToolConfiguration = buildToolConfiguration;
exports.buildPandoraMcpAuthConfiguration = buildPandoraMcpAuthConfiguration;
exports.inspectToolConfiguration = inspectToolConfiguration;
exports.resolveMemoryTimeoutMs = resolveMemoryTimeoutMs;
const tool_catalog_js_1 = require("./tool-catalog.js");
const github_control_resolver_js_1 = require("./github-control-resolver.js");
const { GitHubConnectResolver } = require("./github-connect-resolver.js");
const { repositoryRoutes, installationBindings } = require("./github-repository-routes.js");
const supabase_control_resolver_js_1 = require("./supabase-control-resolver.js");
const crypto_1 = require("node:crypto");
/**
 * Canonical Pandora Memory origin, fixed by owner decision on 2026-08-06
 * (CONFLICT-001). The Vercel identity, service principal, Supabase binding,
 * and deployed application behind this hostname are authoritative.
 */
const DEFAULT_MEMORY_ORIGIN = 'https://pandorasbox-memory.vercel.app';
// The outer gateway budget must outlast the Memory proxy's 15-second deadline.
const DEFAULT_MEMORY_TIMEOUT_MS = 20000;
const PANDORA_MCP_SUPABASE_ORIGIN = 'https://ezevdupejriywcwqaskl.supabase.co';
const PANDORA_MCP_SUPABASE_URL_ENV = 'MCPMASTER_PANDORA_MCP_SUPABASE_URL';
const PANDORA_MCP_SUPABASE_PUBLISHABLE_KEY_ENV = 'MCPMASTER_PANDORA_MCP_SUPABASE_PUBLISHABLE_KEY';
const PANDORA_MCP_ORGANIZATION_ID = '2270b266-59da-4c39-bfd9-9f8d08352af0';
const PANDORA_MCP_MEMBERSHIP_TABLE = 'pandora_mcp_memberships';
const FLUTTERFLOW_API_ORIGIN = 'https://api.flutterflow.io/v2';
const VERCEL_API_ORIGIN = 'https://api.vercel.com';
const ALLOWED_POSTHOG_HOSTS = new Set(['https://us.posthog.com', 'https://eu.posthog.com', 'https://app.posthog.com']);
/**
 * Legacy deployment retired by the same decision. It is quarantined rather
 * than merely non-default: MCPMaster and Pandora's-Box traffic must never
 * reach it, so configuring it is a startup error, not a silent fallback.
 */
const QUARANTINED_MEMORY_ORIGINS = new Set(['https://memory-mbanatao.vercel.app']);
const CHILD_DELETION_SIGNING_KEYS_ENV = 'SUPABASE_CHILD_DELETION_CAPABILITY_KEYS_JSON';
const CHILD_DELETION_KEY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
class UnknownToolError extends Error {
    constructor(toolName) {
        super(`Unknown tool: ${toolName}`);
        this.name = 'UnknownToolError';
    }
}
exports.UnknownToolError = UnknownToolError;
class MissingConfigurationError extends Error {
    constructor(service, missing) {
        super(`Configuration missing for ${service}: ${missing.join(', ')}`);
        this.name = 'MissingConfigurationError';
        this.missing = missing;
    }
}
exports.MissingConfigurationError = MissingConfigurationError;
function requiredEnvironmentValue(service, name) {
    const value = process.env[name]?.trim();
    if (!value) {
        throw new MissingConfigurationError(service, [name]);
    }
    return value;
}

function buildPandoraMcpAuthConfiguration(environment = process.env) {
    const supabaseUrl = environment[PANDORA_MCP_SUPABASE_URL_ENV]?.trim();
    const publishableKey = environment[PANDORA_MCP_SUPABASE_PUBLISHABLE_KEY_ENV]?.trim();
    const missing = [];
    if (!supabaseUrl)
        missing.push(PANDORA_MCP_SUPABASE_URL_ENV);
    if (!publishableKey)
        missing.push(PANDORA_MCP_SUPABASE_PUBLISHABLE_KEY_ENV);
    if (missing.length) {
        throw new MissingConfigurationError('pandora-mcp-auth', missing);
    }
    let parsedUrl;
    try {
        parsedUrl = new URL(supabaseUrl);
    }
    catch {
        throw new MissingConfigurationError('pandora-mcp-auth', [
            `${PANDORA_MCP_SUPABASE_URL_ENV} must point to the approved Pandora MCP Supabase project`,
        ]);
    }
    if (parsedUrl.protocol !== 'https:'
        || parsedUrl.origin !== PANDORA_MCP_SUPABASE_ORIGIN
        || parsedUrl.pathname !== '/'
        || parsedUrl.search
        || parsedUrl.hash
        || parsedUrl.username
        || parsedUrl.password) {
        throw new MissingConfigurationError('pandora-mcp-auth', [
            `${PANDORA_MCP_SUPABASE_URL_ENV} must point to the approved Pandora MCP Supabase project`,
        ]);
    }
    if (!publishableKey.startsWith('sb_publishable_')
        || publishableKey.length < 24
        || publishableKey.length > 256) {
        throw new MissingConfigurationError('pandora-mcp-auth', [
            `valid ${PANDORA_MCP_SUPABASE_PUBLISHABLE_KEY_ENV}`,
        ]);
    }
    return {
        supabaseUrl: PANDORA_MCP_SUPABASE_ORIGIN,
        supabasePublishableKey: publishableKey,
        organizationId: PANDORA_MCP_ORGANIZATION_ID,
        membershipTable: PANDORA_MCP_MEMBERSHIP_TABLE,
        authorizationServer: `${PANDORA_MCP_SUPABASE_ORIGIN}/auth/v1`,
    };
}
function commaSeparatedEnvironment(name) {
    return (process.env[name] || '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean);
}
function boundedIntegerEnvironment(service, name, fallback, minimum, maximum) {
    return boundedIntegerValue(service, name, fallback, minimum, maximum, process.env[name]);
}
function boundedIntegerValue(service, name, fallback, minimum, maximum, rawValue) {
    const raw = typeof rawValue === 'string' ? rawValue.trim() : rawValue;
    if (raw === undefined || raw === '')
        return fallback;
    if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
        throw new MissingConfigurationError(service, [
            `${name} as an integer from ${minimum} to ${maximum}`,
        ]);
    }
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
        throw new MissingConfigurationError(service, [
            `${name} as an integer from ${minimum} to ${maximum}`,
        ]);
    }
    return value;
}
// Resolve only the supplied setting; callers select the environment or an
// injected timeout without reading credentials or duplicating the read policy.
function resolveMemoryTimeoutMs(rawValue) {
    return boundedIntegerValue('memory', 'PANDORA_MEMORY_TIMEOUT_MS', DEFAULT_MEMORY_TIMEOUT_MS, 250, 30000, rawValue);
}
function childDeletionCapabilityKeyring() {
    const raw = process.env[CHILD_DELETION_SIGNING_KEYS_ENV]?.trim();
    if (!raw)
        return undefined;
    let parsed;
    try {
        parsed = JSON.parse(raw);
    }
    catch {
        throw new MissingConfigurationError('supabase', [`valid ${CHILD_DELETION_SIGNING_KEYS_ENV}`]);
    }
    if (!parsed
        || typeof parsed !== 'object'
        || Array.isArray(parsed)
        || Object.keys(parsed).length !== 3
        || typeof parsed.activeKeyId !== 'string'
        || !CHILD_DELETION_KEY_ID_PATTERN.test(parsed.activeKeyId)
        || typeof parsed.reservationKeyId !== 'string'
        || !CHILD_DELETION_KEY_ID_PATTERN.test(parsed.reservationKeyId)
        || parsed.reservationKeyId === parsed.activeKeyId
        || !parsed.keys
        || typeof parsed.keys !== 'object'
        || Array.isArray(parsed.keys)) {
        throw new MissingConfigurationError('supabase', [`${CHILD_DELETION_SIGNING_KEYS_ENV} with exact activeKeyId, reservationKeyId, and keys fields`]);
    }
    const entries = Object.entries(parsed.keys);
    if (entries.length < 2 || entries.length > 8) {
        throw new MissingConfigurationError('supabase', [`${CHILD_DELETION_SIGNING_KEYS_ENV} with 2 to 8 verification keys`]);
    }
    const keys = {};
    for (const [keyId, encoded] of entries) {
        if (!CHILD_DELETION_KEY_ID_PATTERN.test(keyId)
            || typeof encoded !== 'string'
            || !/^[A-Za-z0-9_-]{43}$/.test(encoded)) {
            throw new MissingConfigurationError('supabase', [`${CHILD_DELETION_SIGNING_KEYS_ENV} with canonical 32-byte base64url keys`]);
        }
        const decoded = Buffer.from(encoded, 'base64url');
        if (decoded.length !== 32 || decoded.toString('base64url') !== encoded) {
            throw new MissingConfigurationError('supabase', [`${CHILD_DELETION_SIGNING_KEYS_ENV} with canonical 32-byte base64url keys`]);
        }
        keys[keyId] = encoded;
    }
    if (!Object.prototype.hasOwnProperty.call(keys, parsed.activeKeyId)) {
        throw new MissingConfigurationError('supabase', [`${CHILD_DELETION_SIGNING_KEYS_ENV} activeKeyId present in keys`]);
    }
    if (!Object.prototype.hasOwnProperty.call(keys, parsed.reservationKeyId)) {
        throw new MissingConfigurationError('supabase', [`${CHILD_DELETION_SIGNING_KEYS_ENV} reservationKeyId present in keys`]);
    }
    if (new Set(Object.values(keys)).size !== entries.length) {
        throw new MissingConfigurationError('supabase', [`${CHILD_DELETION_SIGNING_KEYS_ENV} with unique proof and reservation key material`]);
    }
    return {
        activeKeyId: parsed.activeKeyId,
        reservationKeyId: parsed.reservationKeyId,
        keys,
    };
}
function childDeletionConfigurationFingerprint(keyring) {
    const orderedKeys = {
        [keyring.activeKeyId]: keyring.keys[keyring.activeKeyId],
        [keyring.reservationKeyId]: keyring.keys[keyring.reservationKeyId],
    };
    for (const keyId of Object.keys(keyring.keys)
        .filter((candidate) => candidate !== keyring.activeKeyId
        && candidate !== keyring.reservationKeyId)
        .sort()) {
        orderedKeys[keyId] = keyring.keys[keyId];
    }
    const canonical = JSON.stringify({
        activeKeyId: keyring.activeKeyId,
        reservationKeyId: keyring.reservationKeyId,
        keys: orderedKeys,
    });
    return (0, crypto_1.createHash)('sha256').update(canonical, 'utf8').digest('hex');
}
function buildGitHubEnvironmentConfiguration(options = {}) {
    const login = process.env.GITHUB_LOGIN?.trim() || undefined;
    const allowedRepositories = commaSeparatedEnvironment('GITHUB_ALLOWED_REPOSITORIES');
    if (options.requireCanonicalOwner === true) {
        if (login?.toLowerCase() !== 'besfeng23') {
            throw new MissingConfigurationError('github', ['GITHUB_LOGIN=besfeng23']);
        }
        if (!allowedRepositories.some((repository) => repository.toLowerCase() === 'besfeng23/pandoras-box')) {
            throw new MissingConfigurationError('github', ['GITHUB_ALLOWED_REPOSITORIES containing besfeng23/pandoras-box']);
        }
    }
    return {
        id: process.env.MCPMASTER_GITHUB_ACCOUNT_ID?.trim() || 'environment',
        label: process.env.GITHUB_ACCOUNT_LABEL?.trim() || 'Environment GitHub account',
        authMode: 'pat',
        token: requiredEnvironmentValue('github', 'GITHUB_TOKEN'),
        allowMutations: process.env.GITHUB_ALLOW_MUTATIONS === 'true',
        baseUrl: 'https://api.github.com',
        login,
        allowedRepositories,
        grantedScopes: commaSeparatedEnvironment('GITHUB_GRANTED_SCOPES'),
    };
}
async function buildGitHubConfiguration(context) {
    // The parallel besfeng23 migration project can explicitly require its fresh
    // owner PAT. The default production path remains the governed OIDC/Vault
    // catalog unless this project-scoped switch is enabled.
    if (process.env.PANDORA_GITHUB_FORCE_PAT === 'true') {
        if (!process.env.GITHUB_TOKEN?.trim()) {
            throw new MissingConfigurationError('github', ['GITHUB_TOKEN (fresh besfeng23 PAT)']);
        }
        return buildGitHubEnvironmentConfiguration({ requireCanonicalOwner: true });
    }
    const oidcToken = context.vercelOidcToken || process.env.VERCEL_OIDC_TOKEN;
    if (oidcToken) {
        return new github_control_resolver_js_1.GitHubControlResolver().resolve(oidcToken, process.env.MCPMASTER_GITHUB_ACCOUNT_ID);
    }
    if (process.env.GITHUB_TOKEN?.trim()) {
        return buildGitHubEnvironmentConfiguration();
    }
    throw new MissingConfigurationError('github', [
        'Vercel OIDC request token or GITHUB_TOKEN',
    ]);
}
function buildSupabaseEnvironmentConfiguration() {
    const raw = requiredEnvironmentValue('supabase', 'SUPABASE_ACCOUNTS_JSON');
    let definitions;
    try {
        definitions = JSON.parse(raw);
    }
    catch {
        throw new MissingConfigurationError('supabase', ['valid SUPABASE_ACCOUNTS_JSON']);
    }
    if (!Array.isArray(definitions) || definitions.length === 0) {
        throw new MissingConfigurationError('supabase', ['non-empty SUPABASE_ACCOUNTS_JSON']);
    }
    return {
        accounts: definitions.map((definition) => ({
            id: definition.id,
            label: definition.label,
            authMode: definition.authMode || 'pat',
            token: requiredEnvironmentValue('supabase', definition.tokenEnv),
            allowMutations: definition.allowMutations === true,
            allowedOrganizationSlugs: definition.allowedOrganizationSlugs || [],
            allowedProjectRefs: definition.allowedProjectRefs || [],
            grantedScopes: definition.grantedScopes || [],
        })),
        timeoutMs: Number(process.env.SUPABASE_MANAGEMENT_TIMEOUT_MS || '10000'),
        maxResponseBytes: Number(process.env.SUPABASE_MANAGEMENT_MAX_RESPONSE_BYTES || '1000000'),
        childDeletionCapabilityKeyring: childDeletionCapabilityKeyring(),
    };
}
async function buildSupabaseConfiguration(context) {
    if (process.env.SUPABASE_ACCOUNTS_JSON?.trim()) {
        return buildSupabaseEnvironmentConfiguration();
    }
    const oidcToken = context.vercelOidcToken || process.env.VERCEL_OIDC_TOKEN;
    if (!oidcToken) {
        throw new MissingConfigurationError('supabase', [
            'Vercel OIDC request token or SUPABASE_ACCOUNTS_JSON',
        ]);
    }
    const resolved = await new supabase_control_resolver_js_1.SupabaseControlResolver().resolve(oidcToken);
    return {
        ...resolved,
        childDeletionCapabilityKeyring: childDeletionCapabilityKeyring(),
    };
}
function buildFlutterFlowEnvironmentConfiguration() {
    const raw = requiredEnvironmentValue('flutterflow', 'FLUTTERFLOW_ACCOUNTS_JSON');
    let definitions;
    try {
        definitions = JSON.parse(raw);
    }
    catch {
        throw new MissingConfigurationError('flutterflow', ['valid FLUTTERFLOW_ACCOUNTS_JSON']);
    }
    if (!Array.isArray(definitions) || definitions.length === 0) {
        throw new MissingConfigurationError('flutterflow', ['non-empty FLUTTERFLOW_ACCOUNTS_JSON']);
    }
    const accounts = definitions.map((definition) => {
        if (!definition
            || typeof definition !== 'object'
            || Array.isArray(definition)
            || typeof definition.id !== 'string'
            || typeof definition.label !== 'string'
            || typeof definition.tokenEnv !== 'string'
            || !/^FLUTTERFLOW_[A-Z0-9_]{1,96}$/.test(definition.tokenEnv)
            || !Array.isArray(definition.allowedProjectIds)
            || definition.allowedProjectIds.length === 0
            || !definition.allowedProjectIds.every((projectId) => (typeof projectId === 'string'
                && /^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$/.test(projectId)))) {
            throw new MissingConfigurationError('flutterflow', [
                'FLUTTERFLOW_ACCOUNTS_JSON entries with id, label, a FLUTTERFLOW_* tokenEnv, and valid allowedProjectIds',
            ]);
        }
        const baseUrl = definition.baseUrl || FLUTTERFLOW_API_ORIGIN;
        if (baseUrl !== FLUTTERFLOW_API_ORIGIN) {
            throw new MissingConfigurationError('flutterflow', [
                `baseUrl exactly equal to ${FLUTTERFLOW_API_ORIGIN}`,
            ]);
        }
        return {
            id: definition.id,
            label: definition.label,
            authMode: 'api_token',
            token: requiredEnvironmentValue('flutterflow', definition.tokenEnv),
            baseUrl,
            allowedProjectIds: definition.allowedProjectIds,
            grantedScopes: Array.isArray(definition.grantedScopes) ? definition.grantedScopes : [],
        };
    });
    return {
        accounts,
        timeoutMs: boundedIntegerEnvironment('flutterflow', 'FLUTTERFLOW_API_TIMEOUT_MS', 10000, 250, 30000),
        maxResponseBytes: boundedIntegerEnvironment('flutterflow', 'FLUTTERFLOW_API_MAX_RESPONSE_BYTES', 1000000, 1024, 2000000),
    };
}
function buildVercelEnvironmentConfiguration(allowEmpty = false) {
    const raw = process.env.VERCEL_ACCOUNTS_JSON?.trim();
    if (!raw) {
        if (allowEmpty) {
            return {
                accounts: [],
                timeoutMs: boundedIntegerEnvironment('vercel', 'VERCEL_API_TIMEOUT_MS', 15000, 250, 30000),
                maxResponseBytes: boundedIntegerEnvironment('vercel', 'VERCEL_API_MAX_RESPONSE_BYTES', 1000000, 1024, 2000000),
            };
        }
        throw new MissingConfigurationError('vercel', ['VERCEL_ACCOUNTS_JSON']);
    }
    let definitions;
    try {
        definitions = JSON.parse(raw);
    }
    catch {
        throw new MissingConfigurationError('vercel', ['valid VERCEL_ACCOUNTS_JSON']);
    }
    if (!Array.isArray(definitions) || definitions.length === 0) {
        if (allowEmpty) {
            return {
                accounts: [],
                timeoutMs: boundedIntegerEnvironment('vercel', 'VERCEL_API_TIMEOUT_MS', 15000, 250, 30000),
                maxResponseBytes: boundedIntegerEnvironment('vercel', 'VERCEL_API_MAX_RESPONSE_BYTES', 1000000, 1024, 2000000),
            };
        }
        throw new MissingConfigurationError('vercel', ['non-empty VERCEL_ACCOUNTS_JSON']);
    }
    const accounts = definitions.map((definition) => {
        if (!definition
            || typeof definition !== 'object'
            || Array.isArray(definition)
            || typeof definition.id !== 'string'
            || typeof definition.label !== 'string'
            || typeof definition.tokenEnv !== 'string'
            || !/^VERCEL_[A-Z0-9_]{1,96}$/.test(definition.tokenEnv)) {
            throw new MissingConfigurationError('vercel', [
                'VERCEL_ACCOUNTS_JSON entries with id, label, and a VERCEL_* tokenEnv',
            ]);
        }
        const baseUrl = definition.baseUrl || VERCEL_API_ORIGIN;
        if (baseUrl !== VERCEL_API_ORIGIN) {
            throw new MissingConfigurationError('vercel', [`baseUrl exactly equal to ${VERCEL_API_ORIGIN}`]);
        }
        return {
            id: definition.id,
            label: definition.label,
            authMode: 'api_token',
            token: requiredEnvironmentValue('vercel', definition.tokenEnv),
            baseUrl,
            ...(typeof definition.defaultTeamId === 'string' && definition.defaultTeamId.trim()
                ? { defaultTeamId: definition.defaultTeamId.trim() }
                : {}),
            allowedTeamIds: Array.isArray(definition.allowedTeamIds) && definition.allowedTeamIds.length > 0
                ? definition.allowedTeamIds
                : ['*'],
            allowMutations: definition.allowMutations === true,
            grantedScopes: Array.isArray(definition.grantedScopes)
                ? definition.grantedScopes
                : ['vercel:read', ...(definition.allowMutations === true ? ['vercel:write'] : [])],
        };
    });
    return {
        accounts,
        timeoutMs: boundedIntegerEnvironment('vercel', 'VERCEL_API_TIMEOUT_MS', 15000, 250, 30000),
        maxResponseBytes: boundedIntegerEnvironment('vercel', 'VERCEL_API_MAX_RESPONSE_BYTES', 1000000, 1024, 2000000),
    };
}
function buildPostHogEnvironmentConfiguration(allowEmpty = false) {
    const raw = process.env.POSTHOG_ACCOUNTS_JSON?.trim();
    if (!raw) {
        if (allowEmpty) {
            return {
                accounts: [],
                timeoutMs: boundedIntegerEnvironment('posthog', 'POSTHOG_API_TIMEOUT_MS', 15000, 250, 30000),
                maxResponseBytes: boundedIntegerEnvironment('posthog', 'POSTHOG_API_MAX_RESPONSE_BYTES', 1000000, 1024, 2000000),
            };
        }
        throw new MissingConfigurationError('posthog', ['POSTHOG_ACCOUNTS_JSON']);
    }
    let definitions;
    try {
        definitions = JSON.parse(raw);
    }
    catch {
        throw new MissingConfigurationError('posthog', ['valid POSTHOG_ACCOUNTS_JSON']);
    }
    if (!Array.isArray(definitions) || definitions.length === 0) {
        if (allowEmpty) {
            return {
                accounts: [],
                timeoutMs: boundedIntegerEnvironment('posthog', 'POSTHOG_API_TIMEOUT_MS', 15000, 250, 30000),
                maxResponseBytes: boundedIntegerEnvironment('posthog', 'POSTHOG_API_MAX_RESPONSE_BYTES', 1000000, 1024, 2000000),
            };
        }
        throw new MissingConfigurationError('posthog', ['non-empty POSTHOG_ACCOUNTS_JSON']);
    }
    const accounts = definitions.map((definition) => {
        if (!definition
            || typeof definition !== 'object'
            || Array.isArray(definition)
            || typeof definition.id !== 'string'
            || typeof definition.label !== 'string'
            || typeof definition.tokenEnv !== 'string'
            || !/^POSTHOG_[A-Z0-9_]{1,96}$/.test(definition.tokenEnv)) {
            throw new MissingConfigurationError('posthog', [
                'POSTHOG_ACCOUNTS_JSON entries with id, label, and a POSTHOG_* tokenEnv',
            ]);
        }
        const host = definition.host || 'https://us.posthog.com';
        if (!ALLOWED_POSTHOG_HOSTS.has(host)) {
            throw new MissingConfigurationError('posthog', [
                'host in https://us.posthog.com, https://eu.posthog.com, or https://app.posthog.com',
            ]);
        }
        return {
            id: definition.id,
            label: definition.label,
            authMode: 'personal_api_key',
            token: requiredEnvironmentValue('posthog', definition.tokenEnv),
            host,
            ...(definition.defaultProjectId !== undefined && String(definition.defaultProjectId).trim()
                ? { defaultProjectId: String(definition.defaultProjectId).trim() }
                : {}),
            allowedProjectIds: Array.isArray(definition.allowedProjectIds) && definition.allowedProjectIds.length > 0
                ? definition.allowedProjectIds.map((entry) => String(entry).trim())
                : ['*'],
            allowMutations: definition.allowMutations === true,
            grantedScopes: Array.isArray(definition.grantedScopes)
                ? definition.grantedScopes
                : ['posthog:read', ...(definition.allowMutations === true ? ['posthog:write'] : [])],
        };
    });
    return {
        accounts,
        timeoutMs: boundedIntegerEnvironment('posthog', 'POSTHOG_API_TIMEOUT_MS', 15000, 250, 30000),
        maxResponseBytes: boundedIntegerEnvironment('posthog', 'POSTHOG_API_MAX_RESPONSE_BYTES', 1000000, 1024, 2000000),
    };
}
function buildGoogleAnalyticsEnvironmentConfiguration(allowEmpty = false) {
    const raw = process.env.GA_ACCOUNTS_JSON?.trim();
    if (!raw) {
        if (allowEmpty) {
            return {
                accounts: [],
                timeoutMs: boundedIntegerEnvironment('google_analytics', 'GA_API_TIMEOUT_MS', 15000, 250, 30000),
                maxResponseBytes: boundedIntegerEnvironment('google_analytics', 'GA_API_MAX_RESPONSE_BYTES', 1000000, 1024, 2000000),
            };
        }
        throw new MissingConfigurationError('google_analytics', ['GA_ACCOUNTS_JSON']);
    }
    let definitions;
    try {
        definitions = JSON.parse(raw);
    }
    catch {
        throw new MissingConfigurationError('google_analytics', ['valid GA_ACCOUNTS_JSON']);
    }
    if (!Array.isArray(definitions) || definitions.length === 0) {
        if (allowEmpty) {
            return {
                accounts: [],
                timeoutMs: boundedIntegerEnvironment('google_analytics', 'GA_API_TIMEOUT_MS', 15000, 250, 30000),
                maxResponseBytes: boundedIntegerEnvironment('google_analytics', 'GA_API_MAX_RESPONSE_BYTES', 1000000, 1024, 2000000),
            };
        }
        throw new MissingConfigurationError('google_analytics', ['non-empty GA_ACCOUNTS_JSON']);
    }
    const accounts = definitions.map((definition) => {
        const credEnv = definition?.credentialEnv || definition?.tokenEnv;
        if (!definition
            || typeof definition !== 'object'
            || Array.isArray(definition)
            || typeof definition.id !== 'string'
            || typeof definition.label !== 'string'
            || typeof credEnv !== 'string'
            || !/^(?:GA|GOOGLE_ANALYTICS)_[A-Z0-9_]{1,96}$/.test(credEnv)) {
            throw new MissingConfigurationError('google_analytics', [
                'GA_ACCOUNTS_JSON entries with id, label, and a GA_* or GOOGLE_ANALYTICS_* credentialEnv',
            ]);
        }
        const authMode = ['service_account', 'oauth_refresh', 'bearer'].includes(definition.authMode)
            ? definition.authMode
            : 'service_account';
        return {
            id: definition.id,
            label: definition.label,
            authMode,
            credential: requiredEnvironmentValue('google_analytics', credEnv),
            ...(definition.defaultPropertyId !== undefined && String(definition.defaultPropertyId).trim()
                ? { defaultPropertyId: String(definition.defaultPropertyId).trim() }
                : {}),
            allowedPropertyIds: Array.isArray(definition.allowedPropertyIds) && definition.allowedPropertyIds.length > 0
                ? definition.allowedPropertyIds.map((entry) => String(entry).trim())
                : ['*'],
            allowMutations: definition.allowMutations === true,
            grantedScopes: Array.isArray(definition.grantedScopes)
                ? definition.grantedScopes
                : ['ga:read', ...(definition.allowMutations === true ? ['ga:write'] : [])],
        };
    });
    return {
        accounts,
        timeoutMs: boundedIntegerEnvironment('google_analytics', 'GA_API_TIMEOUT_MS', 15000, 250, 30000),
        maxResponseBytes: boundedIntegerEnvironment('google_analytics', 'GA_API_MAX_RESPONSE_BYTES', 1000000, 1024, 2000000),
    };
}
function sanitizeProviderConnections(github, supabase, flutterflow, extras = {}) {
    return [
        {
            id: github.id,
            provider: 'github',
            label: github.label,
            account: github.login || github.id,
            mutations: github.allowMutations,
            scopes: [...github.grantedScopes],
            targets: {
                accounts: [github.login || github.id],
                repositories: [...github.allowedRepositories],
                organizations: [],
                projects: [],
            },
        },
        ...supabase.accounts.map((account) => ({
            id: account.id,
            provider: 'supabase',
            label: account.label,
            account: account.id,
            mutations: account.allowMutations,
            scopes: [...(account.grantedScopes || [])],
            targets: {
                accounts: [account.id],
                repositories: [],
                organizations: [...account.allowedOrganizationSlugs],
                projects: [...account.allowedProjectRefs],
            },
            capabilitySigning: {
                childDeletion: supabase.childDeletionCapabilityKeyring
                    ? {
                        configured: true,
                        activeKeyId: supabase.childDeletionCapabilityKeyring.activeKeyId,
                        reservationKeyId: supabase.childDeletionCapabilityKeyring.reservationKeyId,
                        verificationKeyIds: Object.keys(supabase.childDeletionCapabilityKeyring.keys).sort(),
                        verificationKeyCount: Object.keys(supabase.childDeletionCapabilityKeyring.keys).length,
                        configurationFingerprintSha256: childDeletionConfigurationFingerprint(supabase.childDeletionCapabilityKeyring),
                    }
                    : {
                        configured: false,
                        activeKeyId: null,
                        reservationKeyId: null,
                        verificationKeyIds: [],
                        verificationKeyCount: 0,
                        configurationFingerprintSha256: null,
                    },
            },
        })),
        ...(flutterflow?.accounts || []).map((account) => ({
            id: account.id,
            provider: 'flutterflow',
            label: account.label,
            account: account.id,
            mutations: false,
            scopes: [...(account.grantedScopes || [])],
            targets: {
                accounts: [account.id],
                repositories: [],
                organizations: [],
                projects: [...account.allowedProjectIds],
            },
        })),
        ...(extras.vercel?.accounts || []).map((account) => ({
            id: account.id,
            provider: 'vercel',
            label: account.label,
            account: account.id,
            mutations: account.allowMutations,
            scopes: [...(account.grantedScopes || [])],
            targets: {
                accounts: [account.id],
                repositories: [],
                organizations: [...account.allowedTeamIds],
                projects: [],
            },
        })),
        ...(extras.posthog?.accounts || []).map((account) => ({
            id: account.id,
            provider: 'posthog',
            label: account.label,
            account: account.id,
            mutations: account.allowMutations,
            scopes: [...(account.grantedScopes || [])],
            targets: {
                accounts: [account.id],
                repositories: [],
                organizations: [],
                projects: [...account.allowedProjectIds],
            },
        })),
        ...(extras.googleAnalytics?.accounts || []).map((account) => ({
            id: account.id,
            provider: 'google_analytics',
            label: account.label,
            account: account.id,
            mutations: account.allowMutations,
            scopes: [...(account.grantedScopes || [])],
            targets: {
                accounts: [account.id],
                repositories: [],
                organizations: [],
                projects: [...account.allowedPropertyIds],
            },
        })),
    ];
}
async function buildProviderConnectionMetadata(context = {}) {
    const [github, supabase] = await Promise.all([
        buildGitHubConfiguration(context),
        buildSupabaseConfiguration(context),
    ]);
    let flutterflow;
    if (process.env.FLUTTERFLOW_ACCOUNTS_JSON?.trim()) {
        try {
            flutterflow = buildFlutterFlowEnvironmentConfiguration();
        }
        catch (error) {
            if (!(error instanceof MissingConfigurationError))
                throw error;
        }
    }
    let vercel;
    if (process.env.VERCEL_ACCOUNTS_JSON?.trim()) {
        try {
            vercel = buildVercelEnvironmentConfiguration();
        }
        catch (error) {
            if (!(error instanceof MissingConfigurationError))
                throw error;
        }
    }
    let posthog;
    if (process.env.POSTHOG_ACCOUNTS_JSON?.trim()) {
        try {
            posthog = buildPostHogEnvironmentConfiguration();
        }
        catch (error) {
            if (!(error instanceof MissingConfigurationError))
                throw error;
        }
    }
    let googleAnalytics;
    if (process.env.GA_ACCOUNTS_JSON?.trim()) {
        try {
            googleAnalytics = buildGoogleAnalyticsEnvironmentConfiguration();
        }
        catch (error) {
            if (!(error instanceof MissingConfigurationError))
                throw error;
        }
    }
    return sanitizeProviderConnections(github, supabase, flutterflow, {
        vercel,
        posthog,
        googleAnalytics,
    });
}
function memoryNamespaces() {
    const configured = commaSeparatedEnvironment('PANDORA_MEMORY_ALLOWED_NAMESPACES');
    const values = configured.length > 0 ? configured : ['real_life'];
    const invalid = values.filter((value) => value !== 'real_life' && value !== 'au');
    if (invalid.length > 0) {
        throw new MissingConfigurationError('memory', [
            'valid PANDORA_MEMORY_ALLOWED_NAMESPACES (real_life,au)',
        ]);
    }
    return [...new Set(values)];
}
function memoryOrigin() {
    const baseUrl = process.env.PANDORA_MEMORY_BASE_URL?.trim() || DEFAULT_MEMORY_ORIGIN;
    let origin;
    try {
        origin = new URL(baseUrl);
    }
    catch {
        throw new MissingConfigurationError('memory', ['valid PANDORA_MEMORY_BASE_URL']);
    }
    if (origin.protocol !== 'https:'
        || origin.username
        || origin.password
        || origin.search
        || origin.hash
        || (origin.pathname !== '/' && origin.pathname !== '')) {
        throw new MissingConfigurationError('memory', [
            'PANDORA_MEMORY_BASE_URL as an HTTPS origin without credentials, path, query, or fragment',
        ]);
    }
    if (QUARANTINED_MEMORY_ORIGINS.has(origin.origin)) {
        throw new MissingConfigurationError('memory', [
            `PANDORA_MEMORY_BASE_URL that is not the quarantined legacy origin ${origin.origin}; the canonical origin is ${DEFAULT_MEMORY_ORIGIN}`,
        ]);
    }
    return origin.origin;
}
function memoryScopes() {
    const configured = commaSeparatedEnvironment('PANDORA_MEMORY_GRANTED_SCOPES');
    const scopes = configured.length > 0
        ? [...new Set(configured)]
        : ['memory:health', 'memory:read'];
    const invalid = scopes.filter((scope) => scope !== 'memory:health'
        && scope !== 'memory:read'
        && scope !== 'memory:write'
        && scope !== 'memory:evidence-candidate:submit');
    if (invalid.length > 0) {
        throw new MissingConfigurationError('memory', [
            'valid PANDORA_MEMORY_GRANTED_SCOPES (memory:health,memory:read,memory:write,memory:evidence-candidate:submit)',
        ]);
    }
    return scopes;
}
function memoryMutationsEnabled() {
    return process.env.PANDORA_MEMORY_ALLOW_MUTATIONS === 'true';
}
function buildMemoryConfiguration(context) {
    const oidcToken = context.vercelOidcToken?.trim()
        || process.env.VERCEL_OIDC_TOKEN?.trim();
    if (!oidcToken) {
        throw new MissingConfigurationError('memory', [
            'Vercel OIDC request token',
        ]);
    }
    if (oidcToken.length < 64) {
        throw new MissingConfigurationError('memory', [
            'valid Vercel OIDC request token',
        ]);
    }
    return {
        baseUrl: memoryOrigin(),
        oidcToken,
        allowedNamespaces: memoryNamespaces(),
        grantedScopes: memoryScopes(),
        allowMutations: memoryMutationsEnabled(),
        timeoutMs: resolveMemoryTimeoutMs(process.env.PANDORA_MEMORY_TIMEOUT_MS),
        maxResponseBytes: boundedIntegerEnvironment('memory', 'PANDORA_MEMORY_MAX_RESPONSE_BYTES', 500000, 1024, 2000000),
    };
}
async function buildToolConfiguration(toolName, context = {}) {
    const entry = tool_catalog_js_1.toolRegistry[toolName];
    if (!entry) {
        throw new UnknownToolError(toolName);
    }
    if (entry.handler === 'github') {
        const github = await buildGitHubConfiguration(context);
        if (process.env.VERCEL_ENV !== 'production') {
            return { github };
        }
        const oidc = context.vercelOidcToken || process.env.VERCEL_OIDC_TOKEN;
        if (toolName === 'github.list-repositories') {
            const bindings = installationBindings(github);
            if (!bindings.length || !oidc) {
                return { github };
            }
            return {
                github,
                resolveInstallationList: async () => {
                    const resolver = new GitHubConnectResolver();
                    const seen = new Map();
                    for (const binding of bindings) {
                        const key = `${binding.connectorUid}:${binding.installationId}`;
                        if (seen.has(key)) continue;
                        seen.set(key, binding);
                    }
                    const tokens = [];
                    for (const binding of seen.values()) {
                        try {
                            const resolved = await resolver.resolve(oidc, {
                                connectorUid: binding.connectorUid,
                                installationId: binding.installationId,
                                accountId: github.id,
                                installationWide: true,
                                allowedRepositories: github.allowedRepositories,
                                allowMutations: false,
                                grantedScopes: github.grantedScopes,
                                requiredProviderScopes: entry.manifest.requiredProviderScopes,
                                toolName,
                            });
                            tokens.push(resolved.token);
                        }
                        catch {
                            // Best-effort supplement to catalog repository listing.
                        }
                    }
                    return tokens;
                },
            };
        }
        if (entry.manifest.scope !== 'repository') {
            return { github };
        }
        const routes = repositoryRoutes(github);
        if (!routes) return { github };
        // Defer the exchange until the executor has checked the actual repository
        // and policy. A missing OIDC identity or refused exchange must fail closed.
        return {
            github,
            resolveRepository: async (requestedTool, fullName, requestedFullName) => {
                if (requestedTool !== toolName) {
                    throw new Error('GitHub repository configuration belongs to a different tool');
                }
                const route = routes.get(fullName, requestedFullName);
                if (route?.kind === 'catalog') {
                    return { ...github, allowedRepositories: [route.repository] };
                }
                if (route?.kind !== 'installation' || route.accountId !== github.id) {
                    throw new Error('No authorized GitHub repository route');
                }
                return new GitHubConnectResolver().resolve(oidc, {
                    connectorUid: route.connectorUid,
                    installationId: route.installationId,
                    accountId: github.id,
                    allowedRepositories: [route.repository],
                    allowMutations: github.allowMutations,
                    grantedScopes: github.grantedScopes,
                    requiredProviderScopes: entry.manifest.requiredProviderScopes,
                    toolName,
                });
            },
        };
    }
    if (entry.handler === 'memory') {
        const memory = buildMemoryConfiguration(context);
        if (['memory.reviewSnapshot', 'memory.reviewReceipt', 'memory.reviewCandidate'].includes(toolName)) {
            // Only the authenticated MCP handler supplies this ephemeral bearer.
            // The separate Auth verifier still independently validates it.
            memory.ownerAuthorization = context.memoryOwnerAuthorization;
            memory.ownerReviewTimeoutMs = 30000;
        }
        return { memory };
    }
    if (entry.handler === 'flutterflow') {
        return { flutterflow: buildFlutterFlowEnvironmentConfiguration() };
    }
    if (entry.handler === 'vercel') {
        return { vercel: buildVercelEnvironmentConfiguration(toolName === 'vercel.list-accounts') };
    }
    if (entry.handler === 'posthog') {
        return { posthog: buildPostHogEnvironmentConfiguration(toolName === 'posthog.list-accounts') };
    }
    if (entry.handler === 'google_analytics') {
        return { google_analytics: buildGoogleAnalyticsEnvironmentConfiguration(toolName === 'ga.list-accounts') };
    }
    const supabase = await buildSupabaseConfiguration(context);
    return {
        supabase: {
            ...supabase,
            destructiveCapabilityReservation: context.destructiveCapabilityReservation,
        },
    };
}
function inspectToolConfiguration(toolName) {
    const entry = tool_catalog_js_1.toolRegistry[toolName];
    if (!entry)
        throw new UnknownToolError(toolName);
    try {
        if (entry.handler === 'github') {
            if (process.env.GITHUB_TOKEN?.trim()) {
                buildGitHubEnvironmentConfiguration();
                return { configured: true, missing: [] };
            }
            if (process.env.VERCEL === '1' || process.env.VERCEL_ENV || process.env.VERCEL_OIDC_TOKEN) {
                return { configured: true, missing: [] };
            }
            return {
                configured: false,
                missing: ['Vercel OIDC runtime or GITHUB_TOKEN'],
            };
        }
        if (entry.handler === 'memory') {
            memoryOrigin();
            memoryNamespaces();
            memoryScopes();
            memoryMutationsEnabled();
            resolveMemoryTimeoutMs(process.env.PANDORA_MEMORY_TIMEOUT_MS);
            boundedIntegerEnvironment('memory', 'PANDORA_MEMORY_MAX_RESPONSE_BYTES', 500000, 1024, 2000000);
            if (process.env.VERCEL === '1' || process.env.VERCEL_ENV || process.env.VERCEL_OIDC_TOKEN) {
                return { configured: true, missing: [] };
            }
            return {
                configured: false,
                missing: ['Vercel OIDC runtime'],
            };
        }
        if (entry.handler === 'flutterflow') {
            if (!process.env.FLUTTERFLOW_ACCOUNTS_JSON?.trim()) {
                return {
                    configured: false,
                    missing: ['FLUTTERFLOW_ACCOUNTS_JSON'],
                };
            }
            buildFlutterFlowEnvironmentConfiguration();
            return { configured: true, missing: [] };
        }
        if (entry.handler === 'vercel') {
            buildVercelEnvironmentConfiguration(false);
            return { configured: true, missing: [] };
        }
        if (entry.handler === 'posthog') {
            buildPostHogEnvironmentConfiguration(false);
            return { configured: true, missing: [] };
        }
        if (entry.handler === 'google_analytics') {
            buildGoogleAnalyticsEnvironmentConfiguration(false);
            return { configured: true, missing: [] };
        }
        if (process.env.SUPABASE_ACCOUNTS_JSON?.trim()) {
            buildSupabaseEnvironmentConfiguration();
            if (['supabase.prepare-child-deletion-reconciliation', 'supabase.delete-child-branch', 'supabase.read-child-deletion-reconciliation'].includes(toolName)
                && !childDeletionCapabilityKeyring()) {
                return { configured: false, missing: [CHILD_DELETION_SIGNING_KEYS_ENV] };
            }
            return { configured: true, missing: [] };
        }
        if (process.env.VERCEL === '1' || process.env.VERCEL_ENV || process.env.VERCEL_OIDC_TOKEN) {
            if (['supabase.prepare-child-deletion-reconciliation', 'supabase.delete-child-branch', 'supabase.read-child-deletion-reconciliation'].includes(toolName)
                && !childDeletionCapabilityKeyring()) {
                return { configured: false, missing: [CHILD_DELETION_SIGNING_KEYS_ENV] };
            }
            return { configured: true, missing: [] };
        }
        return {
            configured: false,
            missing: ['Vercel OIDC runtime or SUPABASE_ACCOUNTS_JSON'],
        };
    }
    catch (error) {
        if (error instanceof MissingConfigurationError) {
            return { configured: false, missing: error.missing };
        }
        throw error;
    }
}
//# sourceMappingURL=service-config.js.map
