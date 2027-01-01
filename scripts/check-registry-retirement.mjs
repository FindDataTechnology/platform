#!/usr/bin/env node
// ── Registry retirement ledger gate (openspec: registry-retirement-recon 1.2 / 1.3) ──
//
// Why this exists: ADR-0007 D4 plans to retire fd-mcp-registry face by face, and
// blueprint O4's test is "every capability has a plugin equivalent, so retirement
// loses no customer-facing capability". Nothing in the repo could answer "which
// face may go first, and is it allowed to go yet" — the 2026-12-11 recon found the
// faces differ by two orders of magnitude in live traffic (3306 vs 0 per 24h), and
// the one already-built "audit" plugin records plugin-host install events, not the
// registry's MCP call audit. A ledger that only humans read would drift back to
// whatever the last author remembered; so the ledger carries a machine block and
// this gate re-derives five properties from it:
//
//   1. completeness   — six faces, five non-empty fields each, named when missing
//   2. order          — catalog read first, mcp-gateway last, pilot never "done"
//   3. gates          — a face may be `retired` only with all six gate items
//   4. freshness      — a fact older than 7 days must be re-measured first
//   5. no orphans     — every route module is attributed or explicitly listed
//
// Conventions follow scripts/README-gates.md: rc 0 clean / 1 violation / 2 cannot
// judge (missing file, unparseable block, 0 faces scanned is NOT a pass), and the
// closing `[scan] ...` line self-reports what was actually inspected.
//
// The machine block is the single source; the human table is cross-checked against
// it, so deleting a row from either place is red (that is the 1.3 acceptance).
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isEntrypoint } from './lib/entrypoint.mjs';

export const LEDGER_PATH = 'docs/registry-retirement-ledger.md';
export const SCHEMA = 'registry-retirement-ledger/v2';
export const FRESHNESS_DAYS = 7;
// collected_at is date-only (UTC midnight); tolerate at most one day of
// timezone skew before calling a date "in the future".
export const FUTURE_SKEW_DAYS = 1;
export const MIN_ROUTES = 30;

// v2 (2026-12-24): the user decided a whole-stack decommission instead of the
// face-by-face D6 walk (no 7-day observation window). These gates still must be
// true for a `decommissioned` face; the rest may be false only with a written
// waiver in face.gates_waived.
export const DECOMMISSION_REQUIRED_GATES = [
  'consumers_cleared',
  'data_export',
  'rollback',
  'capability_probe',
];
export const DECOMMISSION_EVIDENCE_KEYS = [
  'cutover_probe',
  'consumers_scan',
  'mongo_export',
  'mongo_sha256',
  'restore_drill',
  'rollback_anchor',
];

// Evidence values must be checkable, not just present: P8 ("数据可恢复性已闭环")
// rests on the dump's real sha256 and a restore drill that says 0 failed. A
// placeholder ("abc", "done") satisfied isFilled() while proving nothing, and
// base_teardown could cite a DIFFERENT dump than the one decommission recorded.
export const MONGO_SHA256_RE = /^[0-9a-f]{64}$/;
// "0 failed" / "0 document(s) failed" / "0 failures" — but not "10 failed".
export const RESTORE_ZERO_FAILED_RE = /(?:^|[^\d])0\s*(?:documents?\s*|document\(s\)\s*)?(?:failed|failures?)\b/i;

// The six faces of design D2. audit_ledger is rank 0 = pilot, not "face 1".
export const REQUIRED_FACES = [
  'audit_ledger',
  'catalog_read',
  'a2a_discovery',
  'quota_mgmt',
  'egress_auth',
  'mcp_gateway',
];

// D6's six gate items, in D6 order.
export const GATE_KEYS = [
  'equivalence',
  'consumers_cleared',
  'seven_day_zero',
  'data_export',
  'rollback',
  'capability_probe',
];

export const GATE_LABELS = {
  equivalence: '插件等价物验收 / 零使用证明归档',
  consumers_cleared: '消费方引用扫描为 0',
  seven_day_zero: '连续 7 天非探针调用为 0',
  data_export: '数据导出与恢复演练完成',
  rollback: '回滚镜像 tag 与步骤已记录',
  capability_probe: '能力面不减的验收探针通过',
};

export const STATUSES = new Set([
  'pilot', // audit-ledger only: plugin form落, 等价待核
  'active',
  'pending',
  'blocked',
  'zero_use_removal',
  'retired',
  'decommissioned', // v2: 随宿主整栈下线（decommission 块必须 completed；假闸门要 gates_waived 理由）
]);

const CLOSED = new Set(['retired', 'zero_use_removal', 'decommissioned']);

// ── parsing ────────────────────────────────────────────────────────────────

