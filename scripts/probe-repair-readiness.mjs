#!/usr/bin/env node
// ── Census probe: does the ops-manager repair brain actually fire on real data? ──
//
// 2026-11-28 的真实教训：`lib/fleet-ops-manager.js` 单测 15/15 全绿，但在生产
// cell 上一条建议都发不出来 —— (1) 裸 "turn timed out" 让 timeout 分支恒缺证据，
// (2) 一个指向已删岗的陈旧 member_id 把另外 97 条可作的修复全毙了。两者都是
// 「测试绿但功能死」。这个探针就是对那次的固化：拿真库、真失败、真额度跑一遍，
// 把「有诊断的岗 → 能出建议的岗」摊开。
//
// 用途是**普查**（census），不是门禁：
//   · 跑完能算出数就 exit 0（哪怕 0 条建议 —— 舰队健康时本就该是 0 条）。
//   · 只有「根本算不出来」（读不到库 / 模块加载失败）才 exit 1。
//   · 要防退化，显式传 `--expect-updates-at-least=N`，它才在低于 N 时 exit 3。
//     这就是「别把业务达标塞进退出码」那条纪律：默认不红，棘轮要显式开。
//
// 用法：
//   node scripts/probe-repair-readiness.mjs --db /path/to/fleets.db
//   node scripts/probe-repair-readiness.mjs --db ... --expect-updates-at-least=1 --json
//
// 集群内跑（库在被测 cell 的 data dir 里）：
//   kubectl --context cheap exec -n fd-prod <platform-pod> -c platform -- \
//     sh -c 'cd /app && node scripts/probe-repair-readiness.mjs --db /data/cells/<cell>/data/data/fleets.db'

import { existsSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

const args = process.argv.slice(2);
// `--name=value` and `--name value` both work; a bare boolean flag is allowed
// only when the caller passes boolean=true.
const arg = (name, dflt = null, { boolean = false } = {}) => {
  const i = args.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i === -1) return dflt;
  const hit = args[i];
  const eq = hit.indexOf("=");
  if (eq !== -1) return hit.slice(eq + 1);
  if (boolean) return true;
  const next = args[i + 1];
  if (next === undefined || next.startsWith("--")) throw new Error(`--${name} needs a value (--${name}=value or --${name} value)`);
  return next;
};
const DB = arg("db", process.env.FLEET_DB_PATH || "");
const JSON_OUT = arg("json", false, { boolean: true }) === true;
const MIN_UPDATES = Number(arg("expect-updates-at-least", NaN));
// 与 server/routes/fleets.js 的 repairsFor 一致：只看最近 24h 的失败。
const WINDOW_MS = Number(arg("window-hours", 24)) * 3600_000;
// 与 /app/lib/fleet-ops-manager.js 的健康候选门槛一致。
const ACTIONABLE = ["budget", "model_upstream", "timeout"];

function die(msg) {
  console.error(`probe-repair-readiness: ${msg}`);
  process.exit(1);
}

if (!DB) die("--db is required (path to a fleets.db, or set FLEET_DB_PATH)");
if (!existsSync(DB)) die(`db not found: ${DB}`);

let Database;
try {
  Database = require("better-sqlite3");
} catch {
  try {
    Database = require("/app/node_modules/better-sqlite3");
  } catch (e) {
    die(`better-sqlite3 unavailable (${e?.message || e})`);
  }
}

const { repairDraft } = await import("../lib/fleet-ops-manager.js");
const { membersFromLive } = await import("../lib/team-structure.js");

const parse = (s, f) => {
  try {
    return s ? JSON.parse(s) : f;
  } catch {
    return f;
  }
};

let db;
try {
  db = new Database(DB, { readonly: true });
} catch (e) {
  die(`cannot open ${DB}: ${e?.message || e}`);
}

const has = (t) => db.prepare("select 1 from sqlite_master where type='table' and name=?").get(t);
if (!has("fleet_members")) die("no fleet_members table — not a fleet db");

// ── live rows → core-shaped members ─────────────────────────────────────────
const members = db
  .prepare("select id,title,parent_id,target_kind,target_id,kpi_slots,cadence,model,fallback_model from fleet_members")
  .all()
  .map((m) => ({
    ...m,
    parentId: m.parent_id,
    targetKind: m.target_kind,
    targetId: m.target_id,
    kpiSlots: parse(m.kpi_slots, []),
    cadence: parse(m.cadence, null),
    fallbackModel: m.fallback_model,
  }));
