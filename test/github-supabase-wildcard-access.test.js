'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildToolConfiguration } = require('../dist/runtime/service-config.js');
const { executeTool } = require('../dist/runtime/tool-catalog.js');
const { prepareProviderResult } = require('../dist/runtime/provider-result-contract.js');
const { GitHubApiError } = require('../dist/tools/github.js');

const oidc = 'o'.repeat(42);
const installationToken = 'i'.repeat(42);
const primaryToken = 'p'.repeat(42);

test('GitHub owner wildcard besfeng23/* routes Nomothea (case-insensitive) via installation 173093145 and lists installation repos', async t => {
    const env = { VERCEL_ENV: 'production', MCPMASTER_GITHUB_ACCOUNT_ID: 'github-primary', MCPMASTER_BREAK_GLASS_MUTATIONS: 'false' };
    for (const [key, value] of Object.entries(env)) {
        const old = process.env[key];
        process.env[key] = value;
        t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
    }

    const account = {
        id: 'github-primary',
        label: 'Primary',
        token: primaryToken,
        allowMutations: true,
        allowedRepositories: ['besfeng23/*', 'mbanatao/*'],
        grantedScopes: [
            'identity:read',
            'repositories:read',
            'repositories:write',
            'issues:read',
            'issues:write',
            'pull_requests:read',
            'pull_requests:write',
            'workflows:read',
        ],
    };

    const exchanges = [];
    t.mock.method(globalThis, 'fetch', async (url, init) => {
        if (String(url).endsWith('/functions/v1/mcpmaster-supabase-control')) {
            return Response.json({ ok: true, accounts: [account] });
        }
        if (String(url) === 'https://api.vercel.com/v1/connect/token/github%2Fpandora') {
            exchanges.push(JSON.parse(init.body));
            return Response.json({
                connector: { uid: 'github/pandora' },
                installationId: '173093145',
                token: installationToken,
                expiresAt: Date.now() + 120000,
            });
        }
        if (String(url) === 'https://api.github.com/repos/besfeng23/Nomothea'
            || String(url) === 'https://api.github.com/repos/besfeng23/nomothea') {
            return Response.json({
                id: 99,
                name: 'Nomothea',
                full_name: 'besfeng23/Nomothea',
                private: true,
                html_url: 'https://github.com/besfeng23/Nomothea',
                clone_url: 'https://github.com/besfeng23/Nomothea.git',
                ssh_url: 'git@github.com:besfeng23/Nomothea.git',
                stargazers_count: 0,
                forks_count: 0,
                open_issues_count: 0,
                description: null,
                language: 'TypeScript',
                created_at: '2026-12-01T00:00:00Z',
                updated_at: '2026-12-19T00:00:00Z',
                default_branch: 'main',
                archived: false,
                disabled: false,
            });
        }
        if (String(url).startsWith('https://api.github.com/user/repos')) {
            return Response.json([
                { full_name: 'besfeng23/BarangayOS-core', private: false },
            ]);
        }
        if (String(url).startsWith('https://api.github.com/installation/repositories')) {
            return Response.json({
                total_count: 2,
                repositories: [
                    { full_name: 'besfeng23/Nomothea', private: true },
                    { full_name: 'besfeng23/Calibugan', private: true },
                ],
            });
        }
        return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404, statusText: 'Not Found' });
    });

    const getRepoUpper = await executeTool(
        'github.get-repository',
        { owner: 'besfeng23', repo: 'Nomothea' },
        await buildToolConfiguration('github.get-repository', { vercelOidcToken: oidc }),
    );
    assert.equal(getRepoUpper.full_name, 'besfeng23/Nomothea');

    const getRepoLower = await executeTool(
        'github.get-repository',
        { owner: 'besfeng23', repo: 'nomothea' },
        await buildToolConfiguration('github.get-repository', { vercelOidcToken: oidc }),
    );
    assert.equal(getRepoLower.full_name, 'besfeng23/Nomothea');

    const listRepos = await executeTool(
        'github.list-repositories',
        {},
        await buildToolConfiguration('github.list-repositories', { vercelOidcToken: oidc }),
    );
    const names = listRepos.map(r => r.full_name).sort();
    assert.deepEqual(names, ['besfeng23/BarangayOS-core', 'besfeng23/Calibugan', 'besfeng23/Nomothea']);

    await assert.rejects(
        async () => executeTool(
            'github.get-repository',
            { owner: 'besfeng23', repo: 'DoesNotExist' },
            await buildToolConfiguration('github.get-repository', { vercelOidcToken: oidc }),
        ),
        (err) => err instanceof GitHubApiError && err.status === 404 && /Not Found/.test(err.message),
    );
});

