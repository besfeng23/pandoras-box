/**
 * Pandora skill runtime — deterministic discovery, routing, and fail-closed gating.
 *
 * This module is intentionally read-only. It resolves which governed skills apply
 * to an intent; it never calls a provider and never mutates state. Selecting a
 * skill grants no authority to mutate anything: every provider mutation still
 * goes through the Pandora plan -> approval -> execute path.
 *
 * Vendor neutrality: the JSON registry under .agents/skills/registry is the single
 * authority. Vendor-specific loaders adapt this module's output; they must not
 * fork the catalog or the governance policy.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MODULE_REPO_ROOT = path.resolve(HERE, '..', '..');

function hasCanonicalSkillAssets(candidate) {
  return existsSync(path.join(candidate, '.agents', 'skills', 'registry'))
    && existsSync(path.join(candidate, '.agents', 'runtime', 'GOVERNANCE_BLOCK.md'))
    && existsSync(path.join(candidate, 'config', 'pandora-capability-fabric-v1.json'));
}

export function resolveRepoRoot(candidates = [process.cwd(), MODULE_REPO_ROOT]) {
  const roots = candidates.map((candidate) => path.resolve(candidate));
  const resolved = roots.find(hasCanonicalSkillAssets);
  if (!resolved) {
    throw Object.assign(new Error('Pandora canonical skill asset root is unavailable'), {
      code: 'pandora_skill_asset_root_unavailable',
    });
  }
  return resolved;
}

export const REPO_ROOT = resolveRepoRoot();
const REGISTRY_DIR = path.join(REPO_ROOT, '.agents', 'skills', 'registry');
const GOVERNANCE_BLOCK_PATH = path.join(REPO_ROOT, '.agents', 'runtime', 'GOVERNANCE_BLOCK.md');
const CAPABILITY_FABRIC_PATH = path.join(REPO_ROOT, 'config', 'pandora-capability-fabric-v1.json');

const ID_PATTERN = /^[a-z][a-z0-9-]{2,79}$/;
// Vocabularies are taken from the registry itself; the registry is the authority.
const RISKS = new Set(['read', 'reversible-write', 'sensitive-write', 'high-risk']);
const AUTONOMY = new Set([
  'autonomous',
  'autonomous-with-verification',
  'approval-before-side-effect',
  'fail-closed',
]);
const LIFECYCLE_PHASES = new Set(['all', 'focused-entry', 'horizontal-growth', 'enterprise', 'ecosystem']);
/** Risk tiers that may never proceed without an explicit approval gate. */
const APPROVAL_REQUIRED_RISKS = new Set(['sensitive-write', 'high-risk']);

const CAPABILITY_SKILL_MODES = Object.freeze(['discover', 'operate', 'verify']);

function capabilityFabric() {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(CAPABILITY_FABRIC_PATH, 'utf8'));
  } catch {
    throw new RegistryIntegrityError('capability fabric is unreadable');
  }
  if (
    !parsed
    || parsed.schemaVersion !== '1.0.0'
    || parsed.canonicalRepository !== 'besfeng23/pandoras-box'
    || parsed.principles?.catalogPresenceGrantsAuthority !== false
    || !Array.isArray(parsed.packs)
    || parsed.packs.length !== 48
  ) {
    throw new RegistryIntegrityError('capability fabric contract is invalid');
  }
  const capabilityCount = parsed.packs.reduce(
    (total, pack) => total + (Array.isArray(pack.capabilities) ? pack.capabilities.length : 0),
    0,
  );
  if (capabilityCount !== 377) {
    throw new RegistryIntegrityError('capability fabric denominator mismatch', capabilityCount);
  }
  return parsed;
}

function capabilitySkillDescription(pack, mode) {
  if (mode === 'discover') {
    return 'Discovers ' + pack.name + ' capabilities, provider readiness, scopes, and activation gates without granting execution authority.';
  }
  if (mode === 'operate') {
    return 'Operates ' + pack.name + ' through Pandora governed provider boundaries, preserving approvals, one-time execution, readback, and reconciliation.';
  }
  return 'Verifies ' + pack.name + ' outcomes against provider truth, tenant scope, evidence receipts, and the proof ladder.';
}

