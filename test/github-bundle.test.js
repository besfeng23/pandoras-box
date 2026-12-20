"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { getToolManifest } = require("../dist/runtime/tool-manifest.js");
const { classifyToolRisk, requiresApproval } = require("../dist/runtime/tool-policy.js");
const { toolRegistry, executeTool } = require("../dist/runtime/tool-catalog.js");
const { prepareProviderResult } = require("../dist/runtime/provider-result-contract.js");

test("github.read-repo-bundle is registered as read-only without approval gate", () => {
    const manifest = getToolManifest("github.read-repo-bundle");
    assert.ok(manifest);
    assert.equal(manifest.provider, "github");
    assert.equal(manifest.risk, "read");
    assert.equal(manifest.mutation, false);
    assert.equal(manifest.scope, "repository");
    assert.equal(classifyToolRisk("github.read-repo-bundle"), "read");
    assert.equal(requiresApproval("github.read-repo-bundle"), false);
    assert.ok(toolRegistry["github.read-repo-bundle"]);
});

test("github.read-repo-bundle fetches tree and decodes UTF-8 files while skipping binary and oversized files", async () => {
    const calls = [];
    const fetchFn = async (url) => {
        calls.push(url);
        if (url.includes("/git/trees/")) {
            return {
                ok: true,
                status: 200,
                text: async () => JSON.stringify({
                    sha: "tree-sha",
                    truncated: false,
                    tree: [
                        { path: "src/app.js", type: "blob", size: 20, sha: "a1" },
                        { path: "src/logo.png", type: "blob", size: 8, sha: "a2" },
                        { path: "docs/readme.md", type: "blob", size: 12, sha: "a3" },
                    ],
                }),
            };
        }
        if (url.endsWith("/contents/src/app.js")) {
            return {
                ok: true,
                status: 200,
                text: async () => JSON.stringify({
                    type: "file",
                    sha: "a1",
                    size: 18,
                    encoding: "base64",
                    content: Buffer.from("console.log('ok');", "utf8").toString("base64"),
                }),
            };
        }
        if (url.endsWith("/contents/src/logo.png")) {
            return {
                ok: true,
                status: 200,
                text: async () => JSON.stringify({
                    type: "file",
                    sha: "a2",
                    size: 4,
                    encoding: "base64",
                    content: Buffer.from([0x89, 0x50, 0x00, 0x47]).toString("base64"),
                }),
            };
        }
        return {
            ok: false,
            status: 404,
            text: async () => JSON.stringify({ message: "Not Found" }),
        };
    };

    const result = await executeTool(
        "github.read-repo-bundle",
        {
            owner: "besfeng23",
            repo: "pandoras-box",
            includeTree: true,
            treePrefix: "src",
            paths: ["src/app.js", "src/logo.png", "src/missing.js"],
        },
        {
            github: {
                id: "github-primary",
                token: "test-token",
                baseUrl: "https://api.github.com",
                allowMutations: false,
                allowedRepositories: ["besfeng23/pandoras-box"],
                grantedScopes: ["repositories:read"],
                fetchFn,
            },
        }
    );

    assert.equal(calls.length, 4);
    assert.equal(result.tree.ok, true);
    assert.equal(result.tree.returned, 2);
    assert.equal(result.files.length, 3);
    assert.equal(result.files[0].content, "console.log('ok');");
    assert.equal(result.files[1].skipped, "binary");
    assert.equal(result.files[2].ok, false);
    assert.equal(result.files[2].status, 404);
    assert.doesNotThrow(() => prepareProviderResult(result));
});

test("github.read-repo-bundle omits undefined tree prefix and directory size for provider-result contract", async () => {
    const fetchFn = async (url) => {
        if (url.includes("/git/trees/")) {
            return {
                ok: true,
                status: 200,
                text: async () => JSON.stringify({
                    sha: "tree-sha",
                    truncated: false,
                    tree: [
                        { path: "src", type: "tree", sha: "d1" },
                        { path: "src/app.js", type: "blob", size: 20, sha: "a1" },
                    ],
                }),
            };
        }
        return {
            ok: false,
            status: 404,
            text: async () => JSON.stringify({ message: "Not Found" }),
        };
    };

    const result = await executeTool(
        "github.read-repo-bundle",
        {
            owner: "besfeng23",
            repo: "pandoras-box",
            includeTree: true,
        },
        {
            github: {
                id: "github-primary",
                token: "test-token",
                baseUrl: "https://api.github.com",
                allowMutations: false,
                allowedRepositories: ["besfeng23/pandoras-box"],
                grantedScopes: ["repositories:read"],
                fetchFn,
            },
        }
    );

    assert.equal(Object.hasOwn(result.tree, "prefix"), false);
    assert.equal(Object.hasOwn(result.tree.entries[0], "size"), false);
    assert.equal(result.tree.entries[1].size, 20);
    assert.doesNotThrow(() => prepareProviderResult(result));
});

test("github.read-repo-bundle rejects path traversal", async () => {
    await assert.rejects(
        () => executeTool(
            "github.read-repo-bundle",
            {
                owner: "besfeng23",
                repo: "pandoras-box",
                paths: ["../secret.txt"],
            },
            {
                github: {
                    id: "github-primary",
                    token: "test-token",
                    baseUrl: "https://api.github.com",
                    allowMutations: false,
                    allowedRepositories: ["besfeng23/pandoras-box"],
                    grantedScopes: ["repositories:read"],
                },
            }
        ),
        /Invalid repository path segment/
    );
});
