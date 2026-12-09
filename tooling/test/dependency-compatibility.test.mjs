import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";

const require = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);

async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), "pandora-tooling-compat-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

for (const runtime of ["node", "python"]) {
  test(`Vercel ${runtime} runtime installer extracts a streamed archive with the patched dependency`, async (t) => {
    const directory = await fixture(t);
    const { packTar } = require("modern-tar");
    const content = `synthetic ${runtime} runtime`;
    const archive = gzipSync(await packTar([{
      header: { name: `runtime/bin/${runtime}`, type: "file", size: Buffer.byteLength(content), mode: 0o755 },
      body: content,
    }]));
    const installer = require(`@vercel/fun/dist/src/install-${runtime}.js`);
    const version = runtime === "node" ? "24.0.0" : "3.12.0";
    const title = runtime === "node" ? "Node" : "Python";
    let calls = 0;
    t.mock.method(globalThis, "fetch", async (url) => {
      calls += 1;
      assert.equal(url, installer[`generate${title}TarballUrl`](version, "linux", "x64"));
      return new Response(archive, { status: 200 });
    });
    await installer[`install${title}`](directory, version, "linux", "x64");
    assert.equal(await readFile(path.join(directory, "bin", runtime), "utf8"), content);
    assert.equal(calls, 1);
  });
}

test("Vercel runtime installer rejects a failed upstream response", async (t) => {
  const directory = await fixture(t);
  const { installNode } = require("@vercel/fun/dist/src/install-node.js");
  t.mock.method(globalThis, "fetch", async () => new Response("unavailable", { status: 503 }));
  await assert.rejects(installNode(directory, "24.0.0", "linux", "x64"), /HTTP request failed: 503/);
  await assert.rejects(readFile(path.join(directory, "bin", "node")), { code: "ENOENT" });
});

test("Vercel file tracing and binary location preserve their contracts without loading an archive extractor", async (t) => {
  const directory = await fixture(t);
  await mkdir(path.join(directory, "assets"));
  await writeFile(path.join(directory, "assets", "one.json"), "{}");
  await writeFile(path.join(directory, "index.js"), [
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    "module.exports = (name) => fs.readFileSync(path.join(__dirname, 'assets', name + '.json'), 'utf8');",
  ].join("\n"));
  await writeFile(path.join(directory, "package.json"), JSON.stringify({
    name: "pandora-synthetic-native-fixture",
    version: "1.0.0",
    main: "index.js",
    binary: { module_name: "fixture", module_path: "lib/{node_abi}", host: "https://example.invalid/" },
  }));
  const { nodeFileTrace } = require("@vercel/nft");
  const result = await nodeFileTrace([path.join(directory, "index.js")], { base: directory });
  assert.ok(result.fileList.has("index.js"));
  assert.ok(result.fileList.has("assets/one.json"));
  assert.equal(result.warnings.size, 0);
  const { find } = require("@mapbox/node-pre-gyp");
  assert.equal(find(path.join(directory, "package.json")),
    path.join(directory, "lib", `node-v${process.versions.modules}`, "fixture.node"));
  assert.deepEqual(Object.keys(require.cache).filter((name) => /node_modules[/\\]tar[/\\]/.test(name)), []);
});

test("Vercel Python analysis retains workspace inclusion and exclusion with patched glob matching", async (t) => {
  const directory = await fixture(t);
  await writeFile(path.join(directory, "pyproject.toml"), [
    '[project]', 'name = "workspace"', 'version = "1.0.0"',
    '[tool.uv.workspace]', 'members = ["apps/*"]', 'exclude = ["apps/private"]',
  ].join("\n"));
  for (const name of ["api", "private"]) {
    await mkdir(path.join(directory, "apps", name), { recursive: true });
    await writeFile(path.join(directory, "apps", name, "pyproject.toml"),
      `[project]\nname = "${name}"\nversion = "1.0.0"\n`);
  }
  const { discoverPythonPackage } = require("@vercel/python-analysis");
  const included = await discoverPythonPackage({ rootDir: directory, entrypointDir: path.join(directory, "apps", "api") });
  const excluded = await discoverPythonPackage({ rootDir: directory, entrypointDir: path.join(directory, "apps", "private") });
  assert.equal(included.workspaceManifest.data.project.name, "workspace");
  assert.equal(excluded.workspaceManifest.data.project.name, "private");
});