function capabilitySkillEntries() {
  const fabric = capabilityFabric();
  const out = [];
  const seen = new Set();
  for (const pack of fabric.packs) {
    if (
      !pack
      || typeof pack.id !== 'string'
      || !Array.isArray(pack.skillBlueprints)
      || pack.skillBlueprints.length !== 3
      || !Array.isArray(pack.capabilities)
      || pack.capabilities.length === 0
      || !Array.isArray(pack.providers)
    ) {
      throw new RegistryIntegrityError('capability pack skill contract is invalid', pack?.id);
    }
    for (let index = 0; index < CAPABILITY_SKILL_MODES.length; index += 1) {
      const mode = CAPABILITY_SKILL_MODES[index];
      const id = pack.skillBlueprints[index];
      if (typeof id !== 'string' || !ID_PATTERN.test(id) || seen.has(id)) {
        throw new RegistryIntegrityError('invalid or duplicate generated capability skill id', id);
      }
      seen.add(id);
      const sensitive = pack.riskFloor === 'sensitive'
        || ['owner_gate', 'privacy_gate', 'regulated_gate', 'provider_contract_required'].includes(pack.status);
      const risk = mode === 'operate'
        ? (sensitive ? 'sensitive-write' : 'reversible-write')
        : 'read';
      const autonomy = mode === 'operate'
        ? (sensitive ? 'approval-before-side-effect' : 'autonomous-with-verification')
        : mode === 'verify'
          ? 'autonomous-with-verification'
          : 'autonomous';
      const discoverId = pack.skillBlueprints[0];
      const depends_on = mode === 'discover'
        ? ['recovering-canonical-project-state']
        : mode === 'operate'
          ? [discoverId, 'planning-governed-actions']
          : [discoverId];
      const providerNames = pack.providers
        .map((provider) => provider?.provider)
        .filter((provider) => typeof provider === 'string' && provider.length > 0);
      out.push(Object.freeze({
        id,
        category: 'capability-fabric',
        lifecycle_phase: 'all',
        risk,
        autonomy,
        entrypoint: 'virtual:capability-fabric/' + pack.id + '/' + mode,
        depends_on: Object.freeze(depends_on),
        capabilities: Object.freeze([...pack.capabilities]),
        routingText: [
          capabilitySkillDescription(pack, mode),
          pack.id,
          pack.name,
          pack.status,
          ...pack.capabilities,
          ...providerNames,
        ].join(' '),
        generatedCapabilitySkill: true,
        capabilityPackId: pack.id,
        capabilityPackName: pack.name,
        capabilityPackStatus: pack.status,
        capabilitySkillMode: mode,
        providerNames: Object.freeze(providerNames),
      }));
    }
  }
  if (out.length !== 144) {
    throw new RegistryIntegrityError('generated capability skill denominator mismatch', out.length);
  }
  return Object.freeze(out);
}

