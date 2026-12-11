const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const test = require('node:test');

const { GitHubControlResolver } = require('../dist/runtime/github-control-resolver.js');
const { SupabaseControlResolver } = require('../dist/runtime/supabase-control-resolver.js');
const { RuntimeSecurityResolver } = require('../dist/runtime/runtime-security-resolver.js');
const { RuntimeRateLimitClient } = require('../dist/runtime/runtime-rate-limit-client.js');

const OIDC = 'v'.repeat(80);
const EZEVD = 'ezevdupejriywcwqaskl';
const WINDOW_MS = 60_000;

function jsonResponse(value) {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

test('GitHub catalog resolver coalesces concurrent reads and caches for five minutes', async () => {
  let now = 1_800_000_000_000;
  let calls = 0;
  const resolver = new GitHubControlResolver({
    now: () => now,
    fetchFn: async () => {
      calls += 1;
      return jsonResponse({
        ok: true,
        accounts: [{
          id: 'gh',
          label: 'GitHub',
          token: 'github-test-token',
          allowMutations: false,
          allowedRepositories: ['pandora-rvw-314296438-20260820/pandoras-box'],
          grantedScopes: [],
        }],
      });
    },
  });
  const [first, concurrent] = await Promise.all([
    resolver.resolve(OIDC, 'gh'),
    resolver.resolve(OIDC, 'gh'),
  ]);
  assert.equal(first.id, 'gh');
  assert.equal(concurrent.id, 'gh');
  assert.equal(calls, 1);
  await resolver.resolve(OIDC, 'gh');
  assert.equal(calls, 1);
  now += 5 * 60_000 + 1;
  await resolver.resolve(OIDC, 'gh');
  assert.equal(calls, 2);
});

test('Supabase catalog resolver coalesces concurrent reads and caches for five minutes', async () => {
  let now = 1_800_000_000_000;
  let calls = 0;
  const resolver = new SupabaseControlResolver({
    now: () => now,
    fetchFn: async () => {
      calls += 1;
      return jsonResponse({
        ok: true,
        accounts: [{
          id: 'sb',
          label: 'Supabase',
          token: 'supabase-test-token',
          allowMutations: false,
          allowedOrganizationSlugs: [],
          allowedProjectRefs: [EZEVD],
          grantedScopes: [],
        }],
      });
    },
  });
  const [first, concurrent] = await Promise.all([
    resolver.resolve(OIDC),
    resolver.resolve(OIDC),
  ]);
  assert.equal(first.accounts[0].id, 'sb');
  assert.equal(concurrent.accounts[0].id, 'sb');
  assert.equal(calls, 1);
  await resolver.resolve(OIDC);
  assert.equal(calls, 1);
  now += 5 * 60_000 + 1;
  await resolver.resolve(OIDC);
  assert.equal(calls, 2);
});

test('runtime security config coalesces reads and caches for at most thirty seconds', async () => {
  let now = 1_800_000_000_000;
  let calls = 0;
  const resolver = new RuntimeSecurityResolver({
    now: () => now,
    fetchFn: async () => {
      calls += 1;
      return jsonResponse({
        ok: true,
        security: {
          adminTokenHash: 'a'.repeat(64),
          approvalTokenHash: 'b'.repeat(64),
          allowedOrigins: ['https://mcpmaster.vercel.app'],
        },
      });
    },
  });
  const [first, concurrent] = await Promise.all([
    resolver.resolve(OIDC),
    resolver.resolve(OIDC),
  ]);
  assert.equal(first.adminTokenHash, 'a'.repeat(64));
  assert.equal(concurrent.adminTokenHash, 'a'.repeat(64));
  assert.equal(calls, 1);
  await resolver.resolve(OIDC);
  assert.equal(calls, 1);
  now += 30_001;
  await resolver.resolve(OIDC);
  assert.equal(calls, 2);
});

test('rate-limit client reserves five distributed slots per Edge invocation and shares concurrent reservations', async () => {
  let now = 1_800_000_000_000;
  let calls = 0;
  let count = 0;
  const client = new RuntimeRateLimitClient({
    now: () => now,
    fetchFn: async (_url, init) => {
      calls += 1;
      const request = JSON.parse(init.body);
      assert.equal(request.action, 'runtime_rate_limit_consume');
      assert.equal(request.batchSize, 5);
      const reserved = Math.min(request.batchSize, request.limit - count);
      count += reserved;
      return jsonResponse({
        ok: true,
        rateLimit: {
          allowed: reserved > 0,
          limit: request.limit,
          remaining: request.limit - count,
          count,
          resetAt: new Date(now + WINDOW_MS).toISOString(),
          windowSeconds: request.windowSeconds,
          reserved,
        },
      });
    },
  });
  const input = { keyHash: 'c'.repeat(64), limit: 60, windowSeconds: 60 };
  const concurrent = await Promise.all(
    Array.from({ length: 5 }, () => client.consume(OIDC, input)),
  );
  assert.equal(calls, 1);
  assert.equal(concurrent.filter((result) => result.allowed).length, 5);
  const sixth = await client.consume(OIDC, input);
  assert.equal(sixth.allowed, true);
  assert.equal(calls, 2);
  assert.equal(count, 10);
});

test('control Edge Function clamps reservation batches and forwards the increment to the ledger RPC', async () => {
  const edge = await readFile('supabase/functions/mcpmaster-supabase-control/index.ts', 'utf8');
  assert.match(edge, /requiredInteger\(input, "batchSize", 1, 5\)/);
  assert.match(edge, /batchSize > limit/);
  assert.match(edge, /p_increment: batchSize/);
});

test('owner console automatic status polling is five-minute and focus refresh is debounced', async () => {
  const owner = await readFile('apps/control-tower/owner-app.js', 'utf8');
  assert.match(owner, /AUTO_REFRESH_INTERVAL_MS = 5 \* 60_000/);
  assert.match(owner, /Date\.now\(\) - lastLiveRefreshAt >= AUTO_REFRESH_INTERVAL_MS/);
  assert.match(owner, /setInterval\(refreshLiveStatus, AUTO_REFRESH_INTERVAL_MS\)/);
});

test('ezevd ledger bundle is isolated, native-only, and has a data-preserving rollback guard', async () => {
  const paths = [
    'supabase/ezevdupejriywcwqaskl/migrations/20261129000100_execution_ledger_base.sql',
    'supabase/ezevdupejriywcwqaskl/migrations/20261129000200_execution_plan_context.sql',
    'supabase/ezevdupejriywcwqaskl/migrations/20261129000300_execution_plan_context_hardening.sql',
    'supabase/ezevdupejriywcwqaskl/migrations/20261129000400_pandora_native_execution_ledger.sql',
    'supabase/ezevdupejriywcwqaskl/migrations/20261129000500_runtime_rate_limit_reservations.sql',
    'supabase/ezevdupejriywcwqaskl/rollback/20261129000100_rollback_execution_ledger.sql',
  ];
  const contents = await Promise.all(paths.map((path) => readFile(path, 'utf8')));
  assert.equal(contents.length, 6);
  assert.doesNotMatch(contents.join('\n'), /public\.projectos_intake_requests|intake_id/);
  assert.match(contents[4], /p_increment integer default 1/);
  assert.match(contents[4], /'reserved', reserved_count/);
  assert.match(contents[5], /rollback refused: ledger or rate-limit data exists/);
  assert.match(contents[5], /drop table private\.execution_plans/);
});


test('canonical Memory evidence writes stay on the Memory API and xyef storage boundary', async () => {
  const [intake, serviceConfig, memoryContracts] = await Promise.all([
    readFile('src/tools/memory-evidence-intake-core.js', 'utf8'),
    readFile('src/runtime/service-config.js', 'utf8'),
    readFile('packages/pandora-operations-memory/contracts.mjs', 'utf8'),
  ]);
  assert.match(intake, /fetchFn\(\x60\$\{origin\}\/api\/projectos\/memory\/evidence-candidates\x60/);
  assert.match(serviceConfig, /DEFAULT_MEMORY_ORIGIN = 'https:\/\/pandorasbox-memory\.vercel\.app'/);
  assert.match(memoryContracts, /MEMORY_PROJECT_REF = 'xyefkykwuppbweabvvmk'/);
  assert.doesNotMatch(intake, /jcyqixttuebxqqfkjonq/);
});

test('the source-authority control endpoint remains on its existing project', async () => {
  const source = await readFile('src/projectos/canonical-status-provider.js', 'utf8');
  assert.match(source, /https:\/\/jcyqixttuebxqqfkjonq\.supabase\.co\/functions\/v1\/mcpmaster-supabase-control/);
});
