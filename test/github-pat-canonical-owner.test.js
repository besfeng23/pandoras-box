import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { buildToolConfiguration } = require("../src/runtime/service-config.js");
const ENV_KEYS = [
  "PANDORA_GITHUB_FORCE_PAT",
  "GITHUB_TOKEN",
  "GITHUB_LOGIN",
  "GITHUB_ALLOWED_REPOSITORIES",
  "GITHUB_ALLOW_MUTATIONS",
  "VERCEL_OIDC_TOKEN",
  "VERCEL_ENV",
];

function withEnvironment(values, run) {
  const previous = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) delete process.env[key];
  Object.assign(process.env, values);
  return Promise.resolve()
    .then(run)
    .finally(() => {
      for (const key of ENV_KEYS) {
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
      }
    });
}

test("project-scoped PAT mode enforces besfeng23 and the canonical repository", async () => {
  await withEnvironment({
    PANDORA_GITHUB_FORCE_PAT: "true",
    GITHUB_TOKEN: "test-only-not-a-real-token",
    GITHUB_LOGIN: "besfeng23",
    GITHUB_ALLOWED_REPOSITORIES: "besfeng23/pandoras-box,besfeng23/Nomothea,besfeng23/rullan-borromeo",
    GITHUB_ALLOW_MUTATIONS: "false",
    VERCEL_ENV: "test",
  }, async () => {
    const configuration = await buildToolConfiguration("github.get-repository", {});
    assert.equal(configuration.github.authMode, "pat");
    assert.equal(configuration.github.login, "besfeng23");
    assert.equal(configuration.github.allowMutations, false);
    assert.deepEqual(configuration.github.allowedRepositories, [
      "besfeng23/pandoras-box",
      "besfeng23/Nomothea",
      "besfeng23/rullan-borromeo",
    ]);
  });
});

test("project-scoped PAT mode fails closed for a different GitHub login", async () => {
  await withEnvironment({
    PANDORA_GITHUB_FORCE_PAT: "true",
    GITHUB_TOKEN: "test-only-not-a-real-token",
    GITHUB_LOGIN: "some-other-owner",
    GITHUB_ALLOWED_REPOSITORIES: "besfeng23/pandoras-box",
    VERCEL_ENV: "test",
  }, async () => {
    await assert.rejects(
      () => buildToolConfiguration("github.get-repository", {}),
      /GITHUB_LOGIN=besfeng23/,
    );
  });
});

test("project-scoped PAT mode fails closed when the canonical repository is not allowlisted", async () => {
  await withEnvironment({
    PANDORA_GITHUB_FORCE_PAT: "true",
    GITHUB_TOKEN: "test-only-not-a-real-token",
    GITHUB_LOGIN: "besfeng23",
    GITHUB_ALLOWED_REPOSITORIES: "besfeng23/Nomothea",
    VERCEL_ENV: "test",
  }, async () => {
    await assert.rejects(
      () => buildToolConfiguration("github.get-repository", {}),
      /GITHUB_ALLOWED_REPOSITORIES containing besfeng23\/pandoras-box/,
    );
  });
});