// one normalisation path, not a second hand-rolled copy
// Normalise through the SAME live→IR bridge the production route uses, so the
// probe cannot pass on a shape the route would not actually produce.
const coreMembers = membersFromLive(members);
const unmapped = coreMembers.filter((m) => m.target?._unmapped).length;

// ── diagnoses: one per post, from its newest failed turn in the window ──────
let diags = [];
if (has("member_turn_events")) {
  const cutoff = Date.now() - WINDOW_MS;
  const rows = db
    .prepare(
      `select member_id, error_kind, max(started_at) as at
         from member_turn_events
        where status='failed' and error_kind in (${ACTIONABLE.map(() => "?").join(",")})
        group by member_id`,
    )
    .all(...ACTIONABLE);
  diags = rows.filter((r) => (r.at ?? 0) >= cutoff).map((r) => ({ ref: r.member_id, errorKind: r.error_kind }));
}

// ── roster: available models × remaining budget (same rule as repairRoster) ──
function buildRoster() {
  if (!has("model_budget")) return { roster: [], models: [] };
  const tight = new Map();
  for (const r of db.prepare("select model,tier,used,limit_tokens l from model_budget").all()) {
    if (!r.l) continue;
    const rem = Math.max(0, Math.min(100, (1 - r.used / r.l) * 100));
    const prev = tight.get(r.model);
    if (prev == null || rem < prev) tight.set(r.model, rem);
  }
  const roster = [...tight].map(([id, p]) => ({ id, budgetRemainingPct: p }));
  return { roster, models: roster.map((r) => `${r.id}=${r.budgetRemainingPct.toFixed(0)}%`) };
}

const { roster, models } = buildRoster();

const byKind = {};
for (const d of diags) byKind[d.errorKind] = (byKind[d.errorKind] || 0) + 1;
let out = null;
try {
  out = repairDraft({ diagnoses: diags, liveRows: members, modelRoster: roster });
} catch (e) {
  die(`repairDraft threw: ${e?.message || e}`);
}

// When there are no diagnoses the brain has nothing to say — that is a correct
// "nothing to repair", not a failure.
const updates = out?.diff?.updates?.length ?? 0;
const skipped = out?.skipped ?? out?.missingEvidence ?? [];
const verdict = diags.length === 0 ? "no-diagnoses" : updates > 0 ? "repairs-derived" : "no-repairable";

const report = {
  db: DB,
  members: coreMembers.length,
  diagnosedPosts: diags.length,
  byKind,
  modelsWithBudget: models,
  updates,
  changedShapes: (out?.diff?.updates ?? []).reduce((a, u) => {
    const k = Object.keys(u.after)
      .filter((key) => JSON.stringify(u.after[key]) !== JSON.stringify(u.before[key]))
      .join("+");
    a[k] = (a[k] || 0) + 1;
    return a;
  }, {}),
  skipped: skipped.slice(0, 5),
  skippedCount: skipped.length,
  unmappedTargetKinds: unmapped,
  verdict,
};

if (JSON_OUT) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`db                 ${report.db}`);
  console.log(`posts              ${report.members}`);
  console.log(`diagnosed posts    ${report.diagnosedPosts}  ${JSON.stringify(byKind)}`);
  console.log(`models w/ budget   ${models.join(", ") || "(none readable)"}`);
  console.log(`repairs derived    ${updates}  ${JSON.stringify(report.changedShapes)}`);
  console.log(`skipped (per post) ${report.skippedCount}${report.skippedCount ? `  e.g. ${JSON.stringify(report.skipped[0])}` : ""}`);
  console.log(`verdict            ${verdict}`);
}

// Census semantics: a readable, computed answer is success — even 0 repairs.
// The ratchet is opt-in so a healthy fleet never turns this probe red.
if (Number.isFinite(MIN_UPDATES) && updates < MIN_UPDATES) {
  console.error(`probe-repair-readiness: only ${updates} repair(s), expected at least ${MIN_UPDATES}`);
  process.exit(3);
}
process.exit(0);