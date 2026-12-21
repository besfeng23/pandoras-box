"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sourceAuthorityPolicy = void 0;
exports.canonicalMemoryProjectKey = canonicalMemoryProjectKey;
exports.memoryProjectKeyForProjectOsIntake = memoryProjectKeyForProjectOsIntake;
exports.memoryProjectKeyForPlanArgs = memoryProjectKeyForPlanArgs;
exports.repositorySourceStatus = repositorySourceStatus;
exports.isOperationalRepository = isOperationalRepository;
exports.assertOperationalRepository = assertOperationalRepository;
const fs_1 = require("node:fs");
const path_1 = require("node:path");

const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const PROJECT_KEY = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const POLICY_PATH = (0, path_1.resolve)(__dirname, '..', '..', 'SOURCE_AUTHORITY_POLICY.json');
const TEMPORARY_MEMORY_BOOTSTRAP_KEYS = new Set(['pandoras-box-memory', 'plp-boracay']);
const CANONICAL_SUPABASE_PROJECT_REF = 'jcyqixttuebxqqfkjonq';
const GATEWAY_SUPABASE_PROJECT_REFS = new Set([CANONICAL_SUPABASE_PROJECT_REF, 'ezevdupejriywcwqaskl']);
const MEMORY_SUPABASE_PROJECT_REFS = new Set(['xyefkykwuppbweabvvmk']);
const GATEWAY_OPERATIONAL_REPOSITORIES = new Set(['besfeng23/pandoras-box']);
const MEMORY_OPERATIONAL_REPOSITORIES = new Set(['besfeng23/memory', 'besfeng23/pandoras-box-memory']);
const GATEWAY_ACCOUNT_SCOPE_TOOLS = new Set([
    "vercel.list-accounts",
    "posthog.list-accounts",
    "ga.list-accounts",
    "supabase.list-accounts",
    "supabase.list-organizations",
]);
const GATEWAY_VERCEL_PROJECT_IDS = new Set([
    "prj_Y5rZVcq8xJVzHVt4uvfmg9wPvXMk",
]);
const GATEWAY_POSTHOG_PROJECT_IDS = new Set(["526760"]);