function generatedCapabilitySkillBody(skill) {
  const description = capabilitySkillDescription(
    { name: skill.capabilityPackName },
    skill.capabilitySkillMode,
  );
  const providers = skill.providerNames.length > 0 ? skill.providerNames.join(', ') : 'provider discovery required';
  const capabilities = skill.capabilities.join(', ');
  const mode = skill.capabilitySkillMode;
  const workflow = mode === 'discover'
    ? [
        'Recover current Pandora Memory and exact project/provider context.',
        'Resolve the capability pack from the committed capability fabric and identify candidate providers.',
        'Read provider connection, scope, tenant, legal/privacy, and activation state without mutating anything.',
        'Classify each capability as active, installable, gated, or unavailable; never convert catalog presence into authority.',
        'Return the minimum next action and evidence required to activate missing capability safely.',
      ]
    : mode === 'operate'
      ? [
          'Recover current Pandora Memory and resolve the exact capability, tenant, provider, and target.',
          'Confirm the provider is active and authorized; stop on missing connection, scope, contract, privacy, regulatory, or owner gates.',
          'For reads, execute least-privilege bounded access. For mutations, use Pandora Runtime and Tool Gateway durable plan -> approval where required -> one-time claim -> execution.',
          'Read the provider back after the action. Treat an unknown outcome as reconciliation-required and never blind-retry.',
          'Record evidence and propose only sanitized verified learning; do not self-promote canonical Memory.',
        ]
      : [
          'Resolve the exact claimed outcome, target, provider identity, and proof stage.',
          'Read provider truth independently from the implementation claim and verify tenant/scope boundaries.',
          'Check the pack verification contract, persisted effects, expected negative paths, and rollback or reconciliation posture.',
          'Separate provider outcome from downstream response processing and durable finalization.',
          'Report PASS, FAIL, or BLOCKED with evidence; never elevate tested/deployed state to production-verified without proof.',
        ];
  return [
    '---',
    'name: ' + skill.id,
    'description: ' + JSON.stringify(description),
    '---',
    '',
    '# ' + skill.capabilityPackName + ' — ' + mode[0].toUpperCase() + mode.slice(1),
    '',
    '## Outcome',
    '',
    mode === 'discover'
      ? 'A truthful readiness map for ' + skill.capabilityPackName + ', including providers, gates, and exact next actions.'
      : mode === 'operate'
        ? 'A governed ' + skill.capabilityPackName + ' operation whose authority, provider outcome, verification, and reconciliation state are explicit.'
        : 'An evidence-backed verdict for a ' + skill.capabilityPackName + ' outcome with no proof-stage inflation.',
    '',
    '## Use when',
    '',
    '- The task concerns capability pack ' + skill.capabilityPackId + '.',
    '- Relevant capability classes include: ' + capabilities + '.',
    '- Candidate providers include: ' + providers + '.',
    '',
    '## Workflow',
    '',
    ...workflow.map((step, index) => String(index + 1) + '. ' + step),
    '',
    '## Proof required',
    '',
    '- Exact project, tenant, provider, target, and capability identity.',
    '- Provider readback or an explicit unavailable/gated result.',
    '- Evidence receipt for consequential outcomes.',
    '- Proof-stage status that distinguishes implemented, tested, deployed, and production-verified.',
    '',
    '## Stop conditions',
    '',
    '- Provider connection, scope, tenant authority, or target identity is missing or ambiguous.',
    '- The action would cross an owner, privacy, regulatory, spending, destructive, or provider-contract gate without explicit authority.',
    '- Provider outcome is ambiguous and reconciliation has not completed.',
    '- Verification evidence is stale, mismatched, or from a different source/head/tenant.',
    '',
    '## Outputs',
    '',
    '- ' + skill.capabilityPackId + '-capability-readiness',
    '- ' + skill.capabilityPackId + '-provider-evidence',
    '- ' + skill.capabilityPackId + '-verification-receipt',
    '',
    governanceBlock(),
    '',
  ].join('\n');
}


export class SkillsDisabledError extends Error {
  constructor() {
    // Fail closed: the caller must stop, not fall back to an ungoverned path.
    super('Pandora skills are disabled (PANDORA_SKILLS_ENABLED=false); no governed skill may execute and no ungoverned fallback is permitted');
    this.name = 'SkillsDisabledError';
    this.code = 'pandora_skills_disabled';
  }
}

export class RegistryIntegrityError extends Error {
  constructor(reason, detail) {
    super(`Pandora skill registry integrity failure: ${reason}`);
    this.name = 'RegistryIntegrityError';
    this.code = 'pandora_registry_invalid';
    this.reason = reason;
    if (detail !== undefined) this.detail = detail;
  }
}

/** The kill switch. Only the exact string "false" disables; anything else stays enabled. */
export function skillsEnabled(env = process.env) {
  return String(env.PANDORA_SKILLS_ENABLED ?? 'true').trim().toLowerCase() !== 'false';
}

export function governanceBlock() {
  return readFileSync(GOVERNANCE_BLOCK_PATH, 'utf8').trim();
}

/**
 * Deterministic discovery. Rejects duplicate ids, duplicate capability authority,
 * malformed metadata, missing dependencies, dependency cycles, and unknown skills.
 * Shards are read in sorted order so the result is stable across filesystems.
 */
