'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildToolConfiguration } = require('../dist/runtime/service-config.js');
const { executeTool } = require('../dist/runtime/tool-catalog.js');

const target = { owner: 'besfeng23', repo: 'Calibugan' };
const oidc = 'o'.repeat(42);
const installation = 'i'.repeat(42);
const primary = 'p'.repeat(42);

function fixture(t, overrides = {}, environment = 'production') {
    const account = {
        id: 'github-primary', label: 'Primary', token: primary, allowMutations: true,
        allowedRepositories: ['besfeng23/Calibugan', 'besfeng23/other', 'pandora-rvw-314296438-20260820/other'],
        grantedScopes: ['repositories:read', 'repositories:write', 'workflows:read', 'identity:read'],
        ...overrides,
    };
    const env = { VERCEL_ENV: environment, MCPMASTER_GITHUB_ACCOUNT_ID: account.id,
        MCPMASTER_BREAK_GLASS_MUTATIONS: 'false' };
    for (const [key, value] of Object.entries(env)) {
        const old = process.env[key];
        process.env[key] = value;
        t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
    }
    const exchanges = [];
    const requests = [];
    const state = { exchanges, requests, denied: false };
    t.mock.method(globalThis, 'fetch', async (url, init) => {
        const auth = new Headers(init.headers).get('authorization');
        if (url.endsWith('/functions/v1/mcpmaster-supabase-control')) {
            assert.equal(auth, 'Bearer ' + oidc);
            assert.equal(JSON.parse(init.body).action, 'github_catalog');
            return Response.json({ ok: true, accounts: [account] });
        }
        if (url === 'https://api.vercel.com/v1/connect/token/github%2Fpandora') {
            assert.equal(auth, 'Bearer ' + oidc);
            exchanges.push(JSON.parse(init.body));
            if (state.denied) return new Response(null, { status: 403 });
            return Response.json({ connector: { uid: 'github/pandora' }, installationId: '173093145',
                token: installation, expiresAt: Date.now() + 120000 });
        }
        assert.equal(new URL(url).origin, 'https://api.github.com');
        requests.push({ url, auth });
        if (url === 'https://api.github.com/repos/besfeng23/Calibugan') {
            const html = 'https://github.com/besfeng23/Calibugan';
            return Response.json({
                id: 1, name: 'Calibugan', full_name: 'besfeng23/Calibugan', private: true,
                html_url: html, clone_url: html + '.git', ssh_url: 'git@github.com:besfeng23/Calibugan.git',
                stargazers_count: 0, forks_count: 0, open_issues_count: 0, description: null, language: null,
                created_at: '2026-12-01', updated_at: '2026-12-01', default_branch: 'main',
                archived: false, disabled: false,
            });
        }
        return Response.json({ workflow_runs: [] });
    });
    state.run = async (name, args = target) => executeTool(name, args,
        await buildToolConfiguration(name, { vercelOidcToken: oidc }));
    return state;
}

test('github.get-repository reads private Calibugan through the installation with read scope alone', async t => {
    const f = fixture(t, { grantedScopes: ['repositories:read'], allowMutations: false });
    const result = await f.run('github.get-repository');
    assert.equal(result.full_name, 'besfeng23/Calibugan');
    assert.equal(result.private, true);
    assert.equal(f.exchanges.length, 1);
    assert.equal(f.exchanges[0].installationId, '173093145');
    assert.deepEqual(f.exchanges[0].authorizationDetails, [{
        type: 'github_app_installation', repositories: ['besfeng23/Calibugan'], permissions: ['contents:read'],
    }]);
    assert.deepEqual(f.requests, [{ url: 'https://api.github.com/repos/besfeng23/Calibugan', auth: 'token ' + installation }]);
});

test('both GitHub adapters request only the Calibugan installation and the manifest permission', async t => {
    const f = fixture(t);
    await f.run('github.list-workflow-runs', { ...target, repo: 'calibugan' });
    await f.run('github.read-repository-api', { ...target, method: 'GET', pathSegments: ['commits'] });
    assert.deepEqual(f.exchanges.map(x => x.installationId), ['173093145', '173093145']);
    assert.deepEqual(f.exchanges.map(x => x.authorizationDetails), ['actions:read', 'contents:read'].map(
        permission => [{ type: 'github_app_installation', repositories: ['besfeng23/Calibugan'], permissions: [permission] }]));
    assert.deepEqual(f.requests.map(x => x.auth), ['token ' + installation, 'Bearer ' + installation]);
});

