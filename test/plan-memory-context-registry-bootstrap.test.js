const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const test = require('node:test');
const { PGlite } = require('@electric-sql/pglite');
const { PandoraPlanMemoryContextProvider } = require('../src/runtime/plan-memory-context.js');

const NOW = new Date('2026-12-03T00:00:00.000Z');
const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const TOKEN = 'synthetic-test-workload-token-'.repeat(4);
const clone = value => structuredClone(value);
function input(overrides = {}) {
  return {
    tool: 'memory.submitEvidenceCandidate',
    args: { namespace: 'real_life', projectKey: 'synthetic-book', projectId: PROJECT_ID },
    ...overrides,
  };
}
function emptyPack() {
  return {
    schemaVersion: '2.0', status: 'available', namespace: 'real_life',
    project: { id: PROJECT_ID, projectKey: 'synthetic-book', name: 'Synthetic 📖 Café "Book" \\ notes' },
    authorization: {
      principalKey: 'pandora-mcpmaster-production', environment: 'production',
      canRead: true, allowedRecordTypes: ['failure_lesson', 'outcome', 'project_identity'],
    },
    precedence: ['authorization', 'negative_knowledge', 'unresolved_conflicts', 'canonical_memory', 'decisions', 'open_loops'],
    canonicalMemory: [], negativeKnowledge: [], decisions: [], openLoops: [], conflicts: [],
    counts: { canonicalEligible: 0, negativeEligible: 0, decisionEligible: 0, openLoopEligible: 0, conflictEligible: 0 },
    freshness: { asOf: NOW.toISOString(), latestCanonicalAt: null },
    degradation: {
      degraded: false, omittedCanonical: 0, omittedNegative: 0, omittedDecisions: 0,
      omittedOpenLoops: 0, omittedConflicts: 0, legacyUnscopedPackUsed: false,
    },
  };
}
function emptySearch(pack) {
  return {
    ok: true, namespace: 'real_life', project_id: PROJECT_ID, project_key: 'synthetic-book',
    project_context: [], risk_warnings: [], open_loops: [], recent_events: [], semantic_matches: [],
    canonical_records: [], approved_memory_item_ids: [], approved_record_count: 0,
    latest_context_pack: pack,
    warnings: ['No approved Memory records were returned for the Pandora service principal.'],
  };
}
function providerFor(response, options = {}) {
  return new PandoraPlanMemoryContextProvider({
    now: () => NOW,
    fetchFn: async (url, request) => {
      assert.equal(url, 'https://pandorasbox-memory.vercel.app/api/pandora/memory/search');
      assert.equal(request.method, 'POST');
      return new Response(JSON.stringify(response), { status: 200, headers: { 'content-type': 'application/json' } });
    },
    ...options,
  });
}

