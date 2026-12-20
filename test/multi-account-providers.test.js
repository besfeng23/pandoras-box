"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const { executeTool, getAllTools } = require("../dist/runtime/tool-catalog.js");
const { getToolManifest } = require("../dist/runtime/tool-manifest.js");
const { prepareProviderResult } = require("../dist/runtime/provider-result-contract.js");
const { buildToolConfiguration } = require("../dist/runtime/service-config.js");

function jsonResponse(value, status = 200) {
    return new Response(JSON.stringify(value), {
        status,
        headers: { "content-type": "application/json" },
    });
}

test("Vercel, PostHog, and Google Analytics multi-account R/W tools are registered with expected risk tiers", () => {
    const all = new Set(getAllTools());
    for (const [name, risk, mutation] of [
        ["vercel.list-accounts", "read", false],
        ["vercel.read-api", "read", false],
        ["vercel.write-api", "write", true],
        ["vercel.delete-api", "destructive", true],
        ["posthog.list-accounts", "read", false],
        ["posthog.query", "read", false],
        ["posthog.read-api", "read", false],
        ["posthog.write-api", "write", true],
        ["posthog.delete-api", "destructive", true],
        ["ga.list-accounts", "read", false],
        ["ga.run-report", "read", false],
        ["ga.read-admin-api", "read", false],
        ["ga.write-admin-api", "write", true],
        ["ga.delete-admin-api", "destructive", true],
    ]) {
        assert.ok(all.has(name), `missing tool ${name}`);
        const manifest = getToolManifest(name);
        assert.equal(manifest.risk, risk);
        assert.equal(manifest.mutation, mutation);
    }
});

test("Vercel multi-account read, write, and delete enforce confirmations and route by accountId", async (t) => {
    const calls = [];
    t.mock.method(globalThis, "fetch", async (url, init) => {
        calls.push({ url: String(url), method: init.method, auth: init.headers.Authorization, body: init.body });
        if (init.method === "DELETE") return new Response(null, { status: 204 });
        return jsonResponse({ ok: true, projects: [{ id: "prj_1", name: "euroblend" }] });
    });

    const config = {
        vercel: {
            accounts: [
                {
                    id: "mbanatao",
                    label: "Vercel — mbanatao",
                    token: "vercel_token_primary_123456",
                    defaultTeamId: "team_abc",
                    allowedTeamIds: ["*"],
                    allowMutations: true,
                    grantedScopes: ["vercel:read", "vercel:write"],
                },
                {
                    id: "client-two",
                    label: "Vercel — Second",
                    token: "vercel_token_second_789012",
                    allowedTeamIds: ["*"],
                    allowMutations: false,
                    grantedScopes: ["vercel:read"],
                },
            ],
            timeoutMs: 5000,
            maxResponseBytes: 100000,
        },
    };

    const accounts = await executeTool("vercel.list-accounts", {}, config);
    assert.equal(accounts.length, 2);
    assert.equal(Object.hasOwn(accounts[0], "token"), false);
    assert.doesNotThrow(() => prepareProviderResult(accounts));

    const read = await executeTool("vercel.read-api", {
        accountId: "mbanatao",
        pathSegments: ["v9", "projects"],
    }, config);
    assert.equal(read.ok, true);
    assert.equal(calls[0].url, "https://api.vercel.com/v9/projects?teamId=team_abc");
    assert.equal(calls[0].auth, "Bearer vercel_token_primary_123456");

    await assert.rejects(
        () => executeTool("vercel.write-api", {
            accountId: "mbanatao",
            method: "POST",
            pathSegments: ["v10", "projects", "prj_1", "env"],
            confirmation: "WRONG",
        }, config),
        /Confirmation must exactly equal/,
    );

    await executeTool("vercel.write-api", {
        accountId: "mbanatao",
        method: "POST",
        pathSegments: ["v10", "projects", "prj_1", "env"],
        body: { key: "TEST", value: "1" },
        confirmation: "POST VERCEL mbanatao/v10/projects/prj_1/env",
    }, config);
    assert.equal(calls[1].method, "POST");

    const del = await executeTool("vercel.delete-api", {
        accountId: "mbanatao",
        pathSegments: ["v9", "projects", "prj_1", "env", "env_1"],
        confirmation: "DELETE VERCEL mbanatao/v9/projects/prj_1/env/env_1",
    }, config);
    assert.equal(del.status, 204);
    assert.doesNotThrow(() => prepareProviderResult(del));

    await assert.rejects(
        () => executeTool("vercel.write-api", {
            accountId: "client-two",
            method: "POST",
            pathSegments: ["v9", "projects"],
            confirmation: "POST VERCEL client-two/v9/projects",
        }, config),
        /Mutations are disabled/,
    );
});

