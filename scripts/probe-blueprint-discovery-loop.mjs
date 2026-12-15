#!/usr/bin/env node
// ── probe-blueprint-discovery-loop: 蓝图发现环路还活着吗？ ──────────────────
//
// WHY (2026-12-16, goal「构建tide的蓝图发现和优化机制」):
// 发现机制有三轴（缺失域 gaps / 浅域 depthGaps / 无载体故事 storyGaps），
// drive 每拍扫描并把建议写进 drive.proposal_suggestions，proposer 泵消化成
// deepen-*/carry-* change。但这条环路死掉时没人知道：2026-12-15 夜 proposer
// 卡被 cancel + codex models.json schema 漂移，环路静默死亡数小时，三轴全在
// 报缺口而无人立案。本探针把「环路活着吗」变成可判词的三态读数。
//
// 判据（任一成立即 rc=1，「有缺口却没人立案」= 环路饿死）：
//   ① 三轴任一有未认领缺口（gaps>0 或 depthGap≥4 或某产品 unlinked≥10），
//      且对应语义的 change（deepen-<domain>/carry-<product>-stories/新域
//      change）不存在；
//   ② 最新 drive.proposal_suggestions 事件距今 >24h 而缺口存在（扫描停摆）。
// rc=0 = 环路健康（无缺口，或有缺口且已有对应立案）
// rc=1 = 环路饿死/停摆（逐条点名缺口 → 缺的 change id）
// rc=2 = 判不出（台账读不到 / 扫描失败——判不出不是通过）
//
// 用法：node scripts/probe-blueprint-discovery-loop.mjs [--json] [--db <path>]
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
const asJson = args.includes("--json");
const dbIdx = args.indexOf("--db");
const DB = dbIdx >= 0 && args[dbIdx + 1] ? args[dbIdx + 1] : path.join(os.homedir(), ".facet", "tide.db");

function sql(q) {
  return execFileSync("sqlite3", [DB, q], { encoding: "utf8", timeout: 15_000 }).trim();
}

let scan;
try {
  // The drive pump records its scan verbatim as a ledger event (15s cadence);
  // reading it judges the SAME data the proposer consumes, with no rescan drift.
  const row = sql("SELECT detail FROM wave_events WHERE wave_id='drive' AND kind='drive.proposal_suggestions' ORDER BY id DESC LIMIT 1");
  if (!row) {
    console.error("probe: no gap-scan readout (drive never recorded a suggestion event) — cannot judge");
    process.exit(2);
  }
  scan = JSON.parse(row);
} catch (e) {
  console.error(`probe: ledger unreadable — ${e.message}`);
  process.exit(2);
}

let existingChanges;
try {
  existingChanges = new Set(
    execFileSync("ls", [path.join(import.meta.dirname, "..", "openspec", "changes")], { encoding: "utf8" }).split("\n").filter(Boolean),
  );
} catch (e) {
  console.error(`probe: cannot list openspec/changes — ${e.message}`);
  process.exit(2);
}

const missingDomains = (scan.gaps ?? []).filter((d) => ![...existingChanges].some((c) => c === d || c === `deepen-${d}`));
const shallowStarved = (scan.depthGaps ?? [])
  .filter((d) => (d.depthGap ?? 0) >= 4)
  .filter((d) => !existingChanges.has(`deepen-${d.domain}`));
const carrierStarved = (scan.storyGaps ?? [])
  .filter((g) => (g.unlinked ?? 0) >= 10)
  .filter((g) => !existingChanges.has(`carry-${g.product}-stories`));

// ② staleness: last recorded suggestion event
let lastScanAgeH = null;
try {
  const last = Number(sql("SELECT MAX(at) FROM wave_events WHERE wave_id='drive' AND kind='drive.proposal_suggestions'"));
  if (Number.isFinite(last) && last > 0) lastScanAgeH = Math.round(((Date.now() - last) / 3_600_000) * 10) / 10;
} catch { /* ledger unreadable handled above */ }

const findings = [];
for (const d of missingDomains) findings.push({ axis: "missing-domain", target: d, missingChange: d });
for (const d of shallowStarved) findings.push({ axis: "shallow-domain", target: d.domain, depthGap: d.depthGap, missingChange: `deepen-${d.domain}` });
for (const g of carrierStarved) findings.push({ axis: "no-carrier", target: g.product, unlinked: g.unlinked, missingChange: `carry-${g.product}-stories` });
const stalled = lastScanAgeH !== null && lastScanAgeH > 24 && findings.length > 0;

const report = {
  schema: "blueprint-discovery-loop-probe/v1",
  at: new Date().toISOString(),
  lastScanAgeHours: lastScanAgeH,
  gaps: { missing: missingDomains, shallow: shallowStarved.length, carrier: carrierStarved.length },
  findings,
  stalled,
  verdict: findings.length === 0 ? "healthy" : "starving",
};

if (asJson) console.log(JSON.stringify(report, null, 2));
if (findings.length === 0) {
  if (!asJson) console.log(`probe: discovery loop healthy — 0 starving axis (last scan ${lastScanAgeH ?? "?"}h ago)`);
  process.exit(0);
}
if (!asJson) {
  console.error(`probe: discovery loop STARVING — ${findings.length} unfiled gap(s) (last scan ${lastScanAgeH ?? "?"}h ago${stalled ? ", scan STALLED >24h" : ""}):`);
  for (const f of findings) console.error(`  · ${f.axis} ${f.target}${f.depthGap ? `(gap ${f.depthGap})` : ""}${f.unlinked ? `(unlinked ${f.unlinked})` : ""} → missing change ${f.missingChange}`);
}
process.exit(1);
