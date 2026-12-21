"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.toolRegistry = void 0;
exports.getAllTools = getAllTools;
exports.getRuntimeToolDefinition = getRuntimeToolDefinition;
exports.executeTool = executeTool;
const github_js_1 = require("../tools/github.js");
const github_bundle_js_1 = require("../tools/github-bundle.js");
const flutterflow_js_1 = require("../tools/flutterflow.js");
const vercel_js_1 = require("../tools/vercel.js");
const posthog_js_1 = require("../tools/posthog.js");
const google_analytics_js_1 = require("../tools/google-analytics.js");
const memory_js_1 = require("../tools/memory.js");
const provider_api_js_1 = require("../tools/provider-api.js");
const supabase_auth_security_js_1 = require("../tools/supabase-auth-security.js");
const supabase_js_1 = require("../tools/supabase.js");
const tool_manifest_js_1 = require("./tool-manifest.js");
const result_redaction_js_1 = require("./result-redaction.js");
const source_authority_js_1 = require("./source-authority.js");
const provider_execution_state_machine_js_1 = require("./provider-execution-state-machine.js");
function localPolicyDenial(message) {
    return (0, provider_execution_state_machine_js_1.markProviderOutcome)(Object.assign(new Error(message), { status: 403 }), 'failed_before_side_effects', 'local_policy_denial');
}
const githubDefinitions = {
    ...github_js_1.githubTools,
    // The server method and executor case already existed, but the tool was never
    // registered in the public catalog. The manifest inventory exposed the drift.
    'github.get-workflow-run': {
        description: 'Get one GitHub Actions workflow run by ID',
        parameters: {
            type: 'object',
            properties: {
                owner: { type: 'string', description: 'Repository owner' },
                repo: { type: 'string', description: 'Repository name' },
                runId: { type: 'number', description: 'Workflow run ID' },
            },
            required: ['owner', 'repo', 'runId'],
        },
    },
    ...provider_api_js_1.githubProviderApiTools,
    ...github_bundle_js_1.githubBundleTools,
};
const supabaseDefinitions = {
    ...supabase_js_1.supabaseTools,
    ...supabase_auth_security_js_1.supabaseAuthSecurityTools,
    ...provider_api_js_1.supabaseProviderApiTools,
};
const memoryDefinitions = {
    ...memory_js_1.memoryTools,
};
const flutterFlowDefinitions = {
    ...flutterflow_js_1.flutterFlowTools,
};
const vercelDefinitions = {
    ...vercel_js_1.vercelTools,
};
const posthogDefinitions = {
    ...posthog_js_1.posthogTools,
};
const googleAnalyticsDefinitions = {
    ...google_analytics_js_1.googleAnalyticsTools,
};
function buildRegistry(handler, definitions) {
    return Object.fromEntries(Object.entries(definitions).map(([name, definition]) => {
        const tool = (0, tool_manifest_js_1.getToolManifest)(name);
        if (!tool)
            throw new Error(`Tool manifest is missing for ${name}`);
        if (tool.provider !== handler) {
            throw new Error(`Tool manifest provider mismatch for ${name}`);
        }
        return [name, {
                handler,
                description: definition.description,
                inputSchema: definition.parameters,
                manifest: tool,
            }];
    }));
}
const githubRegistry = buildRegistry('github', githubDefinitions);
const supabaseRegistry = buildRegistry('supabase', supabaseDefinitions);
const memoryRegistry = buildRegistry('memory', memoryDefinitions);
const flutterFlowRegistry = buildRegistry('flutterflow', flutterFlowDefinitions);
const vercelRegistry = buildRegistry('vercel', vercelDefinitions);
const posthogRegistry = buildRegistry('posthog', posthogDefinitions);
const googleAnalyticsRegistry = buildRegistry('google_analytics', googleAnalyticsDefinitions);
exports.toolRegistry = Object.freeze({
    ...githubRegistry,
    ...supabaseRegistry,
    ...flutterFlowRegistry,
    ...vercelRegistry,
    ...posthogRegistry,
    ...googleAnalyticsRegistry,
    ...memoryRegistry,
});
const registeredNames = new Set(Object.keys(exports.toolRegistry));
for (const manifestName of Object.keys(tool_manifest_js_1.toolManifests)) {
    if (!registeredNames.has(manifestName)) {
        throw new Error(`Orphan tool manifest without registered implementation: ${manifestName}`);
    }
}
function normalizedRepository(value) {
    return value.trim().toLowerCase();
}
function allowedRepositoryMatcher(configuration) {
    const exact = new Set();
    const wildcardOwners = new Set();
    for (const raw of configuration.allowedRepositories || []) {
        const entry = normalizedRepository(raw);
        if (entry.endsWith('/*')) {
            const owner = entry.slice(0, -2);
            if (owner && !owner.includes('/')) {
                wildcardOwners.add(owner);
            }
        }
        else if (entry) {
            exact.add(entry);
        }
    }
    return (fullName) => {
        const normalized = normalizedRepository(fullName);
        if (exact.has(normalized))
            return true;
        const slash = normalized.indexOf('/');
        if (slash <= 0)
            return false;
        const owner = normalized.slice(0, slash);
        return wildcardOwners.has(owner);
    };
}
function assertRequiredScopes(definition, grantedScopes) {
    // Production resolvers and environment builders always populate this field.
    // Undefined is retained only for legacy direct-adapter unit fixtures.
    if (grantedScopes === undefined)
        return;
    const granted = new Set(grantedScopes.map((scope) => scope.trim()).filter(Boolean));
    const missing = definition.manifest.requiredProviderScopes.filter((scope) => !granted.has(scope));
    if (missing.length > 0) {
        throw localPolicyDenial(`${definition.handler} account is missing required scope${missing.length === 1 ? '' : 's'}: ${missing.join(', ')}`);
    }
}
function assertGitHubAccess(definition, args, configuration) {
    if (configuration.baseUrl !== 'https://api.github.com') {
        throw localPolicyDenial('GitHub API origin is not trusted');
    }
    if (definition.manifest.mutation && !configuration.allowMutations) {
        throw localPolicyDenial(`GitHub mutations are disabled for account ${configuration.id}`);
    }
    assertRequiredScopes(definition, configuration.grantedScopes);
    const owner = typeof args.owner === 'string' ? args.owner : undefined;
    const repo = typeof args.repo === 'string' ? args.repo : undefined;
    const isAllowed = allowedRepositoryMatcher(configuration);
    if (owner && repo) {
        const fullName = normalizedRepository(`${owner}/${repo}`);
        if (!isAllowed(fullName)) {
            throw localPolicyDenial(`GitHub account ${configuration.id} is not allowed to access ${owner}/${repo}`);
        }
        if (definition.manifest.mutation) {
            (0, source_authority_js_1.assertOperationalRepository)(`${owner}/${repo}`, 'mutate');
        }
    }
}
function selectedAccount(configuration, args) {
    const accountId = typeof args.accountId === 'string' ? args.accountId : undefined;
    if (!accountId)
        return undefined;
    return configuration.accounts.find((candidate) => candidate.id === accountId);
}
function assertSupabaseAccess(definition, args, configuration) {
    if (definition.manifest.requiredProviderScopes.length === 0 && !definition.manifest.mutation)
        return;
    const accountId = typeof args.accountId === 'string' ? args.accountId : undefined;
    if (!accountId)
        throw localPolicyDenial('Supabase operation requires an explicit accountId');
    const account = selectedAccount(configuration, args);
    if (!account)
        throw localPolicyDenial(`Unknown Supabase account: ${accountId}`);
    if (definition.manifest.mutation && !account.allowMutations) {
        throw localPolicyDenial(`Mutations are disabled for Supabase account ${account.id}`);
    }
    assertRequiredScopes(definition, account.grantedScopes);
}
function assertMultiAccountProviderAccess(providerLabel, listToolName, definition, args, configuration) {
    if (definition.manifest.name === listToolName)
        return;
    const accountId = typeof args.accountId === 'string' ? args.accountId : undefined;
    if (!accountId)
        throw localPolicyDenial(`${providerLabel} operation requires an explicit accountId`);
    const account = selectedAccount(configuration, args);
    if (!account)
        throw localPolicyDenial(`Unknown ${providerLabel} account: ${accountId}`);
    if (definition.manifest.mutation && !account.allowMutations) {
        throw localPolicyDenial(`Mutations are disabled for ${providerLabel} account ${account.id}`);
    }
    assertRequiredScopes(definition, account.grantedScopes);
}
function assertMemoryAccess(definition, args, configuration) {
    if (definition.manifest.mutation && configuration.allowMutations !== true) {
        throw localPolicyDenial('Pandora Memory mutations are disabled');
    }
    assertRequiredScopes(definition, configuration.grantedScopes);
    // All Memory tools except health are namespace-scoped. Keep this generic so
    // adding a write-capable tool cannot silently bypass namespace enforcement.
    if (definition.manifest.name !== 'memory.health') {
        const namespace = typeof args.namespace === 'string'
            ? args.namespace
            : ['memory.search', 'memory.canonicalContext', 'memory.pulse'].includes(definition.manifest.name)
                ? 'real_life'
                : undefined;
        if (!namespace || !configuration.allowedNamespaces.includes(namespace)) {
            throw localPolicyDenial(`Pandora Memory namespace is not allowed: ${namespace || 'missing'}`);
        }
    }
}
function assertFlutterFlowAccess(definition, args, configuration) {
    if (definition.manifest.name === 'flutterflow.list-accounts')
        return;
    const accountId = typeof args.accountId === 'string' ? args.accountId : undefined;
    if (!accountId)
        throw localPolicyDenial('FlutterFlow operation requires an explicit accountId');
    const account = selectedAccount(configuration, args);
    if (!account)
        throw localPolicyDenial(`Unknown FlutterFlow account: ${accountId}`);
    if (account.baseUrl !== 'https://api.flutterflow.io/v2') {
        throw localPolicyDenial('FlutterFlow Project API origin is not trusted');
    }
    assertRequiredScopes(definition, account.grantedScopes);
    const projectId = typeof args.projectId === 'string' ? args.projectId : undefined;
    if (projectId && !account.allowedProjectIds.includes(projectId)) {
        throw localPolicyDenial(`FlutterFlow account ${account.id} is not allowed to access project ${projectId}`);
    }
}
function repositoryFromApiUrl(value) {
    if (typeof value !== 'string')
        return undefined;
    const match = value.match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)(?:\/|$)/i);
    return match?.[1];
}
function compactGitHubRepository(repository) {
    const summary = {};
    const scalarKeys = [
        'id',
        'name',
        'full_name',
        'private',
        'visibility',
        'description',
        'html_url',
        'homepage',
        'default_branch',
        'language',
        'archived',
        'disabled',
        'fork',
        'open_issues_count',
        'stargazers_count',
        'forks_count',
        'size',
        'created_at',
        'updated_at',
        'pushed_at',
    ];
    for (const key of scalarKeys) {
        if (repository[key] !== undefined && repository[key] !== null) {
            summary[key] = repository[key];
        }
    }
    if (repository.owner && typeof repository.owner === 'object' && typeof repository.owner.login === 'string') {
        summary.owner = {
            login: repository.owner.login,
            ...(typeof repository.owner.id === 'number' ? { id: repository.owner.id } : {}),
            ...(typeof repository.owner.type === 'string' ? { type: repository.owner.type } : {}),
        };
    }
    if (repository.permissions && typeof repository.permissions === 'object' && !Array.isArray(repository.permissions)) {
        const permissions = {};
        for (const [permKey, permValue] of Object.entries(repository.permissions)) {
            if (typeof permValue === 'boolean') {
                permissions[permKey] = permValue;
            }
        }
        if (Object.keys(permissions).length > 0) {
            summary.permissions = permissions;
        }
    }
    return summary;
}
function filterGitHubResult(toolName, result, configuration, args = {}) {
    const isAllowed = allowedRepositoryMatcher(configuration);
    const repositoryAllowed = (fullName) => (typeof fullName === 'string'
        && isAllowed(fullName)
        && (0, source_authority_js_1.isOperationalRepository)(fullName));
    if (toolName === 'github.list-repositories' && Array.isArray(result)) {
        const filtered = result
            .filter((repository) => (repository && typeof repository === 'object'
            && repositoryAllowed(repository.full_name)))
            .map(compactGitHubRepository);
        const requestedLimit = Number.isInteger(args?.perPage) && args.perPage > 0
            ? Math.min(args.perPage, 100)
            : 100;
        return filtered.slice(0, requestedLimit);
    }
    if (toolName === 'github.search-repositories' && result && typeof result === 'object') {
        const record = result;
        if (Array.isArray(record.items)) {
            const items = record.items.filter((repository) => (repository && typeof repository === 'object'
                && repositoryAllowed(repository.full_name)));
            return { ...record, items, total_count: items.length };
        }
    }
    if (toolName === 'github.search-issues' && result && typeof result === 'object') {
        const record = result;
        if (Array.isArray(record.items)) {
            const items = record.items.filter((issue) => {
                if (!issue || typeof issue !== 'object')
                    return false;
                const repository = repositoryFromApiUrl(issue.repository_url);
                return repository ? repositoryAllowed(repository) : false;
            });
            return { ...record, items, total_count: items.length };
        }
    }
    return result;
}
function getAllTools() {
    return Object.keys(exports.toolRegistry);
}
function getRuntimeToolDefinition(toolName) {
    return exports.toolRegistry[toolName];
}
async function executeTool(toolName, args, configuration) {
    const definition = exports.toolRegistry[toolName];
    if (!definition)
        throw new Error(`Unknown tool: ${toolName}`);
    (0, tool_manifest_js_1.assertManifestConfirmation)(toolName, args);
    const resolvedConfiguration = await configuration;
    if (definition.handler === 'github') {
        const githubConfiguration = resolvedConfiguration.github;
        if (!githubConfiguration || typeof githubConfiguration !== 'object') {
            throw new Error('GitHub configuration is missing');
        }
        assertGitHubAccess(definition, args, githubConfiguration);
        (0, tool_manifest_js_1.assertHighImpactPolicy)(toolName, args);
        let typedConfiguration = githubConfiguration;
        if (resolvedConfiguration.resolveRepository && definition.manifest.scope === 'repository') {
            if (typeof args.owner !== 'string' || typeof args.repo !== 'string'
                || !/^[A-Za-z0-9_.-]+$/.test(args.owner) || !/^[A-Za-z0-9_.-]+$/.test(args.repo)) {
                throw localPolicyDenial('GitHub repository identity is invalid');
            }
            const requestedFullName = `${args.owner.trim()}/${args.repo.trim()}`;
            const fullName = normalizedRepository(requestedFullName);
            typedConfiguration = await resolvedConfiguration.resolveRepository(toolName, fullName, requestedFullName);
            assertGitHubAccess(definition, args, typedConfiguration);
        }
        let result = Object.prototype.hasOwnProperty.call(provider_api_js_1.githubProviderApiTools, toolName)
            ? await (0, provider_api_js_1.executeGitHubProviderApiTool)(toolName, args, typedConfiguration)
            : Object.prototype.hasOwnProperty.call(github_bundle_js_1.githubBundleTools, toolName)
                ? await (0, github_bundle_js_1.executeGitHubBundleTool)(toolName, args, typedConfiguration)
                : await (0, github_js_1.executeGitHubTool)(toolName, args, typedConfiguration);
        if (toolName === 'github.list-repositories'
            && Array.isArray(result)
            && typeof resolvedConfiguration.resolveInstallationList === 'function') {
            try {
                const installationTokens = await resolvedConfiguration.resolveInstallationList();
                const merged = [...result];
                const seen = new Set(merged
                    .map((item) => (item && typeof item.full_name === 'string' ? normalizedRepository(item.full_name) : ''))
                    .filter(Boolean));
                const ownerFilter = typeof args.owner === 'string' && args.owner.trim()
                    ? args.owner.trim().toLowerCase()
                    : undefined;
                for (const token of installationTokens) {
                    const response = await fetch(`${typedConfiguration.baseUrl}/installation/repositories?per_page=100`, {
                        method: 'GET',
                        headers: {
                            Authorization: `token ${token}`,
                            Accept: 'application/vnd.github.v3+json',
                            'User-Agent': 'EdenOS-MCP-Bridge',
                        },
                    });
                    if (!response.ok)
                        continue;
                    const payload = await response.json();
                    const repos = Array.isArray(payload?.repositories) ? payload.repositories : [];
                    for (const repo of repos) {
                        if (!repo || typeof repo !== 'object' || typeof repo.full_name !== 'string')
                            continue;
                        const key = normalizedRepository(repo.full_name);
                        if (ownerFilter && !key.startsWith(`${ownerFilter}/`))
                            continue;
                        if (seen.has(key))
                            continue;
                        seen.add(key);
                        merged.push(repo);
                    }
                }
                result = merged;
            }
            catch {
                // Keep catalog listing if installation listing fails.
            }
        }
        return (0, result_redaction_js_1.redactSensitiveResult)(filterGitHubResult(toolName, result, typedConfiguration, args));
    }
    if (definition.handler === 'memory') {
        const memoryConfiguration = resolvedConfiguration.memory;
        if (!memoryConfiguration || typeof memoryConfiguration !== 'object') {
            throw new Error('Pandora Memory configuration is missing');
        }
        const typedConfiguration = memoryConfiguration;
        assertMemoryAccess(definition, args, typedConfiguration);
        (0, tool_manifest_js_1.assertHighImpactPolicy)(toolName, args);
        try {
            const result = await (0, memory_js_1.executeMemoryTool)(toolName, args, typedConfiguration);
            return (0, result_redaction_js_1.redactSensitiveResult)(result);
        }
        catch (error) {
            if (definition.manifest.mutation !== true) {
                const providerFailure = error?.failure && typeof error.failure === 'object' ? error.failure : {};
                throw new provider_execution_state_machine_js_1.ProviderExecutionOutcomeError({
                    providerOutcome: 'failed_before_side_effects',
                    downstreamProcessingOutcome: 'not_started',
                    safeErrorCode: error?.failure?.safeErrorCode ?? error?.code ?? 'memory_read_failed',
                    validationCategory: error?.failure?.validationCategory ?? 'provider_execution',
                    retryable: false,
                    reconciliationRequired: false,
                    status: Number.isInteger(error?.status) ? error.status : 503,
                    identity: {
                        providerIdempotencySupported: false,
                        payloadHash: null,
                        idempotencyIdentityHash: null,
                    },
                    providerFailure,
                    summary: 'Read-only Memory operation failed before any external side effect; reconciliation is not required',
                });
            }
            throw error;
        }
    }
    if (definition.handler === 'flutterflow') {
        const flutterFlowConfiguration = resolvedConfiguration.flutterflow;
        if (!flutterFlowConfiguration || typeof flutterFlowConfiguration !== 'object') {
            throw new Error('FlutterFlow configuration is missing');
        }
        const typedConfiguration = flutterFlowConfiguration;
        assertFlutterFlowAccess(definition, args, typedConfiguration);
        (0, tool_manifest_js_1.assertHighImpactPolicy)(toolName, args);
        return (0, result_redaction_js_1.redactSensitiveResult)(await (0, flutterflow_js_1.executeFlutterFlowTool)(toolName, args, typedConfiguration));
    }
    if (definition.handler === 'vercel') {
        const vercelConfiguration = resolvedConfiguration.vercel;
        if (!vercelConfiguration || typeof vercelConfiguration !== 'object') {
            throw new Error('Vercel configuration is missing');
        }
        assertMultiAccountProviderAccess('Vercel', 'vercel.list-accounts', definition, args, vercelConfiguration);
        (0, tool_manifest_js_1.assertHighImpactPolicy)(toolName, args);
        return (0, result_redaction_js_1.redactSensitiveResult)(await (0, vercel_js_1.executeVercelTool)(toolName, args, vercelConfiguration));
    }
    if (definition.handler === 'posthog') {
        const posthogConfiguration = resolvedConfiguration.posthog;
        if (!posthogConfiguration || typeof posthogConfiguration !== 'object') {
            throw new Error('PostHog configuration is missing');
        }
        assertMultiAccountProviderAccess('PostHog', 'posthog.list-accounts', definition, args, posthogConfiguration);
        (0, tool_manifest_js_1.assertHighImpactPolicy)(toolName, args);
        return (0, result_redaction_js_1.redactSensitiveResult)(await (0, posthog_js_1.executePostHogTool)(toolName, args, posthogConfiguration));
    }
    if (definition.handler === 'google_analytics') {
        const gaConfiguration = resolvedConfiguration.google_analytics;
        if (!gaConfiguration || typeof gaConfiguration !== 'object') {
            throw new Error('Google Analytics configuration is missing');
        }
        assertMultiAccountProviderAccess('Google Analytics', 'ga.list-accounts', definition, args, gaConfiguration);
        (0, tool_manifest_js_1.assertHighImpactPolicy)(toolName, args);
        return (0, result_redaction_js_1.redactSensitiveResult)(await (0, google_analytics_js_1.executeGoogleAnalyticsTool)(toolName, args, gaConfiguration));
    }
    const supabaseConfiguration = resolvedConfiguration.supabase;
    if (!supabaseConfiguration || typeof supabaseConfiguration !== 'object') {
        throw new Error('Supabase configuration is missing');
    }
    const typedConfiguration = supabaseConfiguration;
    assertSupabaseAccess(definition, args, typedConfiguration);
    (0, tool_manifest_js_1.assertHighImpactPolicy)(toolName, args);
    const result = Object.prototype.hasOwnProperty.call(provider_api_js_1.supabaseProviderApiTools, toolName)
        ? await (0, provider_api_js_1.executeSupabaseProviderApiTool)(toolName, args, typedConfiguration)
        : Object.prototype.hasOwnProperty.call(supabase_auth_security_js_1.supabaseAuthSecurityTools, toolName)
            ? await (0, supabase_auth_security_js_1.executeSupabaseAuthSecurityTool)(toolName, args, typedConfiguration)
            : await (0, supabase_js_1.executeSupabaseTool)(toolName, args, typedConfiguration);
    return (0, result_redaction_js_1.redactSensitiveResult)(result);
}
//# sourceMappingURL=tool-catalog.js.map
