#!/usr/bin/env node
// ── ci-wait 全景探针（2026-12-17）：区分「等快照」与「真卡住」 ──
//
// 病：admit 只答 missing 列表，看不出「差 CI」是等待还是缺陷——用户/会话
// 逐张 admit 排查的时间全花在这上面。本探针一次答三个数：
//   1. waiting-ci：只缺 ci 的卡（等快照泵，不是缺陷）；
//   2. real-gap：缺 ci 之外的检查（acceptance/openspec/review/verify）的卡；
//   3. snapshot：公开仓最新快照的 gitee base 与卡交付提交的距离。
//
// 用法：node scripts/probe-ci-wait-panorama.mjs [--json]
// 退出码：0=无真缺口｜1=有 real-gap（具名）｜2=判不出
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { isPgBackend, syncSqlRows } from "../lib/tide-sync-db.js";

const DB = process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db");
const json = process.argv.includes("--json");

function sh(cmd, args, opts = {}) {
  try { return execFileSync(cmd, args, { encoding: "utf8", timeout: opts.timeout ?? 30_000, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 16 << 20 }).trim(); }
  catch { return null; }
}

// 每张未完成卡的最新 gate missing
const gateQuery = `SELECT t.task_id, t.change_id, t.status, (SELECT detail FROM task_events e WHERE e.task_id=t.task_id AND e.kind='task.gate' ORDER BY e.id DESC LIMIT 1) AS gate FROM task_ledger t WHERE t.status IN ('ready','blocked') AND t.task_id NOT LIKE '%--merge'`;
let rows;
if (isPgBackend()) {
  // PG 优先（2026-12-19 直连面迁移）：PgSyncDatabase；detail(jsonb) 经桥归一为 JSON 串。
  try { rows = syncSqlRows(gateQuery); } catch { console.error("probe: 台账读不出"); process.exit(2); }
} else {
  const rowsRaw = sh("sqlite3", ["-cmd", ".timeout 5000", "-json", DB, gateQuery]);
  if (rowsRaw === null) { console.error("probe: 台账读不出"); process.exit(2); }
  rows = JSON.parse(rowsRaw || "[]");
}

const waiting = [];
const realGap = [];
const noGate = [];
for (const r of rows) {
  let missing = null;
  try { missing = JSON.parse(r.gate || "null")?.missing ?? null; } catch { /* keep null */ }
  if (!Array.isArray(missing)) { noGate.push(r.task_id); continue; }
  const others = missing.filter((m) => m !== "ci");
  if (others.length === 0) waiting.push({ taskId: r.task_id, changeId: r.change_id, status: r.status });
  else realGap.push({ taskId: r.task_id, changeId: r.change_id, missing: others });
}

// 公开仓最新快照
let snapshot = null;
try {
  const out = sh("gh", ["api", "repos/FindDataTechnology/platform/commits?per_page=5", "--jq", '.[] | "\\(.sha[0:9])\\t\\(.commit.message | split("\\n")[0])"'], { timeout: 30_000 });
  for (const line of (out ?? "").split("\n")) {
    const [sha, msg] = line.split("\t");
    const m = /^snapshot: paas gitee\/main ([0-9a-f]{7,40})/.exec(msg ?? "");
    if (m) { snapshot = { publicSha: sha, giteeBase: m[1] }; break; }
  }
} catch { /* snapshot stays null */ }

const report = { waitingCi: waiting.length, realGap: realGap.length, noGate: noGate.length, snapshot, realGapItems: realGap };
if (json) { console.log(JSON.stringify(report, null, 1)); }
else {
  console.log(`probe-ci-wait: ${waiting.length} 张等快照（只缺 ci）、${realGap.length} 张真缺口、${noGate.length} 张无 gate 判词`);
  if (snapshot) console.log(`  最新快照 ${snapshot.publicSha}（gitee base ${snapshot.giteeBase}）`);
  for (const g of realGap) console.log(`  ✗ ${g.taskId} (${g.changeId}): ${g.missing.join(",")}`);
  if (waiting.length) console.log(`  … 等快照卡示例：${waiting.slice(0, 5).map((w) => w.taskId).join(" ")}`);
}
process.exit(realGap.length ? 1 : 0);