test('registry context can bootstrap only a scoped evidence proposal', async t => {
  const db = new PGlite();
  // Independent PostgreSQL serialization oracle: exactly the native function's
  // jsonb::text hash and byteSize contract, not the candidate JS serializer.
  async function seal(pack) {
    const unsigned = clone(pack);
    delete unsigned.contextSha256;
    delete unsigned.byteSize;
    const text = (await db.query('select $1::jsonb::text as value', [JSON.stringify(unsigned)])).rows[0].value;
    const hash = createHash('sha256').update(text, 'utf8').digest('hex');
    const byteSize = (await db.query(
      "select octet_length(($1::jsonb || jsonb_build_object('contextSha256', $2::text))::text) as size",
      [JSON.stringify(unsigned), hash],
    )).rows[0].size;
    return { ...unsigned, contextSha256: hash, byteSize };
  }
  async function result(pack = emptyPack(), plan = input(), mutateSearch = () => {}) {
    const response = emptySearch(await seal(pack));
    mutateSearch(response);
    return providerFor(response).hydrate(TOKEN, plan);
  }
  function denied(value) {
    assert.notEqual(value.envelope.status, 'available');
    assert.deepEqual(value.envelope.highlights.project, []);
  }
  try {
    await t.test('fresh PostgreSQL-sealed Unicode registry metadata is explicit, with zero invented history', async () => {
      const value = await result();
      assert.equal(value.envelope.status, 'available');
      assert.equal(value.envelope.schemaVersion, '1.0.0');
      assert.deepEqual(Object.keys(value.envelope).sort(), [
        'counts', 'highlights', 'namespace', 'queryBasis', 'queryHash', 'retrievedAt',
        'schemaVersion', 'source', 'status', 'warnings',
      ]);
      assert.deepEqual(value.envelope.counts, { projectContext: 0, riskWarnings: 0, openLoops: 0, recentEvents: 0, semanticMatches: 0 });
      assert.deepEqual(value.approvedMemoryItemIds, []);
      assert.equal(value.memoryProjectId, PROJECT_ID);
      assert.equal(value.memoryProjectKey, 'synthetic-book');
      assert.equal(value.envelope.highlights.project.length, 1);
      assert.match(value.envelope.highlights.project[0], /^Registry context only: real_life\/synthetic-book/);
      assert.match(value.envelope.highlights.project[0], /No approved Memory history returned/);
      assert.match(value.envelope.highlights.project[0], /ContextPack v2 SHA256 [a-f0-9]{64}/);
      assert.match(value.envelope.warnings[0], /registry_context_only_for_evidence_candidate/);
      assert.equal(value.envelope.warnings[1], 'No approved Memory records were returned for the Pandora service principal.');
    });

    await t.test('ordinary mutations, namespace omissions and incomplete or conflicting input identities remain empty', async () => {
      for (const tool of ['github.pushFiles', 'supabase.executeSql', 'vercel.createDeployment', 'memory.submitEvidenceCandidate.extra'])
        denied(await result(emptyPack(), input({ tool })));
      for (const args of [
        { projectKey: 'synthetic-book', projectId: PROJECT_ID },
        { namespace: 'au', projectKey: 'synthetic-book', projectId: PROJECT_ID },
        { namespace: 'real_life', projectKey: 'synthetic-book' },
        { namespace: 'real_life', projectId: PROJECT_ID },
        { namespace: 'real_life', projectKey: 'synthetic-book', projectId: OTHER_ID },
        { namespace: 'real_life', projectKey: 'synthetic-book', projectId: PROJECT_ID, project_key: 'other-project' },
        { namespace: 'real_life', projectKey: 'synthetic-book', projectId: PROJECT_ID, project_id: OTHER_ID },
      ]) denied(await result(emptyPack(), input({ args })));
    });

    await t.test('every returned project and namespace binding must match the explicit request', async () => {
      for (const mutate of [
        s => { s.namespace = 'au'; }, s => { s.project_id = OTHER_ID; },
        s => { s.project_key = 'other-project'; }, s => { delete s.project_id; },
      ]) denied(await result(emptyPack(), input(), mutate));
      for (const mutate of [
        p => { p.namespace = 'au'; }, p => { p.project.id = OTHER_ID; },
        p => { p.project.projectKey = 'other-project'; },
      ]) { const pack = emptyPack(); mutate(pack); denied(await result(pack)); }
    });

    await t.test('production workload, read grant and native pack identity are mandatory', async () => {
      for (const mutate of [
        p => { p.authorization.principalKey = 'other-principal'; },
        p => { p.authorization.environment = 'preview'; },
        p => { p.authorization.canRead = false; },
        p => { p.authorization.allowedRecordTypes = []; },
        p => { p.schemaVersion = '1.0'; }, p => { p.status = 'unavailable'; },
        p => { p.degradation.legacyUnscopedPackUsed = true; },
        p => { p.precedence.reverse(); },
      ]) { const pack = emptyPack(); mutate(pack); denied(await result(pack)); }
    });

    await t.test('freshness rejects stale, future, missing and invalid calendar dates', async () => {
      for (const asOf of [
        new Date(NOW.getTime() - 300001).toISOString(),
        new Date(NOW.getTime() + 30001).toISOString(),
        '2026-02-31T00:00:00Z', 'not-a-date', '2026-12-03',
        '2026-12-03T08:00:00+08:00',
      ]) { const pack = emptyPack(); pack.freshness.asOf = asOf; denied(await result(pack)); }
      const atBoundary = emptyPack();
      atBoundary.freshness.asOf = new Date(NOW.getTime() - 300000).toISOString();
      assert.equal((await result(atBoundary)).envelope.status, 'available');
      const postgresTimestamp = emptyPack();
      postgresTimestamp.freshness.asOf = '2026-12-03T00:00:00.000000+00:00';
      assert.equal((await result(postgresTimestamp)).envelope.status, 'available');
    });

    await t.test('degradation, omitted evidence and known history cannot be relabeled as empty registry context', async () => {
      for (const mutate of [
        p => { p.degradation.degraded = true; },
        p => { p.freshness.latestCanonicalAt = NOW.toISOString(); },
        ...Object.keys(emptyPack().counts).map(key => p => { p.counts[key] = 1; }),
        ...['omittedCanonical', 'omittedNegative', 'omittedDecisions', 'omittedOpenLoops', 'omittedConflicts']
          .map(key => p => { p.degradation[key] = 1; }),
        ...['negativeKnowledge', 'decisions', 'openLoops', 'conflicts']
          .map(key => p => { p[key] = [{ summary: 'Synthetic existing context must not be hidden.' }]; }),
      ]) { const pack = emptyPack(); mutate(pack); denied(await result(pack)); }
      for (const mutate of [
        s => { s.approved_record_count = 1; },
        s => { s.approved_memory_item_ids = [OTHER_ID]; },
        s => { delete s.approved_record_count; },
        s => { delete s.canonical_records; },
      ]) denied(await result(emptyPack(), input(), mutate));
    });

    await t.test('hash tampering, byte-size drift, malformed and oversized packs fail closed', async () => {
      for (const mutate of [
        s => { s.latest_context_pack.project.name = 'Changed after hashing'; },
        s => { s.latest_context_pack.contextSha256 = '0'.repeat(64); },
        s => { s.latest_context_pack.contextSha256 = 'invalid'; },
        s => { s.latest_context_pack.byteSize += 1; },
        s => { s.latest_context_pack.byteSize = 0; },
        s => { s.latest_context_pack = null; },
        s => { s.latest_context_pack.authorization = '[REDACTED]'; },
        s => { s.latest_context_pack.conflicts = {}; },
      ]) denied(await result(emptyPack(), input(), mutate));
      const large = emptyPack();
      large.project.name = 'x'.repeat(3900);
      large.authorization.allowedRecordTypes = Array.from({ length: 100 }, (_, i) => `${i}`.padEnd(96, 'x'));
      denied(await result(large));
    });

    await t.test('nonempty existing context and its actual counts remain unchanged', async () => {
      const value = await result(emptyPack(), input({ tool: 'github.pushFiles' }), search => {
        search.project_context = [{ id: OTHER_ID, namespace: 'real_life', profile_type: 'project', subject_key: 'synthetic-book', summary: 'Existing project context.' }];
      });
      assert.equal(value.envelope.status, 'available');
      assert.equal(value.envelope.counts.projectContext, 1);
      assert.deepEqual(value.envelope.highlights.project, ['Existing project context.']);
      assert.ok(value.envelope.warnings.every(warning => !warning.includes('registry_context_only')));
    });

    await t.test('a reused provider cannot carry registry context into another project or a failed request', async () => {
      let calls = 0;
      const pack = await seal(emptyPack());
      const provider = new PandoraPlanMemoryContextProvider({ now: () => NOW, fetchFn: async (_url, request) => {
        calls += 1;
        const requested = JSON.parse(request.body);
        if (calls === 3) return new Response('{"error":"project_not_allowed"}', { status: 403 });
        const response = emptySearch(pack);
        if (requested.project_key === 'other-project') {
          response.project_key = 'other-project'; response.project_id = OTHER_ID;
        }
        return new Response(JSON.stringify(response), { status: 200 });
      } });
      assert.equal((await provider.hydrate(TOKEN, input())).envelope.status, 'available');
      denied(await provider.hydrate(TOKEN, input({ args: { namespace: 'real_life', projectKey: 'other-project', projectId: OTHER_ID } })));
      const failure = await provider.hydrate(TOKEN, input());
      assert.equal(failure.envelope.status, 'unavailable');
      assert.equal(failure.envelope.failure.status, 403);
      assert.equal(calls, 3);
    });

    await t.test('only the canonical Memory origin can supply bootstrap registry context', async () => {
      const response = emptySearch(await seal(emptyPack()));
      const provider = providerFor(response, {
        baseUrl: 'https://example.invalid',
        fetchFn: async () => new Response(JSON.stringify(response), { status: 200 }),
      });
      denied(await provider.hydrate(TOKEN, input()));
    });
  } finally {
    await db.close();
  }
});