export function loadRegistry({ registryDir = REGISTRY_DIR } = {}) {
  const shards = readdirSync(registryDir).filter((f) => f.endsWith('.json')).sort();
  if (shards.length === 0) throw new RegistryIntegrityError('no registry shards found');

  const skills = new Map();
  for (const shard of shards) {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(path.join(registryDir, shard), 'utf8'));
    } catch {
      throw new RegistryIntegrityError('malformed registry shard', shard);
    }
    if (!parsed || !Array.isArray(parsed.skills)) {
      throw new RegistryIntegrityError('registry shard has no skills array', shard);
    }
    for (const entry of parsed.skills) {
      validateEntry(entry, shard);
      if (skills.has(entry.id)) throw new RegistryIntegrityError('duplicate skill id', entry.id);
      skills.set(entry.id, Object.freeze({
        ...entry,
        depends_on: [...entry.depends_on],
        capabilities: [...entry.capabilities],
        // The skill's own description and "Use when" section are its trigger
        // surface; indexing them keeps routing deterministic without a model.
        routingText: readRoutingText(entry.entrypoint),
      }));
    }
  }

  // Synthetic capability-fabric skills belong only to the canonical registry.
  // Fixture/custom registries stay isolated so their own integrity failures are
  // not masked by dependencies from Pandora's canonical catalog.
  if (path.resolve(registryDir) === path.resolve(REGISTRY_DIR)) {
    for (const skill of capabilitySkillEntries()) {
      if (skills.has(skill.id)) throw new RegistryIntegrityError('duplicate generated skill id', skill.id);
      skills.set(skill.id, skill);
    }
  }

  for (const skill of skills.values()) {
    for (const dep of skill.depends_on) {
      if (!skills.has(dep)) throw new RegistryIntegrityError('missing dependency', `${skill.id} -> ${dep}`);
    }
  }
  assertAcyclic(skills);
  return Object.freeze({ skills, ids: Object.freeze([...skills.keys()].sort()) });
}

/** Extract the frontmatter description and the "Use when" bullets for routing. */
function readRoutingText(entrypoint) {
  let raw;
  try {
    raw = readFileSync(path.join(REPO_ROOT, entrypoint), 'utf8');
  } catch {
    throw new RegistryIntegrityError('entrypoint is not readable', entrypoint);
  }
  const front = /^---\n([\s\S]*?)\n---/.exec(raw);
  if (!front) throw new RegistryIntegrityError('entrypoint has no frontmatter', entrypoint);
  const description = /^description:\s*(.+)$/m.exec(front[1])?.[1]?.trim().replace(/^"|"$/g, '') ?? '';
  if (!description) throw new RegistryIntegrityError('entrypoint has no description', entrypoint);
  const useWhen = /##\s*Use when\n([\s\S]*?)(?:\n##\s|$)/.exec(raw)?.[1] ?? '';
  const outcome = /##\s*Outcome\n([\s\S]*?)(?:\n##\s|$)/.exec(raw)?.[1] ?? '';
  return [description, useWhen, outcome].join(' ');
}

function validateEntry(entry, shard) {
  if (!entry || typeof entry !== 'object') throw new RegistryIntegrityError('skill entry is not an object', shard);
  if (typeof entry.id !== 'string' || !ID_PATTERN.test(entry.id)) throw new RegistryIntegrityError('invalid skill id', entry.id ?? shard);
  if (typeof entry.entrypoint !== 'string' || !entry.entrypoint.endsWith('/SKILL.md')) throw new RegistryIntegrityError('invalid entrypoint', entry.id);
  if (!RISKS.has(entry.risk)) throw new RegistryIntegrityError('invalid risk', entry.id);
  if (!AUTONOMY.has(entry.autonomy)) throw new RegistryIntegrityError('invalid autonomy', entry.id);
  if (entry.lifecycle_phase !== undefined && !LIFECYCLE_PHASES.has(entry.lifecycle_phase)) {
    throw new RegistryIntegrityError('invalid lifecycle_phase', entry.id);
  }
  // A skill that can cause a sensitive or irreversible side effect must not be
  // marked plainly autonomous; that combination would let routing imply authority.
  if (APPROVAL_REQUIRED_RISKS.has(entry.risk) && entry.autonomy === 'autonomous') {
    throw new RegistryIntegrityError('sensitive or high-risk skill marked autonomous', entry.id);
  }
  if (!Array.isArray(entry.depends_on) || entry.depends_on.some((d) => typeof d !== 'string')) throw new RegistryIntegrityError('invalid depends_on', entry.id);
  if (!Array.isArray(entry.capabilities) || entry.capabilities.length === 0 || entry.capabilities.some((c) => typeof c !== 'string')) {
    throw new RegistryIntegrityError('invalid capabilities', entry.id);
  }
  if (entry.depends_on.includes(entry.id)) throw new RegistryIntegrityError('self dependency', entry.id);
}