test("PostHog multi-account query, read-api, and write-api work across projects", async (t) => {
    const calls = [];
    t.mock.method(globalThis, "fetch", async (url, init) => {
        calls.push({ url: String(url), method: init.method, auth: init.headers.Authorization });
        return jsonResponse({ results: [[42]] });
    });

    const config = {
        posthog: {
            accounts: [
                {
                    id: "primary",
                    label: "PostHog — Primary",
                    host: "https://us.posthog.com",
                    token: "phx_fixture_key_1234567890",
                    defaultProjectId: "526760",
                    allowedProjectIds: ["*"],
                    allowMutations: true,
                    grantedScopes: ["posthog:read", "posthog:write"],
                },
            ],
            timeoutMs: 5000,
            maxResponseBytes: 100000,
        },
    };

    const accounts = await executeTool("posthog.list-accounts", {}, config);
    assert.equal(accounts[0].id, "primary");
    assert.doesNotThrow(() => prepareProviderResult(accounts));

    const queryResult = await executeTool("posthog.query", {
        accountId: "primary",
        query: { kind: "HogQLQuery", query: "SELECT count() FROM events" },
    }, config);
    assert.deepEqual(queryResult.results, [[42]]);
    assert.equal(calls[0].url, "https://us.posthog.com/api/projects/526760/query/");

    await executeTool("posthog.write-api", {
        accountId: "primary",
        projectId: "526760",
        method: "POST",
        pathSegments: ["dashboards"],
        body: { name: "Euroblend Owner Dashboard" },
        confirmation: "POST POSTHOG primary/dashboards",
    }, config);
    assert.equal(calls[1].url, "https://us.posthog.com/api/projects/526760/dashboards/");
});

test("Google Analytics multi-account run-report and Admin API read/write work with oauth_refresh", async (t) => {
    const calls = [];
    t.mock.method(globalThis, "fetch", async (url, init) => {
        calls.push({ url: String(url), method: init.method });
        if (String(url) === "https://oauth2.googleapis.com/token") {
            return jsonResponse({ access_token: "ya29.fixture_access_token_12345" });
        }
        return jsonResponse({ rows: [{ metricValues: [{ value: "128" }] }] });
    });

    const config = {
        google_analytics: {
            accounts: [
                {
                    id: "primary",
                    label: "GA4 — Primary",
                    authMode: "oauth_refresh",
                    credential: JSON.stringify({
                        client_id: "cid",
                        client_secret: "csec",
                        refresh_token: "rtok",
                    }),
                    defaultPropertyId: "456789012",
                    allowedPropertyIds: ["*"],
                    allowMutations: true,
                    grantedScopes: ["ga:read", "ga:write"],
                },
            ],
            timeoutMs: 5000,
            maxResponseBytes: 100000,
        },
    };

    const accounts = await executeTool("ga.list-accounts", {}, config);
    assert.equal(accounts[0].id, "primary");
    assert.equal(Object.hasOwn(accounts[0], "credential"), false);
    assert.doesNotThrow(() => prepareProviderResult(accounts));

    const report = await executeTool("ga.run-report", {
        accountId: "primary",
        body: { dateRanges: [{ startDate: "7daysAgo", endDate: "today" }], metrics: [{ name: "activeUsers" }] },
    }, config);
    assert.equal(report.rows[0].metricValues[0].value, "128");
    assert.equal(calls[1].url, "https://analyticsdata.googleapis.com/v1beta/properties/456789012:runReport");

    await executeTool("ga.write-admin-api", {
        accountId: "primary",
        method: "POST",
        pathSegments: ["properties", "456789012", "keyEvents"],
        body: { eventName: "whatsapp_click", countingMethod: "ONCE_PER_EVENT" },
        confirmation: "POST GA primary/properties/456789012/keyEvents",
    }, config);
    assert.equal(calls[3].url, "https://analyticsadmin.googleapis.com/v1beta/properties/456789012/keyEvents");
});

test("list-accounts tools return empty array cleanly when env vars are not yet configured", async (t) => {
    const keys = ["VERCEL_ACCOUNTS_JSON", "POSTHOG_ACCOUNTS_JSON", "GA_ACCOUNTS_JSON"];
    const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    t.after(() => {
        for (const key of keys) {
            if (previous[key] === undefined) delete process.env[key];
            else process.env[key] = previous[key];
        }
    });
    for (const key of keys) delete process.env[key];

    assert.deepEqual(await executeTool("vercel.list-accounts", {}, await buildToolConfiguration("vercel.list-accounts")), []);
    assert.deepEqual(await executeTool("posthog.list-accounts", {}, await buildToolConfiguration("posthog.list-accounts")), []);
    assert.deepEqual(await executeTool("ga.list-accounts", {}, await buildToolConfiguration("ga.list-accounts")), []);
});