function loadPolicy() {
    const parsed = JSON.parse((0, fs_1.readFileSync)(POLICY_PATH, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || parsed.mode !== 'fail_closed') {
        throw new Error('source authority policy is missing or not fail closed');
    }
    if (!Array.isArray(parsed.deprecated_operational_sources)) {
        throw new Error('source authority policy has no deprecated operational sources');
    }
    if (typeof parsed.project_key !== 'string' || !PROJECT_KEY.test(parsed.project_key)) {
        throw new Error('source authority policy has no valid canonical project key');
    }
    if (!parsed.canonical || typeof parsed.canonical !== 'object'
        || typeof parsed.canonical.vercel_project_name !== 'string'
        || !PROJECT_KEY.test(parsed.canonical.vercel_project_name)) {
        throw new Error('source authority policy has no valid Pandora control project key');
    }
    return Object.freeze(parsed);
}

exports.sourceAuthorityPolicy = loadPolicy();

function canonicalMemoryProjectKey() {
    return exports.sourceAuthorityPolicy.project_key;
}
function memoryProjectKeyForProjectOsIntake(projectKey) {
    if (typeof projectKey !== 'string')
        throw new Error('Pandora project key is required for Memory hydration');
    const normalized = projectKey.trim().toLowerCase();
    if (!PROJECT_KEY.test(normalized))
        throw new Error(`Pandora project key is invalid: ${projectKey}`);
    const canonicalRepositoryKey = typeof exports.sourceAuthorityPolicy.canonical.source_repository === 'string'
        ? exports.sourceAuthorityPolicy.canonical.source_repository.trim().toLowerCase().split('/').pop()
        : undefined;
    return normalized === exports.sourceAuthorityPolicy.canonical.vercel_project_name
        || normalized === canonicalRepositoryKey
        || TEMPORARY_MEMORY_BOOTSTRAP_KEYS.has(normalized)
        ? canonicalMemoryProjectKey()
        : normalized;
}
function memoryProjectKeyForPlanArgs(args, tool) {
    if (!args || typeof args !== 'object' || Array.isArray(args))
        return undefined;
    const explicitKey = typeof args.projectKey === 'string' && args.projectKey.trim()
        ? args.projectKey
        : (typeof args.project_key === 'string' && args.project_key.trim()
            ? args.project_key
            : undefined);
    if (explicitKey !== undefined) {
        try {
            return memoryProjectKeyForProjectOsIntake(explicitKey);
        }
        catch {
            return undefined;
        }
    }
    const normalizedTool = typeof tool === 'string' ? tool.trim().toLowerCase() : '';
    if (GATEWAY_ACCOUNT_SCOPE_TOOLS.has(normalizedTool)) {
        return canonicalMemoryProjectKey();
    }
    const projectIdValue = [args.projectId, args.project_id].find((value) =>
        typeof value === 'string' || typeof value === 'number'
    );
    const projectId = projectIdValue === undefined ? '' : String(projectIdValue).trim();
    const pathSegments = Array.isArray(args.pathSegments)
        ? args.pathSegments.filter((segment) => typeof segment === 'string').map((segment) => segment.trim())
        : [];
    if (normalizedTool.startsWith('vercel.') &&
        (GATEWAY_VERCEL_PROJECT_IDS.has(projectId) ||
            pathSegments.some((segment) => GATEWAY_VERCEL_PROJECT_IDS.has(segment)))) {
        return canonicalMemoryProjectKey();
    }
    if (normalizedTool.startsWith('posthog.') &&
        (GATEWAY_POSTHOG_PROJECT_IDS.has(projectId) ||
            pathSegments.some((segment) => GATEWAY_POSTHOG_PROJECT_IDS.has(segment)))) {
        return canonicalMemoryProjectKey();
    }
    const owner = typeof args.owner === 'string' ? args.owner.trim() : '';
    const repo = typeof args.repo === 'string' ? args.repo.trim() : '';
    const repoFromParts = owner && repo ? `${owner}/${repo}` : '';
    const repoFromFull = typeof args.repository === 'string' && args.repository.includes('/')
        ? args.repository.trim()
        : (typeof args.repository_full_name === 'string' && args.repository_full_name.includes('/')
            ? args.repository_full_name.trim()
            : '');
    const repository = (repoFromParts || repoFromFull).toLowerCase();
    const canonicalSourceRepo = typeof exports.sourceAuthorityPolicy.canonical?.source_repository === 'string'
        ? exports.sourceAuthorityPolicy.canonical.source_repository.trim().toLowerCase()
        : '';
    const canonicalMemoryRepo = typeof exports.sourceAuthorityPolicy.canonical?.memory_repository === 'string'
        ? exports.sourceAuthorityPolicy.canonical.memory_repository.trim().toLowerCase()
        : '';
    if (repository && (repository === canonicalSourceRepo || repository === canonicalMemoryRepo || GATEWAY_OPERATIONAL_REPOSITORIES.has(repository))) {
        return canonicalMemoryProjectKey();
    }
    if (repository && MEMORY_OPERATIONAL_REPOSITORIES.has(repository)) {
        return 'memory';
    }
    const projectRef = typeof args.projectRef === 'string' && args.projectRef.trim()
        ? args.projectRef.trim()
        : (typeof args.project_ref === 'string' && args.project_ref.trim()
            ? args.project_ref.trim()
            : '');
    if (GATEWAY_SUPABASE_PROJECT_REFS.has(projectRef)) {
        return canonicalMemoryProjectKey();
    }
    if (MEMORY_SUPABASE_PROJECT_REFS.has(projectRef)) {
        return 'memory';
    }
    return undefined;
}

function normalizedRepository(repository) {
    if (typeof repository !== 'string')
        return '';
    const normalized = repository.trim();
    return REPOSITORY.test(normalized) ? normalized.toLowerCase() : '';
}

function repositorySourceStatus(repository, policy = exports.sourceAuthorityPolicy) {
    const normalized = normalizedRepository(repository);
    if (!normalized)
        return 'invalid';
    const [owner] = normalized.split('/');
    for (const source of policy.deprecated_operational_sources) {
        if (!source || source.status !== 'historical_only')
            continue;
        const value = typeof source.value === 'string' ? source.value.trim().toLowerCase() : '';
        if ((source.type === 'github_owner' && owner === value)
            || (source.type === 'github_repository' && normalized === value)) {
            return 'historical_only';
        }
    }
    return 'operational';
}

function isOperationalRepository(repository, policy = exports.sourceAuthorityPolicy) {
    return repositorySourceStatus(repository, policy) === 'operational';
}

function assertOperationalRepository(repository, action = 'operate on') {
    const status = repositorySourceStatus(repository);
    if (status === 'invalid')
        throw new Error(`repository is invalid: ${repository}`);
    if (status !== 'operational') {
        throw new Error(`source authority rejected ${action} historical-only repository ${repository}`);
    }
}
