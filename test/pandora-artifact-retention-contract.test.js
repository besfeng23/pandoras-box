import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const governance = await readFile('.github/workflows/ci-governance.yml', 'utf8');
const mobile = await readFile('.github/workflows/ci-mobile.yml', 'utf8');
const lines = governance.split('\n');
const start = lines.findIndex((line) => /^  gov_retention_prune:/.test(line));
assert.ok(start >= 0, 'retention job must exist in canonical Governance pipeline');
const next = lines.findIndex((line, index) => index > start && /^  [A-Za-z0-9_-]+:/.test(line));
const retention = lines.slice(start, next < 0 ? lines.length : next).join('\n');
test('artifact retention is isolated from the read-only mobile gate', () => {
  assert.match(retention, /actions: write/);
  assert.match(governance, /contents: read/);
  assert.match(governance, /workflow_run:/);
  assert.match(governance, /schedule:/);
  assert.match(retention, /MAX_DELETIONS: '250'/);
  assert.doesNotMatch(retention, /actions\/checkout/);
});
test('resolve main only for retention in the read-only job before cleanup', () => {
  const detection = governance.split('  detect_scopes:\n')[1].split('  gov_dependency_dependency-review:\n')[0];
  assert.match(governance, /^permissions:\n  contents: read$/m);
  assert.doesNotMatch(detection, /^    permissions:/m);
  assert.match(detection, /retention_main_sha: \$\{\{ steps\.retention_ref\.outputs\.sha \}\}/);
  assert.match(detection, /id: retention_ref\s+if: \$\{\{ steps\.detect\.outputs\.pandora_artifact_retention == 'true' \}\}/);
  assert.match(detection, /git\/ref\/heads\/main[\s\S]*?\[0-9a-f\]\{40\}[\s\S]*?echo "sha=\$main_sha" >> "\$GITHUB_OUTPUT"/);
  assert.match(retention, /permissions:\n      actions: write\n    needs: detect_scopes/);
  assert.doesNotMatch(retention, /git\/ref\/|contents:/);
  assert.match(retention, /MAIN_SHA: \$\{\{ needs\.detect_scopes\.outputs\.retention_main_sha \}\}/);
  assert.match(retention, /main_sha="\$\{MAIN_SHA\}"\s+\[\[ "\$main_sha" =~ \^\[0-9a-f\]\{40\}\$ \]\][\s\S]*?gh api --paginate/);
});
test('cleanup deletes only expired artifacts or superseded Web candidates', () => {
  assert.match(retention, /if \[\[ "\$expired" == 'true' \]\]/);
  assert.match(retention, /pandora-mobile-web-validation/);
  assert.match(retention, /"\$head_sha" =~ \^\[0-9a-f\]\{40\}\$/);
  assert.match(retention, /"\$created_at" < "\$RETENTION_CUTOFF"/);
  assert.match(retention, /RETENTION_CUTOFF: \$\{\{ needs\.detect_scopes\.outputs\.retention_cutoff \}\}/);
  assert.match(retention, /"\$head_sha" != "\$main_sha"/);
  assert.match(retention, /gh api -X DELETE/);
  assert.doesNotMatch(retention, /pandora-mobile-android-validation/);
  assert.doesNotMatch(retention, /canonical-release-source/);
});
test('mobile retention preserves main Android authority but shortens transient candidates', () => {
  assert.match(mobile, /name: pandora-mobile-web-validation[\s\S]*?retention-days: 1/);
  assert.match(mobile, /name: \$\{\{ env\.ANDROID_ARTIFACT_NAME \}\}[\s\S]*?retention-days: \$\{\{ github\.event_name == 'push' && 14 \|\| 1 \}\}/);
  assert.match(mobile, /id: upload_android_validation/);
  assert.match(mobile, /steps\.upload_android_validation\.outputs\.artifact-id/);
});