// The machine block is fenced with an info string, not a bare ``` — a plain
// ```json block elsewhere in the doc (e.g. a command sample) must not be mistaken
// for the ledger.
export function extractLedgerJson(markdown) {
  const lines = String(markdown).split(/\r?\n/);
  const start = lines.findIndex((line) => /^```json\s+registry-retirement-ledger\s*$/.test(line.trim()));
  if (start === -1) {
    return { json: null, error: 'machine block "```json registry-retirement-ledger" not found' };
  }
  const body = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '```') {
      try {
        return { json: JSON.parse(body.join('\n')), error: null };
      } catch (e) {
        return { json: null, error: `machine block is not valid JSON: ${e.message}` };
      }
    }
    body.push(lines[i]);
  }
  return { json: null, error: 'machine block is not closed' };
}

// The human table's second column is the face id; reading only that cell keeps
// prose in other columns (which may quote route paths in backticks) from being
// mistaken for face ids.
export function parseFaceTable(markdown) {
  const lines = String(markdown).split(/\r?\n/);
  const header = lines.findIndex((line) => /^##\s/.test(line) && line.includes('六面台账'));
  if (header === -1) return { rows: [], error: 'section "## … 六面台账" not found' };
  const rows = [];
  let statusCol = -1;
  for (let i = header + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^##\s/.test(line)) break;
    if (!line.trim().startsWith('|')) continue;
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
    if (cells.length < 2) continue;
    if (/^:?-{2,}:?$/.test(cells[0].replace(/\s/g, ''))) continue; // separator row
    if (cells[0] === '顺位') {
      statusCol = cells.findIndex((cell) => cell.includes('状态'));
      continue; // header row
    }
    const id = (cells[1].match(/^`([a-z][a-z0-9_]*)`$/) || [])[1] || null;
    const status = statusCol >= 0 ? cells[statusCol] ?? null : null;
    rows.push({ rank: cells[0], id, name: cells[1], status });
  }
  return { rows, error: null };
}

function rankOf(label) {
  const text = String(label ?? '').trim();
  if (text === '试点' || text === 'P' || text === 'pilot') return 0;
  const n = Number(text);
  return Number.isInteger(n) ? n : null;
}

// ── validation ─────────────────────────────────────────────────────────────

// A placeholder container ({} / [] / object of empty strings) proves nothing,
// so "filled" means a non-blank scalar or a container that itself holds one.
const isFilled = (value) => {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.some((entry) => isFilled(entry));
  if (typeof value === 'object') return Object.values(value).some((entry) => isFilled(entry));
  return true;
};

function daysBetween(later, earlier) {
  return (later.getTime() - earlier.getTime()) / 86_400_000;
}

function parseDate(value) {
  if (!isFilled(value)) return null;
  const date = new Date(`${String(value).slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Pure validation of a ledger model. Returns every violation it can name —
 * one error is not more true than ten, and a retiree wants the whole list.
 */
export function validateLedger(model, { now = new Date() } = {}) {
  const errors = [];
  const fail = (code, message, extra = {}) => errors.push({ code, message, ...extra });

  if (!model || typeof model !== 'object') {
    fail('E_MODEL', 'ledger model is not an object');
    return { errors, stats: { faces: 0, routes: 0, facts: 0 } };
  }

  const facts = Array.isArray(model.facts) ? model.facts : [];
  const faces = Array.isArray(model.faces) ? model.faces : [];
  const routes = Array.isArray(model.routes) ? model.routes : [];
  const unattributed = Array.isArray(model.unattributed) ? model.unattributed : [];

  if (model.schema !== SCHEMA) {
    fail('E_SCHEMA', `schema must be "${SCHEMA}", got "${model.schema}"`);
  }

  // 1. facts must be re-runnable: command + window + collection date + source.
  const factById = new Map();
  for (const fact of facts) {
    const id = fact?.id ?? '(no id)';
    if (factById.has(id)) fail('E_FACT_DUPLICATE', `fact ${id} appears twice`, { fact: id });
    factById.set(id, fact);
    for (const key of ['claim', 'command', 'window', 'collected_at', 'source']) {
      if (!isFilled(fact?.[key])) {
        fail('E_FACT_UNTRACEABLE', `fact ${id} has no ${key}`, { fact: id });
      }
    }
    const collected = parseDate(fact?.collected_at);
    if (!collected && isFilled(fact?.collected_at)) {
      fail('E_FACT_UNTRACEABLE', `fact ${id} collected_at "${fact.collected_at}" is not a date`, {
        fact: id,
      });
    }
    // 4. freshness: a measurement older than 7 days must be re-run before it can
    // decide a retirement (spec: 过期事实触发重测). A date far in the future is
    // just as untrustworthy: its negative age would never trip E_STALE_FACT, so
    // a fat-fingered year would look "fresh" indefinitely. A one-day skew is
    // tolerated because collected_at is date-only (UTC midnight) and `now` may
    // sit in any timezone.
    if (collected) {
      const age = daysBetween(now, collected);
      if (age > FRESHNESS_DAYS) {
        fail(
          'E_STALE_FACT',
          `fact ${id} is ${Math.floor(age)} days old (> ${FRESHNESS_DAYS}); re-run ${JSON.stringify(
            fact.command,
          )} and bump collected_at before retiring anything`,
          { fact: id },
        );
      } else if (-age > FUTURE_SKEW_DAYS) {
        fail(
          'E_FACT_FUTURE',
          `fact ${id} collected_at ${fact.collected_at} is ${Math.floor(-age)} days in the future (now ${now
            .toISOString()
            .slice(0, 10)}); fix the date before relying on it`,
          { fact: id },
        );
      }
    }
  }

  // 2. faces: presence, five non-empty fields, status vocabulary.
  const faceById = new Map();
  for (const face of faces) {
    const id = face?.id ?? '(no id)';
    if (faceById.has(id)) fail('E_FACE_DUPLICATE', `face ${id} appears twice`, { face: id });
    faceById.set(id, face);
  }
  for (const id of REQUIRED_FACES) {
    if (!faceById.has(id)) fail('E_FACE_MISSING', `face not in ledger: ${id}`, { face: id });
  }
  for (const face of faces) {
    const id = face?.id ?? '(no id)';
    if (!REQUIRED_FACES.includes(id)) fail('E_FACE_UNKNOWN', `face ${id} is not one of the six`, { face: id });
    if (!isFilled(face?.name)) fail('E_FIELD_EMPTY', `face ${id}: name empty`, { face: id, field: 'name' });
    if (rankOf(face?.rank) === null) fail('E_FIELD_EMPTY', `face ${id}: rank empty`, { face: id, field: 'rank' });
    if (!STATUSES.has(face?.status)) {
      fail('E_STATUS_UNKNOWN', `face ${id}: status "${face?.status}" not in vocabulary`, { face: id, field: 'status' });
    }
    // live count: value 0 is a fact (quota is 0/24h), so presence — not truthiness — is tested.
    const live = face?.live_count ?? {};
    if (!Number.isFinite(live.value)) fail('E_FIELD_EMPTY', `face ${id}: live_count.value empty`, { face: id, field: 'live_count.value' });
    if (!isFilled(live.window)) fail('E_FIELD_EMPTY', `face ${id}: live_count.window empty`, { face: id, field: 'live_count.window' });
    if (!isFilled(live.command)) fail('E_FIELD_EMPTY', `face ${id}: live_count.command empty`, { face: id, field: 'live_count.command' });
    const consumers = face?.consumers ?? {};
    if (!Number.isFinite(consumers.count)) fail('E_FIELD_EMPTY', `face ${id}: consumers.count empty`, { face: id, field: 'consumers.count' });
    if (!Array.isArray(consumers.locations) || consumers.locations.length === 0) {
      fail('E_FIELD_EMPTY', `face ${id}: consumers.locations empty`, { face: id, field: 'consumers.locations' });
    }
    const equivalence = face?.equivalence ?? {};
    if (!isFilled(equivalence.form)) fail('E_FIELD_EMPTY', `face ${id}: equivalence.form empty`, { face: id, field: 'equivalence.form' });
    if (!isFilled(equivalence.detail)) fail('E_FIELD_EMPTY', `face ${id}: equivalence.detail empty`, { face: id, field: 'equivalence.detail' });

    for (const ref of face?.facts ?? []) {
      if (!factById.has(ref)) fail('E_FACT_UNKNOWN', `face ${id} cites unknown fact ${ref}`, { face: id, fact: ref });
    }

    // gates: every face carries all six keys; a closed face needs them true.
    const gates = face?.gates ?? {};
    for (const key of GATE_KEYS) {
      if (typeof gates[key] !== 'boolean') {
        fail('E_GATE_MISSING', `face ${id}: gate "${key}" not recorded`, { face: id, field: key });
      }
    }
    if (face?.status === 'decommissioned') {
      // v2: whole-stack decommission. The top-level block must be completed, the
      // four non-waivable gates must be true, and every false gate needs a reason.
      const declared = model.decommission ?? {};
      if (declared.status !== 'completed') {
        fail(
          'E_DECOMMISSION',
          `face ${id} is decommissioned but top-level decommission.status is "${declared.status ?? '(missing)'}" (must be "completed")`,
          { face: id },
        );
      }
      const waivers = Array.isArray(face.gates_waived) ? face.gates_waived : [];
      const waived = new Map(waivers.map((w) => [w?.gate, w?.reason]));
      for (const key of GATE_KEYS) {
        if (gates[key] === true) continue;
        if (DECOMMISSION_REQUIRED_GATES.includes(key)) {
          fail(
            'E_DECOMMISSION',
            `face ${id} is decommissioned but required gate "${key}" (${GATE_LABELS[key]}) is not true`,
            { face: id, field: key },
          );
        } else if (!isFilled(waived.get(key))) {
          fail(
            'E_DECOMMISSION_UNWAIVED',
            `face ${id} gate "${key}" is false and has no gates_waived reason`,
            { face: id, field: key },
          );
        }
      }
    } else if (CLOSED.has(face?.status)) {
      const missing = GATE_KEYS.filter((key) => gates[key] !== true);
      if (missing.length) {
        fail(
          'E_GATE_MISSING',
          `face ${id} is ${face.status} but ${missing.length} gate item(s) missing: ${missing
            .map((key) => `${key} (${GATE_LABELS[key]})`)
            .join('; ')}`,
          { face: id, fields: missing },
        );
      }
    }

    // 零使用三证，缺一不可（D4）.
    if (face?.status === 'zero_use_removal') {
      const proofs = face?.zero_use ?? {};
      const missing = ['internal_timers_audited', 'seven_day_zero', 'consumers_zero'].filter(
        (key) => proofs[key] !== true,
      );
      if (missing.length) {
        fail('E_ZERO_USE_THIN', `face ${id} claims zero-use removal with missing proof: ${missing.join(', ')}`, {
          face: id,
          fields: missing,
        });
      }
    }

    // inline 执行面：quota 的管理 API 可以零使用移除，执行面不得随宿主消失（D4/F8）.
    if (CLOSED.has(face?.status) && face?.execution_face) {
      const exec = face.execution_face;
      const carried = exec.migrated === true || exec.zero_use_proven === true;
      if (!carried) {
        // v2: a whole-stack decommission may drop the execution face, but only
        // if the gap is written down explicitly (gap_recorded) — never silently.
        const gapAllowed = face.status === 'decommissioned' && exec.gap_recorded === true;
        if (!gapAllowed) {
          fail(
            'E_INLINE_EXECUTION',
            `face ${id} is ${face.status} but its inline execution face (${exec.name ?? 'unnamed'}) is neither migrated nor proven zero-use${
              face.status === 'decommissioned' ? ' (set execution_face.gap_recorded=true if the gap is recorded)' : ''
            }`,
            { face: id },
          );
        }
      }
    }
  }

  // 3. order: pilot 0, catalog 1, gateway last, ranks distinct.
  const audit = faceById.get('audit_ledger');
  if (audit) {
    // audit-ledger 形态试点 ≠ 调用审计等价物（F6 / spec）。
    if (audit.status === 'retired' || audit.status === 'zero_use_removal') {
      fail(
        'E_AUDIT_NOT_EQUIVALENT',
        'audit_ledger cannot be retired/zero-use: its subject is plugin-host install/enable events, not registry MCP call audit (registry/audit/)',
        { face: 'audit_ledger' },
      );
    }
    if (audit.equivalence?.form === 'plugin') {
      fail(
        'E_AUDIT_NOT_EQUIVALENT',
        'audit_ledger equivalence.form must stay "form_only" until its acceptance covers registry MCP call audit',
        { face: 'audit_ledger' },
      );
    }
    if (rankOf(audit.rank) !== 0) {
      fail('E_RANK_ORDER', 'audit_ledger is the pilot row (rank 0), not a retiree in the queue', { face: 'audit_ledger' });
    }
  }
  const ranked = faces.filter((face) => rankOf(face?.rank) !== null && rankOf(face?.rank) > 0);
  const seenRanks = new Map();
  for (const face of ranked) {
    const rank = rankOf(face.rank);
    if (seenRanks.has(rank)) {
      fail('E_RANK_ORDER', `rank ${rank} used by both ${seenRanks.get(rank)} and ${face.id}`, { face: face.id });
    }
    seenRanks.set(rank, face.id);
  }
  const catalog = faceById.get('catalog_read');
  if (catalog && rankOf(catalog.rank) !== null) {
    const lowest = Math.min(...ranked.map((face) => rankOf(face.rank)));
    if (rankOf(catalog.rank) !== lowest) {
      fail('E_RANK_ORDER', `catalog_read must retire first (rank ${lowest}), has rank ${catalog.rank}`, {
        face: 'catalog_read',
      });
    }
  }
  const gateway = faceById.get('mcp_gateway');
  if (gateway && rankOf(gateway.rank) !== null) {
    const highest = Math.max(...ranked.map((face) => rankOf(face.rank)));
    if (rankOf(gateway.rank) !== highest) {
      fail('E_RANK_ORDER', `mcp_gateway must retire last (rank ${highest}), has rank ${gateway.rank}`, {
        face: 'mcp_gateway',
      });
    }
  }

  // 5. route attribution: every module named once, no orphan face.
  // `routes` are the attributed ones; `unattributed` are the ones the change
  // refuses to silently drop. The inventory test is on the union: 30+ modules
  // must be accounted for, whether owned or explicitly disowned.
  const inventory = routes.length + unattributed.length;
  if (inventory < MIN_ROUTES) {
    fail(
      'E_ROUTE_COUNT',
      `only ${inventory} route modules recorded (${routes.length} attributed + ${unattributed.length} unattributed, < ${MIN_ROUTES}): inventory is incomplete`,
    );
  }
  const seenModules = new Map();
  const unattributedModules = new Set();
  for (const entry of unattributed) {
    const module = entry?.module ?? '(no module)';
    if (!isFilled(module)) fail('E_ROUTE_ORPHAN', 'unattributed entry without module');
    if (!isFilled(entry?.reason)) fail('E_ROUTE_ORPHAN', `unattributed ${module}: no reason`, { module });
    if (unattributedModules.has(module)) fail('E_ROUTE_DUPLICATE', `unattributed ${module} listed twice`, { module });
    unattributedModules.add(module);
    seenModules.set(module, (seenModules.get(module) ?? 0) + 1);
  }
  for (const entry of routes) {
    const module = entry?.module ?? '(no module)';
    seenModules.set(module, (seenModules.get(module) ?? 0) + 1);
    if (!isFilled(module)) {
      fail('E_ROUTE_ORPHAN', 'route entry without module');
      continue;
    }
    if (!faceById.has(entry?.face)) {
      fail(
        'E_ROUTE_ORPHAN',
        `route ${module} points at unknown face "${entry?.face}"; attribute it or list it under unattributed`,
        { module, face: entry?.face },
      );
    }
  }
  for (const [module, count] of seenModules) {
    if (count > 1) fail('E_ROUTE_DUPLICATE', `route module ${module} listed ${count} times`, { module });
  }

  // 5.5 decommission block (v2): a completed whole-stack decommission must carry
  // evidence — probes, consumer scan, export + sha256, restore drill, rollback anchor.
  const decommission = model.decommission;
  if (decommission !== undefined) {
    if (!decommission || typeof decommission !== 'object') {
      fail('E_DECOMMISSION', 'decommission block is not an object');
    } else {
      if (!['none', 'in_progress', 'completed'].includes(decommission.status)) {
        fail('E_DECOMMISSION', `decommission.status must be none|in_progress|completed, got "${decommission.status}"`);
      }
      if (decommission.status === 'completed') {
        for (const key of ['decided_at', 'summary', 'successor']) {
          if (!isFilled(decommission[key])) {
            fail('E_DECOMMISSION', `decommission.completed has no ${key}`);
          }
        }
        if (!parseDate(decommission.decided_at) && isFilled(decommission.decided_at)) {
          fail('E_DECOMMISSION', `decommission.decided_at "${decommission.decided_at}" is not a date`);
        }
        const evidence = decommission.evidence ?? {};
        for (const key of DECOMMISSION_EVIDENCE_KEYS) {
          const value = evidence[key];
          // 占位容器（{} / []）或空串都不算证据：每个证据键必须是可读的文字引用。
          if (typeof value !== 'string' || value.trim() === '') {
            fail(
              'E_DECOMMISSION_EVIDENCE',
              `decommission.evidence.${key} must be a non-empty string, got ${JSON.stringify(value)}`,
              { field: key },
            );
          }
        }
        // 占位值不算证据：sha256 必须真的是 64 位小写 hex，restore 演练必须写明 0 failed。
        if (isFilled(evidence.mongo_sha256) && !MONGO_SHA256_RE.test(String(evidence.mongo_sha256))) {
          fail(
            'E_DECOMMISSION_EVIDENCE',
            `decommission.evidence.mongo_sha256 is not a sha256 (64 lowercase hex): ${JSON.stringify(evidence.mongo_sha256)}`,
            { field: 'mongo_sha256' },
          );
        }
        if (isFilled(evidence.restore_drill) && !RESTORE_ZERO_FAILED_RE.test(String(evidence.restore_drill))) {
          fail(
            'E_DECOMMISSION_EVIDENCE',
            `decommission.evidence.restore_drill does not record a restore with 0 failed: ${JSON.stringify(evidence.restore_drill)}`,
            { field: 'restore_drill' },
          );
        }
        // A completed whole-stack decommission cannot leave a face open: every
        // face must be closed (in the v2 closeout ledger all six are decommissioned).
        const stillOpen = faces
          .filter((face) => !CLOSED.has(face?.status))
          .map((face) => face?.id ?? '(no id)');
        if (stillOpen.length) {
          fail(
            'E_DECOMMISSION',
            `decommission.status is "completed" but ${stillOpen.length} face(s) are still open: ${stillOpen.join(', ')}`,
            { faces: stillOpen },
          );
        }
      }
    }
  }

  // 6. base teardown: no face left behind, and the data must be recoverable first.
  const teardown = model.base_teardown ?? {};
  const openFaces = faces.filter((face) => !CLOSED.has(face?.status)).map((face) => face.id);
  if (teardown.decision === 'allowed') {
    if (model.decommission?.status !== 'completed') {
      fail(
        'E_BASE_TEARDOWN',
        `base teardown allowed without a completed decommission block (got "${model.decommission?.status ?? '(missing)'}")`,
      );
    }
    if (openFaces.length) {
      fail(
        'E_BASE_TEARDOWN',
        `base teardown allowed while ${openFaces.length} face(s) still open: ${openFaces.join(', ')}`,
        { faces: openFaces },
      );
    }
    const evidence = teardown.evidence ?? {};
    for (const key of ['mongo_export', 'mongo_sha256', 'restore_drill']) {
      if (!isFilled(evidence[key])) {
        fail('E_BASE_TEARDOWN', `base teardown allowed without ${key} evidence`, { field: key });
      }
    }
    if (isFilled(evidence.mongo_sha256) && !MONGO_SHA256_RE.test(String(evidence.mongo_sha256))) {
      fail(
        'E_BASE_TEARDOWN',
        `base teardown mongo_sha256 is not a sha256 (64 lowercase hex): ${JSON.stringify(evidence.mongo_sha256)}`,
        { field: 'mongo_sha256' },
      );
    }
    if (isFilled(evidence.restore_drill) && !RESTORE_ZERO_FAILED_RE.test(String(evidence.restore_drill))) {
      fail(
        'E_BASE_TEARDOWN',
        `base teardown restore_drill does not record a restore with 0 failed: ${JSON.stringify(evidence.restore_drill)}`,
        { field: 'restore_drill' },
      );
    }
    // 三证必须指向同一份 dump：拆底座的 sha256 必须与 decommission 记录的一致。
    const decomSha = model.decommission?.evidence?.mongo_sha256;
    if (isFilled(evidence.mongo_sha256) && isFilled(decomSha) && evidence.mongo_sha256 !== decomSha) {
      fail(
        'E_BASE_TEARDOWN',
        `base teardown mongo_sha256 (${evidence.mongo_sha256}) ≠ decommission.evidence.mongo_sha256 (${decomSha}): the teardown proof must cite the same dump`,
        { field: 'mongo_sha256' },
      );
    }
  } else if (teardown.decision !== 'hold') {
    fail('E_BASE_TEARDOWN', `base_teardown.decision must be "hold" or "allowed", got "${teardown.decision}"`);
  }

  return {
    errors,
    stats: { faces: faces.length, routes: routes.length, facts: facts.length },
  };
}

// Table ↔ machine block drift. Either side losing a row is the 1.3 acceptance;
// rank or status drift between the human table and the machine block is red too.
export function checkTableConsistency(model, markdown) {
  const errors = [];
  const { rows, error } = parseFaceTable(markdown);
  if (error) return [{ code: 'E_TABLE_MISSING', message: error }];
  const faces = Array.isArray(model?.faces) ? model.faces : [];
  const tableIds = new Map();
  for (const row of rows) {
    if (!row.id) {
      errors.push({
        code: 'E_TABLE_ROW',
        message: `table row "${row.rank} | ${row.name}" has no face id in the second column`,
      });
      continue;
    }
    if (tableIds.has(row.id)) errors.push({ code: 'E_TABLE_ROW', message: `table lists ${row.id} twice`, face: row.id });
    tableIds.set(row.id, row);
  }
  for (const face of faces) {
    const row = tableIds.get(face.id);
    if (!row) {
      errors.push({
        code: 'E_TABLE_ROW_MISSING',
        message: `face ${face.id} is in the machine block but has no row in the 六面台账 table`,
        face: face.id,
      });
      continue;
    }
    if (rankOf(row.rank) !== rankOf(face.rank)) {
      errors.push({
        code: 'E_TABLE_RANK',
        message: `face ${face.id}: table rank "${row.rank}" ≠ machine rank ${face.rank}`,
        face: face.id,
      });
    }
    if (row.status !== null && row.status !== face.status) {
      errors.push({
        code: 'E_TABLE_STATUS',
        message: `face ${face.id}: table status "${row.status}" ≠ machine status "${face.status}"`,
        face: face.id,
      });
    }
  }
  for (const id of tableIds.keys()) {
    if (!faces.some((face) => face.id === id)) {
      errors.push({ code: 'E_TABLE_ROW_UNKNOWN', message: `table row ${id} has no machine entry`, face: id });
    }
  }
  return errors;
}

export function checkLedgerText(markdown, { now = new Date() } = {}) {
  const { json, error } = extractLedgerJson(markdown);
  if (error) return { errors: [{ code: 'E_PARSE', message: error }], stats: { faces: 0, routes: 0, facts: 0 } };
  const { errors, stats } = validateLedger(json, { now });
  errors.push(...checkTableConsistency(json, markdown));
  return { errors, stats };
}

// ── self-test fixture ──────────────────────────────────────────────────────

const FIXTURE_DAY = '2026-12-11';

export function buildFixture() {
  const facts = ['F1', 'F2', 'F3'].map((id) => ({
    id,
    claim: `fixture fact ${id}`,
    command: `echo ${id}`,
    window: '24h',
    collected_at: FIXTURE_DAY,
    source: 'fixture',
  }));
  const face = (id, name, rank, status, extra = {}) => ({
    id,
    name,
    rank,
    status,
    live_count: { value: 0, window: '24h', command: 'echo 0' },
    consumers: { count: 0, locations: ['fixture'] },
    equivalence: { form: status === 'pilot' ? 'form_only' : 'negative', detail: 'fixture evidence' },
    facts: ['F1'],
    gates: Object.fromEntries(GATE_KEYS.map((key) => [key, false])),
    ...extra,
  });
  const faces = [
    face('audit_ledger', 'audit-ledger（试点）', 0, 'pilot'),
    face('catalog_read', '目录读面', 1, 'pending'),
    face('a2a_discovery', 'a2a-discovery', 2, 'pending'),
    face('quota_mgmt', 'quota 管理面', 3, 'pending', {
      execution_face: { name: 'auth-server /validate inline', host: 'auth-server', migrated: false, zero_use_proven: false },
    }),
    face('egress_auth', 'egress-auth', 4, 'blocked'),
    face('mcp_gateway', 'mcp-gateway', 5, 'active'),
  ];
  const routes = Array.from({ length: MIN_ROUTES }, (_, i) => ({
    module: `module_${i}_routes.py`,
    face: i % 2 === 0 ? 'catalog_read' : 'mcp_gateway',
  }));
  return {
    schema: SCHEMA,
    collected_at: FIXTURE_DAY,
    facts,
    faces,
    routes,
    unattributed: [],
    base_teardown: { decision: 'hold', evidence: {} },
  };
}

function selfTest() {
  const now = new Date(`${FIXTURE_DAY}T00:00:00Z`);
  const clone = (model) => JSON.parse(JSON.stringify(model));
  const run = (model) => validateLedger(model, { now }).errors.map((e) => e.code);

  const checks = [];
  const clean = buildFixture();
  checks.push(['valid fixture -> no errors', run(clean).length === 0]);

  const noFace = clone(clean);
  noFace.faces = noFace.faces.filter((face) => face.id !== 'a2a_discovery');
  const noFaceErrors = validateLedger(noFace, { now }).errors;
  checks.push([
    'missing face is named',
    noFaceErrors.some((e) => e.code === 'E_FACE_MISSING' && e.message.includes('a2a_discovery')),
  ]);

  const swapped = clone(clean);
  swapped.faces.find((face) => face.id === 'catalog_read').rank = 4;
  swapped.faces.find((face) => face.id === 'egress_auth').rank = 1;
  checks.push(['rank inversion -> E_RANK_ORDER', run(swapped).includes('E_RANK_ORDER')]);

  const gateOff = clone(clean);
  const catalogFace = gateOff.faces.find((face) => face.id === 'catalog_read');
  catalogFace.status = 'retired';
  catalogFace.gates = Object.fromEntries(GATE_KEYS.map((key) => [key, true]));
  catalogFace.gates.seven_day_zero = false;
  checks.push(['retired with one gate missing -> E_GATE_MISSING', run(gateOff).includes('E_GATE_MISSING')]);

  const stale = clone(clean);
  stale.facts[0].collected_at = '2026-12-01';
  checks.push(['fact older than 7 days -> E_STALE_FACT', run(stale).includes('E_STALE_FACT')]);

  const auditDone = clone(clean);
  auditDone.faces.find((face) => face.id === 'audit_ledger').status = 'retired';
  checks.push(['audit-ledger marked retired -> E_AUDIT_NOT_EQUIVALENT', run(auditDone).includes('E_AUDIT_NOT_EQUIVALENT')]);

  // v2 (2026-12-24): whole-stack decommission — completed block + waived gates pass;
  // unwaived false gate / missing evidence key / missing teardown evidence go red.
  const FIXTURE_SHA = 'b805717abd01042fab775f572c9c7e28f5baa23de2d4efcf5c1cebf32de6d2d6';
  const decom = clone(clean);
  decom.decommission = {
    status: 'completed',
    decided_at: '2026-12-24',
    summary: 'whole-stack decommission fixture',
    successor: 'fd-mcp-gateway',
    evidence: {
      cutover_probe: 'F2',
      consumers_scan: 'F4',
      mongo_export: 'mcp_registry-2026-12-24.archive.gz',
      mongo_sha256: FIXTURE_SHA,
      restore_drill: '2312451 document(s) restored successfully. 0 document(s) failed to restore.',
      rollback_anchor: 'F8',
    },
  };
  for (const face of decom.faces) {
    face.status = 'decommissioned';
    face.gates = Object.fromEntries(GATE_KEYS.map((key) => [key, true]));
  }
  const decomCatalog = decom.faces.find((face) => face.id === 'catalog_read');
  decomCatalog.gates.seven_day_zero = false;
  decomCatalog.gates_waived = [{ gate: 'seven_day_zero', reason: '用户裁决不等 7 天观察窗' }];
  decom.faces.find((face) => face.id === 'quota_mgmt').execution_face.gap_recorded = true;
  checks.push(['v2 decommissioned fixture -> no errors', run(decom).length === 0]);

  const unwaived = clone(decom);
  unwaived.faces.find((face) => face.id === 'catalog_read').gates_waived = [];
  checks.push([
    'v2 unwaived false gate -> E_DECOMMISSION_UNWAIVED',
    run(unwaived).includes('E_DECOMMISSION_UNWAIVED'),
  ]);

  const noEvidence = clone(decom);
  delete noEvidence.decommission.evidence.rollback_anchor;
  checks.push([
    'v2 completed decommission missing evidence key -> E_DECOMMISSION_EVIDENCE',
    run(noEvidence).includes('E_DECOMMISSION_EVIDENCE'),
  ]);

  const openFace = clone(decom);
  openFace.faces.find((face) => face.id === 'catalog_read').status = 'pending';
  checks.push([
    'v2 completed decommission with an open face -> E_DECOMMISSION',
    validateLedger(openFace, { now }).errors.some(
      (e) => e.code === 'E_DECOMMISSION' && e.message.includes('catalog_read'),
    ),
  ]);

  const teardownOk = clone(decom);
  teardownOk.base_teardown = {
    decision: 'allowed',
    evidence: {
      mongo_export: 'dump.gz',
      mongo_sha256: FIXTURE_SHA,
      restore_drill: '2026-12-24: 0 failed',
    },
  };
  checks.push(['v2 base teardown allowed with three evidences -> no errors', run(teardownOk).length === 0]);

  const teardownMissing = clone(teardownOk);
  delete teardownMissing.base_teardown.evidence.restore_drill;
  checks.push([
    'v2 base teardown missing restore_drill -> E_BASE_TEARDOWN',
    run(teardownMissing).includes('E_BASE_TEARDOWN'),
  ]);

  // 占位证据不算证据：sha256 非 64 hex / restore 未写 0 failed / 拆底座引用另一份 dump。
  const placeholderSha = clone(decom);
  placeholderSha.decommission.evidence.mongo_sha256 = 'abc';
  checks.push([
    'v2 placeholder mongo_sha256 -> E_DECOMMISSION_EVIDENCE',
    run(placeholderSha).includes('E_DECOMMISSION_EVIDENCE'),
  ]);

  // 空容器不是证据，未来日期不是新鲜事实。
  const emptyEvidenceValue = clone(decom);
  emptyEvidenceValue.decommission.evidence.cutover_probe = {};
  checks.push([
    'v2 empty-object evidence value -> E_DECOMMISSION_EVIDENCE',
    run(emptyEvidenceValue).includes('E_DECOMMISSION_EVIDENCE'),
  ]);

  const emptySuccessor = clone(decom);
  emptySuccessor.decommission.successor = {};
  checks.push(['v2 empty-object successor -> E_DECOMMISSION', run(emptySuccessor).includes('E_DECOMMISSION')]);

  const futureFact = clone(clean);
  futureFact.facts[0].collected_at = '2026-12-20';
  checks.push(['future-dated fact -> E_FACT_FUTURE', run(futureFact).includes('E_FACT_FUTURE')]);

  const noZeroFailed = clone(decom);
  noZeroFailed.decommission.evidence.restore_drill = 'F6: restored somehow';
  checks.push([
    'v2 restore_drill without "0 failed" -> E_DECOMMISSION_EVIDENCE',
    run(noZeroFailed).includes('E_DECOMMISSION_EVIDENCE'),
  ]);

  const otherDump = clone(teardownOk);
  otherDump.base_teardown.evidence.mongo_sha256 = 'f'.repeat(64);
  checks.push([
    'v2 base teardown sha256 differs from decommission dump -> E_BASE_TEARDOWN',
    validateLedger(otherDump, { now }).errors.some(
      (e) => e.code === 'E_BASE_TEARDOWN' && /same dump/.test(e.message),
    ),
  ]);

  let ok = true;
  for (const [name, pass] of checks) {
    console.log(`${pass ? 'ok' : 'FAIL'} - ${name}`);
    ok &&= pass;
  }
  return ok;
}

// ── CLI ────────────────────────────────────────────────────────────────────

function argValue(args, flag) {
  const index = args.indexOf(flag);
  return index === -1 ? null : args[index + 1] ?? null;
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) {
    process.exit(selfTest() ? 0 : 1);
  }
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const ledgerPath = argValue(args, '--ledger') ? resolve(argValue(args, '--ledger')) : join(root, LEDGER_PATH);
  const nowArg = argValue(args, '--now');
  const now = nowArg ? new Date(nowArg) : new Date();
  if (Number.isNaN(now.getTime())) {
    console.error(`[rc=2] --now "${nowArg}" is not a date`);
    process.exit(2);
  }
  let markdown;
  try {
    markdown = readFileSync(ledgerPath, 'utf8');
  } catch (e) {
    console.error(`[rc=2] cannot read ${ledgerPath}: ${e.message}`);
    process.exit(2);
  }
  const { errors, stats } = checkLedgerText(markdown, { now });
  if (args.includes('--json')) {
    console.log(JSON.stringify({ ok: errors.length === 0, errors, stats }, null, 2));
  } else {
    for (const error of errors) console.log(`- [${error.code}] ${error.message}`);
  }
  // rc=0 with 0 faces scanned is "the gate never ran", not a pass.
  const cannotJudge = stats.faces === 0 || stats.routes === 0;
  const rc = errors.length ? 1 : cannotJudge ? 2 : 0;
  console.log(`[scan] ${ledgerPath}: ${stats.faces} faces, ${stats.routes} routes, ${stats.facts} facts`);
  if (cannotJudge) console.error('[rc=2] scanned 0 faces or 0 routes: cannot judge');
  process.exit(rc);
}

if (isEntrypoint(import.meta.url)) {
  main();
}