test('mutations retain confirmation, high impact and scope checks before token exchange', async t => {
    const f = fixture(t);
    const write = { ...target, method: 'PUT', pathSegments: ['contents', 'file'] };
    await assert.rejects(f.run('github.write-repository-api', write), /Confirmation/);
    await assert.rejects(f.run('github.delete-repository-api', {
        ...target, pathSegments: [], confirmation: 'DELETE besfeng23/Calibugan',
    }), /repository deletion is disabled/);
    await assert.rejects(f.run('github.create-issue'), /missing required scope/);
    assert.equal(f.exchanges.length, 0);
    assert.equal(f.requests.length, 0);
    await f.run('github.write-repository-api', { ...write, confirmation: 'PUT besfeng23/Calibugan/contents/file' });
    assert.deepEqual(f.exchanges[0].authorizationDetails[0].permissions, ['contents:write']);
    assert.equal(f.requests[0].auth, 'Bearer ' + installation);
});

test('a removed grant or disabled mutation prevents the exchange', async t => {
    const f = fixture(t, { allowedRepositories: [], allowMutations: false });
    await assert.rejects(f.run('github.list-workflow-runs'), /not allowed/);
    await assert.rejects(f.run('github.create-issue'), /mutations are disabled/);
    assert.equal(f.exchanges.length + f.requests.length, 0);
});

test('a denied exchange never retries with the primary credential', async t => {
    const f = fixture(t);
    f.denied = true;
    await assert.rejects(f.run('github.list-workflow-runs'), /status 403/);
    assert.equal(f.exchanges.length, 1);
    assert.equal(f.requests.length, 0);
});

test('a configuration cannot be reused to exchange a different tool scope', async t => {
    const f = fixture(t);
    const config = await buildToolConfiguration('github.write-repository-api', { vercelOidcToken: oidc });
    await assert.rejects(executeTool('github.get-repository', target, config), /different tool/);
    assert.equal(f.exchanges.length + f.requests.length, 0);
});

test('only the original catalog can authorize a route, even after in-memory changes', async t => {
    const f = fixture(t, { allowedRepositories: ['besfeng23/other'] });
    const name = 'github.get-repository';
    const config = await buildToolConfiguration(name, { vercelOidcToken: oidc });
    config.github.allowedRepositories.push('besfeng23/Calibugan', 'besfeng23/unbound');
    for (const repo of ['Calibugan', 'unbound']) {
        await assert.rejects(executeTool(name, { ...target, repo }, config), /No authorized/);
    }
    assert.equal(f.exchanges.length + f.requests.length, 0);
});

test('a catalog route remains limited to the selected repository', async t => {
    const f = fixture(t);
    const name = 'github.get-repository';
    const config = await buildToolConfiguration(name, { vercelOidcToken: oidc });
    const selected = await config.resolveRepository(name, 'pandora-rvw-314296438-20260820/other');
    assert.deepEqual(selected.allowedRepositories, ['pandora-rvw-314296438-20260820/other']);
    assert.equal(f.exchanges.length + f.requests.length, 0);
});

test('malformed and missing repository identities fail before provider calls', async t => {
    const f = fixture(t);
    for (const args of [{ ...target, repo: 'Calibugan ' }, { owner: 'besfeng23' }]) {
        await assert.rejects(f.run('github.get-repository', args), /identity is invalid/);
    }
    assert.equal(f.exchanges.length + f.requests.length, 0);
});

test('account-level identity always uses the catalog even with extra repository fields', async t => {
    const f = fixture(t);
    await f.run('github.get-me');
    assert.equal(f.exchanges.length, 0);
    assert.equal(f.requests[0].url, 'https://api.github.com/user');
    assert.equal(f.requests[0].auth, 'token ' + primary);
});

test('production cannot use the legacy environment credential for Calibugan without OIDC', async t => {
    const f = fixture(t);
    const env = { VERCEL_OIDC_TOKEN: '', GITHUB_TOKEN: primary,
        GITHUB_ALLOWED_REPOSITORIES: 'besfeng23/Calibugan', GITHUB_GRANTED_SCOPES: 'workflows:read' };
    for (const [key, value] of Object.entries(env)) {
        const old = process.env[key];
        process.env[key] = value;
        t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
    }
    const name = 'github.list-workflow-runs';
    await assert.rejects(executeTool(name, target, await buildToolConfiguration(name)), /OIDC runtime token/);
    assert.equal(f.exchanges.length + f.requests.length, 0);
});

for (const [name, account, environment, args] of [
    ['another owner repository', {}, 'production', { owner: 'pandora-rvw-314296438-20260820', repo: 'other' }],
    ['another account', { id: 'github-secondary' }, 'production', target],
    ['a preview', {}, 'preview', target],
]) {
    test(name + ' retains the catalog credential', async t => {
        const f = fixture(t, account, environment);
        await f.run('github.list-workflow-runs', args);
        assert.equal(f.exchanges.length, 0);
        assert.equal(f.requests[0].auth, 'token ' + primary);
    });
}
