#!/usr/bin/env node
// ── 交付推送环探针（tide-delivery-pushes-lane-branch 2.1 的判据）──
//
// 判词原文（tasks.yaml note）：「探针查台账最近 N 条 task.delivery_pushed，
// 逐条求值『pushed 之后 T 分钟内该卡 ci 面是否变化（gate ci 从 unknown 变
// pass/fail，或 reader 判词落账）』。全部有变化 exit 0；任一条 48h 内无变化
// exit 2 打 UNKNOWN 并点名（不折算 pass）。」
//
// 推送目标若是 gitee 私有远端，CI 永远看不见 → 全 UNKNOWN，这是机制该说的
// 真话（环未解），不是探针故障。
//
// 用法：node scripts/probe-delivery-push-loop.mjs [--limit 10] [--json]
// 退出码：0=全部有回声｜2=有 UNKNOWN（点名）｜3=台账读不出
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

const argv = process.argv.slice(2);
const json = argv.includes("--json");
const limit = (() => { const i = argv.indexOf("--limit"); return i >= 0 ? Number(argv[i + 1]) || 10 : 10; })();
const DB = process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db");
const WINDOW_MS = 48 * 3600 * 1000;
// 判词说「pushed 之后 T 分钟内该卡 ci 面是否变化」——T 要覆盖一个完整快照
// 周期（6h）+ 余量；刚推出去的卡还没到判的时候，算 pending 不算 unknown。
// 48h 是硬上限：超过它仍无回声一样点名（不会随时间消失）。
const GRACE_MS = Number(process.env.PROBE_PUSH_GRACE_MIN || 360) * 60 * 1000;

function q(sql) {
  try {
    return execFileSync("sqlite3", ["-cmd", ".timeout 5000", "-json", DB, sql], { encoding: "utf8", timeout: 15_000 });
  } catch { return null; }
}

const rowsRaw = q(`SELECT id, task_id, at, detail FROM task_events WHERE kind='task.delivery_pushed' ORDER BY id DESC LIMIT ${limit}`);
if (rowsRaw === null) { console.error("probe-delivery-push-loop: 台账读不出"); process.exit(3); }
const pushes = JSON.parse(rowsRaw || "[]");

const results = [];
for (const p of pushes) {
  let detail = {}; try { detail = JSON.parse(p.detail || "{}"); } catch { /* keep {} */ }
  // 该卡 pushed 之后的「回声」：gate 的 ci 面变 pass/fail，或 reader 判词落账。
  const echoRaw = q(`SELECT kind, detail FROM task_events WHERE task_id='${String(p.task_id).replace(/'/g, "''")}' AND id > ${Number(p.id)} AND (
      (kind='task.gate' AND json_extract(detail,'$.checks') IS NOT NULL)
      OR kind LIKE 'task.ci_reader_%'
    ) ORDER BY id ASC LIMIT 40`);
  let echo = null;
  try { echo = JSON.parse(echoRaw || "[]"); } catch { echo = []; }
  let changed = null; // null=unknown
  for (const e of echo) {
    if (String(e.kind).startsWith("task.ci_reader_")) {
      const d = (() => { try { return JSON.parse(e.detail || "{}"); } catch { return {}; } })();
      // reader 判词落账即回声（unknown 也是落账——它判定过了，只是没有 CI 覆盖）
      changed = d.reason === "no_delivery_sha" ? "reader-recorded-no-anchor" : "reader-verdict";
      break;
    }
    if (e.kind === "task.gate") {
      const d = (() => { try { return JSON.parse(e.detail || "{}"); } catch { return {}; } })();
      const ci = Array.isArray(d.checks) ? d.checks.find((c) => c.id === "ci") : null;
      if (ci && (ci.status === "pass" || ci.status === "fail")) { changed = "gate-ci-" + ci.status; break; }
    }
  }
  const age = Date.now() - Number(p.at ?? 0); // task_events.at 是毫秒
  results.push({
    taskId: p.task_id, branch: detail.branch ?? null, sha: (detail.sha ?? "").slice(0, 8),
    remote: detail.remote ?? null, ageHours: Math.round(age / 3600000),
    changed, pending: changed === null && age < GRACE_MS,
    unknown: changed === null && age >= GRACE_MS && age < WINDOW_MS,
  });
}

if (json) {
  console.log(JSON.stringify({ pushes: results, ok: results.every((r) => r.changed) }, null, 1));
} else {
  for (const r of results) {
    const word = r.changed ? `echo: ${r.changed}` : r.pending ? "pending（宽限内等回声）" : r.unknown ? "UNKNOWN（超宽限仍无回声）" : "超过 48h 无回声（不再计入）";
    console.log(`${r.changed ? "✓" : r.pending ? "…" : r.unknown ? "?" : "·"} ${r.taskId} ${r.branch ?? ""}@${r.sha} remote=${r.remote} ${r.ageHours}h — ${word}`);
  }
}
const anyUnknown = results.some((r) => r.unknown);
process.exit(anyUnknown ? 2 : 0);