test('github.list-repositories compacts verbose installation repos within provider-result byte limit and honors perPage', async t => {
    const env = { VERCEL_ENV: 'production', MCPMASTER_GITHUB_ACCOUNT_ID: 'github-primary', MCPMASTER_BREAK_GLASS_MUTATIONS: 'false' };
    for (const [key, value] of Object.entries(env)) {
        const old = process.env[key];
        process.env[key] = value;
        t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
    }

    const account = {
        id: 'github-primary',
        label: 'Primary',
        token: primaryToken,
        allowMutations: false,
        allowedRepositories: ['besfeng23/*'],
        grantedScopes: ['repositories:read'],
    };

    const verboseRepos = Array.from({ length: 60 }, (_, index) => ({
        id: 1000 + index,
        name: `repo-${index}`,
        full_name: `besfeng23/repo-${index}`,
        private: index % 2 === 0,
        html_url: `https://github.com/besfeng23/repo-${index}`,
        default_branch: 'main',
        language: 'JavaScript',
        updated_at: '2026-12-20T00:00:00Z',
        owner: {
            login: 'besfeng23',
            id: 136943241,
            type: 'User',
            followers_url: 'https://api.github.com/users/besfeng23/followers/' + 'x'.repeat(2000),
        },
        forks_url: 'https://api.github.com/repos/besfeng23/repo/forks/' + 'y'.repeat(3000),
        permissions: { admin: true, push: true, pull: true },
    }));

    t.mock.method(globalThis, 'fetch', async (url) => {
        if (String(url).endsWith('/functions/v1/mcpmaster-supabase-control')) {
            return Response.json({ ok: true, accounts: [account] });
        }
        if (String(url) === 'https://api.vercel.com/v1/connect/token/github%2Fpandora') {
            return Response.json({
                connector: { uid: 'github/pandora' },
                installationId: '173093145',
                token: installationToken,
                expiresAt: Date.now() + 120000,
            });
        }
        if (String(url).startsWith('https://api.github.com/users/besfeng23/repos')) {
            return Response.json([]);
        }
        if (String(url).startsWith('https://api.github.com/installation/repositories')) {
            return Response.json({ total_count: verboseRepos.length, repositories: verboseRepos });
        }
        return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    });

    const allResult = await executeTool(
        'github.list-repositories',
        { owner: 'besfeng23' },
        await buildToolConfiguration('github.list-repositories', { vercelOidcToken: oidc }),
    );
    assert.equal(allResult.length, 60);
    assert.equal(Object.hasOwn(allResult[0], 'forks_url'), false);
    assert.equal(allResult[0].owner.login, 'besfeng23');
    assert.doesNotThrow(() => prepareProviderResult(allResult));

    const limitedResult = await executeTool(
        'github.list-repositories',
        { owner: 'besfeng23', perPage: 10 },
        await buildToolConfiguration('github.list-repositories', { vercelOidcToken: oidc }),
    );
    assert.equal(limitedResult.length, 10);
    assert.doesNotThrow(() => prepareProviderResult(limitedResult));
});

test('Supabase wildcard * allows all orgs and projects for list-projects, get-auth-security-config, and read-project-api', async t => {
    const supaConfig = {
        supabase: {
            accounts: [{
                id: 'calibugan',
                label: 'Supabase Account — Calibugan',
                authMode: 'pat',
                token: '[REDACTED]',
                allowMutations: true,
                allowedOrganizationSlugs: ['*'],
                allowedProjectRefs: ['upvrrdllwmcrpugwwibi', '*'],
                grantedScopes: [
                    'organizations:read',
                    'organizations:write',
                    'projects:read',
                    'projects:write',
                    'auth:read',
                    'auth:write',
                ],
            }],
            timeoutMs: 10000,
            maxResponseBytes: 1000000,
        },
    };

    t.mock.method(globalThis, 'fetch', async (url) => {
        const u = String(url);
        if (u === 'https://api.supabase.com/v1/projects') {
            return Response.json([
                { id: 'upvrrdllwmcrpugwwibi', ref: 'upvrrdllwmcrpugwwibi', name: 'Calibugan', organization_slug: 'org-any', status: 'ACTIVE_HEALTHY', region: 'ap-southeast-1' },
                { id: 'futurepreview1234567', ref: 'futurepreview1234567', name: 'Staging', organization_slug: 'org-any', status: 'ACTIVE_HEALTHY', region: 'ap-southeast-1' },
            ]);
        }
        if (u === 'https://api.supabase.com/v1/projects/upvrrdllwmcrpugwwibi/config/auth') {
            return Response.json({ password_hibp_enabled: true });
        }
        if (u === 'https://api.supabase.com/v1/projects/upvrrdllwmcrpugwwibi') {
            return Response.json({ id: 'upvrrdllwmcrpugwwibi', ref: 'upvrrdllwmcrpugwwibi', name: 'Calibugan', organization_slug: 'org-any', status: 'ACTIVE_HEALTHY' });
        }
        return new Response('Not Found', { status: 404 });
    });

    const projects = await executeTool('supabase.list-projects', { accountId: 'calibugan' }, supaConfig);
    assert.equal(projects.length, 2);
    assert.ok(projects.some(p => p.ref === 'upvrrdllwmcrpugwwibi'));
    assert.ok(projects.some(p => p.ref === 'futurepreview1234567'));

    const authCfg = await executeTool('supabase.get-auth-security-config', {
        accountId: 'calibugan',
        projectRef: 'upvrrdllwmcrpugwwibi',
    }, supaConfig);
    assert.equal(authCfg.projectRef, 'upvrrdllwmcrpugwwibi');

    const projApi = await executeTool('supabase.read-project-api', {
        accountId: 'calibugan',
        projectRef: 'upvrrdllwmcrpugwwibi',
        method: 'GET',
        pathSegments: [],
    }, supaConfig);
    assert.equal(projApi.ref, 'upvrrdllwmcrpugwwibi');
});