// Run the real upstream installer in a disposable child process. This keeps
// its cwd, documented binary-host mirror and proxy handling isolated from
// other tests, and never exposes provider credentials to the fixture.
const NATIVE_ARCHIVE_FIXTURE = String.raw`
const assert = require('node:assert/strict');
const fsSync = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createRequire } = require('node:module');
const { randomBytes, createHash } = require('node:crypto');
const { createServer } = require('node:http');
const { setTimeout: delay } = require('node:timers/promises');
const [packagePath, directory, scenario] = process.argv.slice(1);
const upstreamRequire = createRequire(packagePath);
const packageDirectory = path.dirname(packagePath);
const pack = require(path.join(packageDirectory, 'lib/package.js'));
const install = require(path.join(packageDirectory, 'lib/install.js'));
const versioning = require(path.join(packageDirectory, 'lib/util/versioning.js'));
const tar = upstreamRequire('tar');
const archiveVersion = upstreamRequire('tar/package.json').version;
assert.equal(archiveVersion, '8.1.5');
const packageJson = {
  name: 'pandora-compat-native', version: '1.0.0', main: 'index.js',
  binary: {
    module_name: 'fixture', module_path: './lib/binding',
    host: 'https://example.invalid/', package_name: 'fixture.tar.gz',
  },
};
const gyp = {
  package_json: packageJson,
  opts: { module_root: directory, 'update-binary': true, 'fallback-to-build': false },
  todo: [],
};
const mirrorName = 'npm_config_fixture_binary_host_mirror';
const binaryPath = path.join(directory, 'lib/binding/fixture.node');
const content = randomBytes(5 * 1024 * 1024);
const digest = value => createHash('sha256').update(value).digest('hex');

async function invoke(operation, onSuccess = () => {}) {
  let calls = 0;
  const error = await new Promise((resolve, reject) => operation(gyp, [], error => {
    calls += 1;
    try {
      if (!error) onSuccess();
      resolve(error);
    } catch (assertionError) {
      reject(assertionError);
    }
  }));
  await delay(20);
  assert.equal(calls, 1, 'upstream callback must settle exactly once');
  return error;
}

async function makeArchive() {
  await fs.mkdir(path.dirname(binaryPath), { recursive: true });
  await fs.writeFile(binaryPath, content);
  await fs.writeFile(path.join(path.dirname(binaryPath), 'support.txt'), 'support data');
  await fs.writeFile(path.join(path.dirname(binaryPath), '.private-fixture'), 'exclude hidden fixture');
  assert.equal(await invoke(pack), undefined);
  const archivePath = path.resolve(versioning.evaluate(packageJson, gyp.opts).staged_tarball);
  const entries = [];
  await tar.list({ file: archivePath, onEntry: entry => entries.push(entry.path) });
  assert.ok(entries.includes('binding/fixture.node'));
  assert.ok(entries.includes('binding/support.txt'));
  assert.equal(entries.some(entry => entry.includes('.private-fixture')), false);
  await fs.rm(path.join(directory, 'lib'), { recursive: true, force: true });
  return archivePath;
}

function assertCompleteBinary() {
  const actual = fsSync.readFileSync(binaryPath);
  assert.equal(actual.length, content.length, 'binary must be complete when install calls back');
  assert.equal(digest(actual), digest(content));
  assert.equal(fsSync.readFileSync(path.join(path.dirname(binaryPath), 'support.txt'), 'utf8'), 'support data');
  assert.deepEqual(gyp.todo, [], 'fixture must not fall back to native compilation');
}

async function run() {
  const archivePath = await makeArchive();
  if (scenario === 'local') {
    process.env[mirrorName] = 'file://' + path.dirname(archivePath) + '/';
    assert.equal(versioning.evaluate(packageJson, gyp.opts).hosted_tarball, 'file://' + archivePath);
    assert.equal(await invoke(install, assertCompleteBinary), undefined);
  } else if (scenario === 'invalid-local') {
    await fs.writeFile(archivePath, 'invalid archive fixture');
    process.env[mirrorName] = 'file://' + path.dirname(archivePath) + '/';
    assert.equal(versioning.evaluate(packageJson, gyp.opts).hosted_tarball, 'file://' + archivePath);
    assert.ok(await invoke(install), 'malformed archive must fail');
    await assert.rejects(fs.stat(binaryPath), { code: 'ENOENT' });
    assert.deepEqual(gyp.todo, []);
  } else {
    const archive = await fs.readFile(archivePath);
    let requests = 0;
    const server = createServer((request, response) => {
      requests += 1;
      assert.equal(request.method, 'GET');
      assert.equal(request.url, '/fixture.tar.gz');
      if (scenario === 'remote-error') {
        response.writeHead(404);
        response.end('not found');
        return;
      }
      response.writeHead(200, { 'content-type': 'application/gzip' });
      let offset = 0;
      const writeChunk = () => {
        if (offset === archive.length) return response.end();
        const next = Math.min(offset + 32768, archive.length);
        response.write(archive.subarray(offset, next));
        offset = next;
        setImmediate(writeChunk);
      };
      writeChunk();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    // node-pre-gyp's supported mirror override permits a loopback fixture;
    // the package's original host remains HTTPS. No external request occurs.
    process.env[mirrorName] = 'http://127.0.0.1:' + server.address().port + '/';
    try {
      const error = await invoke(install, scenario === 'remote-error' ? undefined : assertCompleteBinary);
      assert.equal(requests, 1);
      if (scenario === 'remote-error') {
        assert.match(error.message, /404/);
        await assert.rejects(fs.stat(binaryPath), { code: 'ENOENT' });
        assert.deepEqual(gyp.todo, []);
      } else {
        assert.equal(error, undefined);
      }
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  }
  console.log(JSON.stringify({ scenario, archiveVersion, passed: true }));
}
run().catch(error => { console.error(error); process.exitCode = 1; });
`;

for (const [scenario, title] of [
  ["local", "packages and installs a local archive with complete content"],
  ["remote", "waits for a streamed download to be fully extracted"],
  ["invalid-local", "rejects a malformed local archive exactly once"],
  ["remote-error", "rejects a failed download without fallback or binary output"],
]) {
  test(`Maintained node-pre-gyp tar 8 migration ${title}`, { timeout: 25_000 }, async (t) => {
    const directory = await fixture(t);
    const env = { PATH: process.env.PATH, CI: "1", FORCE_COLOR: "0" };
    if (process.platform === "win32") env.SystemRoot = process.env.SystemRoot;
    const { stdout } = await execFileAsync(process.execPath, [
      "-e", NATIVE_ARCHIVE_FIXTURE,
      require.resolve("@mapbox/node-pre-gyp/package.json"), directory, scenario,
    ], { cwd: directory, env, timeout: 20_000, maxBuffer: 1024 * 1024 });
    const result = JSON.parse(stdout.trim().split("\n").at(-1));
    assert.deepEqual(result, { scenario, archiveVersion: "8.1.5", passed: true });
  });
}