function assertAcyclic(skills) {
  const WHITE = 0, GREY = 1, BLACK = 2;
  const colour = new Map([...skills.keys()].map((id) => [id, WHITE]));
  const visit = (id, trail) => {
    const state = colour.get(id);
    if (state === GREY) throw new RegistryIntegrityError('dependency cycle', [...trail, id].join(' -> '));
    if (state === BLACK) return;
    colour.set(id, GREY);
    for (const dep of skills.get(id).depends_on) visit(dep, [...trail, id]);
    colour.set(id, BLACK);
  };
  for (const id of [...skills.keys()].sort()) visit(id, []);
}

/** Resolve a skill plus its full dependency closure, deterministically ordered. */
export function dependencyClosure(registry, ids) {
  const out = new Set();
  const walk = (id) => {
    if (!registry.skills.has(id)) throw new RegistryIntegrityError('unknown skill', id);
    if (out.has(id)) return;
    out.add(id);
    for (const dep of registry.skills.get(id).depends_on) walk(dep);
  };
  for (const id of ids) walk(id);
  return [...out].sort();
}

const STOP = new Set(('the a an and or of to in for when is are be with that this it as on at by from use used using ' +
  'my our your we i need want should must can could would please help me now current currently').split(' '));

function terms(text) {
  return new Set(String(text).toLowerCase().match(/[a-z]{3,}/g)?.filter((w) => !STOP.has(w)) ?? []);
}

/**
 * Deterministic routing. Scores each skill by overlap between the intent and the
 * skill's identity (id, category, capabilities) and its trigger surface
 * (frontmatter description, "Use when", "Outcome"). Ties break on id, so the
 * result is reproducible across runs and filesystems.
 *
 * Two distinct outputs, deliberately not conflated:
 *   `selected` — the smallest sufficient set to load for this intent.
 *   `closure`  — the transitive prerequisites those skills declare. These must be
 *                satisfiable, but are not all loaded into context; closure depth is
 *                a property of the registry's dependency graph, not of routing.
 */
export function route(intent, { registry = loadRegistry(), limit = 5, env = process.env } = {}) {
  if (!skillsEnabled(env)) throw new SkillsDisabledError();
  if (typeof intent !== 'string' || intent.trim() === '') throw new RegistryIntegrityError('empty intent');

  const wanted = terms(intent);
  const scored = [];
  for (const skill of registry.skills.values()) {
    const identity = terms([skill.id.replace(/-/g, ' '), skill.category ?? '', skill.capabilities.join(' ')].join(' '));
    const trigger = terms(skill.routingText);
    let score = 0;
    for (const term of wanted) {
      if (identity.has(term)) score += 2; // name/category match is the strongest signal
      else if (trigger.has(term)) score += 1; // description / "use when" match
    }
    if (score > 0) {
      scored.push({
        id: skill.id,
        score,
        generatedCapabilitySkill: skill.generatedCapabilitySkill === true,
      });
    }
  }
  // Core workflow skills win score ties so broad provider mentions cannot let
  // virtual capability packs crowd out canonical planning/deploy/verification
  // skills. A generated skill with a stronger score still wins normally.
  scored.sort((a, b) =>
    (b.score - a.score)
    || (Number(a.generatedCapabilitySkill) - Number(b.generatedCapabilitySkill))
    || a.id.localeCompare(b.id)
  );

  const selected = scored.slice(0, limit).map((s) => s.id);
  const closure = selected.length > 0 ? dependencyClosure(registry, selected) : [];
  return Object.freeze({
    intent,
    selected: Object.freeze(selected),
    closure: Object.freeze(closure),
    // Routing is advisory only. Mutation authority never comes from selection.
    mutationAuthority: 'pandora-runtime-tool-gateway',
    grantsMutation: false,
    // Surfaced so a caller cannot mistake selection for permission.
    approvalRequired: Object.freeze(closure.filter((id) => APPROVAL_REQUIRED_RISKS.has(registry.skills.get(id).risk))),
  });
}

/** Load a skill's entrypoint, refusing unknown skills and honouring the kill switch. */
export function loadSkill(id, { registry = loadRegistry(), env = process.env } = {}) {
  if (!skillsEnabled(env)) throw new SkillsDisabledError();
  const skill = registry.skills.get(id);
  if (!skill) throw new RegistryIntegrityError('unknown skill', id);
  const body = skill.generatedCapabilitySkill
    ? generatedCapabilitySkillBody(skill)
    : readFileSync(path.join(REPO_ROOT, skill.entrypoint), 'utf8');
  return Object.freeze({ ...skill, body, governanceEmbedded: body.includes('## Pandora governance contract (canonical, embedded)') });
}
