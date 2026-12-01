const assert = require('node:assert/strict');
const test = require('node:test');
const { sanitizeMemorySearchResponse } = require('../src/tools/memory-response.js');
const { evaluateCanonicalContext } = require('../src/tools/memory-governance.js');
const { executeMemoryTool } = require('../src/tools/memory.js');

const projectId = '7c686cbd-d968-49d5-86cc-918f5e777bd2';
const projectKey = 'mcpmaster-pandoras-box';
const candidateId = '65afc73e-b03a-4c2e-9f48-2bdd331429e1';
const now = Date.parse('2026-12-01T03:30:00Z');
const candidate = {
  id: candidateId, review_item_id: '11c142db-34d5-4dd0-b806-c2684503d183',
  namespace: 'real_life', project_id: projectId, project_key: projectKey,
  title: 'Owner connector preference', summary: 'Use the selected memory connector.',
  proof_stage: 'documented', evidence_kind: 'owner_instruction', status: 'pending_review',
  approved: false, canonical: false, created_at: '2026-12-01T03:30:00Z',
  source_ref: `pandora-evidence:${projectId}:owner-instruction-20261201`,
};
const payload = (records = [candidate]) => ({
  ok: true, namespace: 'real_life', project_id: projectId, project_key: projectKey,
  canonical_records: [], approved_record_count: 0, proposed_records: records,
});
const configuration = {
  baseUrl: 'https://memory.example.test', oidcToken: 'o'.repeat(64),
  allowedNamespaces: ['real_life'], grantedScopes: ['memory:read'],
  timeoutMs: 8000, maxResponseBytes: 500000,
};
const response = (data = payload()) => ({
  ok: true, status: 200, headers: { get: () => null },
  text: async () => JSON.stringify(data),
});

test('pending evidence has a bounded separate response shape and drops raw fields', () => {
  const response = sanitizeMemorySearchResponse(payload([{ ...candidate, raw_excerpt: 'do not expose', metadata: { raw: true } }]));
  assert.equal(response.proposed_records[0].id, candidateId);
  assert.equal(response.proposed_records[0].approved, false);
  assert.equal(response.proposed_records[0].canonical, false);
  assert.equal('raw_excerpt' in response.proposed_records[0], false);
  assert.equal('metadata' in response.proposed_records[0], false);
  assert.deepEqual(response.canonical_records, []);
  assert.equal(response.approved_record_count, 0);
});

test('candidate response scope or authority contamination is rejected', () => {
  for (const patch of [
    { namespace: 'au' }, { project_id: '11c142db-34d5-4dd0-b806-c2684503d183' }, { project_key: 'other-project' },
    { approved: true }, { canonical: true }, { status: 'approved' }, { proof_stage: 'production_verified' },
    { source_ref: 'pandora-evidence:other-project:owner-instruction-20261201' },
  ]) assert.throws(() => sanitizeMemorySearchResponse(payload([{ ...candidate, ...patch }])));
});

test('proposed instructions are recallable without acquiring canon or authority', () => {
  const context = evaluateCanonicalContext(sanitizeMemorySearchResponse(payload()), { now: () => now });
  assert.equal(context.proposed.length, 1);
  assert.equal(context.proposed[0].id, candidateId);
  assert.equal(context.proposed[0].trust, 'proposed');
  assert.equal(context.proposed[0].approved, false);
  assert.equal(context.proposed[0].canonStatus, 'draft');
  assert.equal(context.proposed[0].memoryType, 'owner_instruction');
  assert.deepEqual(context.canonical, []);
  assert.equal(context.degraded, true);
  assert.equal(context.freshestRecordAt, null);
});

test('a fresh proposed instruction does not refresh stale approved memory', () => {
  const response = payload();
  response.canonical_records = [{
    id: 'approved-old', title: 'Approved older record', body: 'Older approved state',
    canon_status: 'hard_canon', approved: true, updated_at: '2026-09-01T00:00:00Z',
  }];
  const context = evaluateCanonicalContext(sanitizeMemorySearchResponse(response), { now: () => now });
  assert.equal(context.proposed.length, 1);
  assert.deepEqual(context.canonical, []);
  assert.equal(context.degraded, true);
  assert.equal(context.freshestRecordAt, '2026-09-01T00:00:00.000Z');
});

test('governance directly rejects candidate scope and status contamination', () => {
  for (const patch of [{ approved: true }, { canonical: true }, { namespace: 'au' }, { project_key: 'other-project' }, { status: 'approved' }]) {
    const context = evaluateCanonicalContext(payload([{ ...candidate, ...patch }]), { now: () => now });
    assert.deepEqual(context.proposed, []);
    assert.deepEqual(context.canonical, []);
  }
});

test('canonicalContext forwards explicit proposal opt-in and returns unapproved candidates', async () => {
  let sent;
  const result = await executeMemoryTool('memory.canonicalContext', {
    namespace: 'real_life', projectKey, query: 'connector', includeProposed: true,
  }, configuration, async (_url, init) => { sent = JSON.parse(init.body); return response(); });
  assert.equal(sent.include_proposed, true);
  assert.equal(result.proposed[0].id, candidateId);
  assert.equal(result.proposed[0].approved, false);
  assert.deepEqual(result.canonical, []);
});

test('default canonicalContext and search suppress provider proposals without explicit opt-in', async () => {
  for (const tool of ['memory.search', 'memory.canonicalContext']) {
    let sent;
    const result = await executeMemoryTool(tool, {
      namespace: 'real_life', projectKey, query: 'connector',
    }, configuration, async (_url, init) => { sent = JSON.parse(init.body); return response(); });
    assert.equal(sent.include_proposed, false);
    assert.deepEqual(tool === 'memory.search' ? result.proposed_records : result.proposed, []);
  }
});

test('opt-in rejects a consistently wrong outer response scope relative to the requested input', async () => {
  for (const change of [{ namespace: 'au' }, { project_key: 'other-project' }]) {
    const foreign = { ...payload([{ ...candidate, ...change }]), ...change };
    await assert.rejects(executeMemoryTool('memory.canonicalContext', {
      namespace: 'real_life', projectKey, query: 'connector', includeProposed: true,
    }, configuration, async () => response(foreign)));
  }
});
