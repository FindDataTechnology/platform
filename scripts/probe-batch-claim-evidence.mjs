// probe-batch-claim-evidence.mjs — tide-batch-dispatch acceptance 探针：
// 最近一小时内台账上存在「多 wave 被 claim」的证据（批派发真在跑）。
// 权威台账 = PG（syncSqlLines 同源）；无 PG 时回退 sqlite CLI（与 tide CLI 同缺省）。
// 0 = 有证据；1 = 无证据（判红）；2 = 台账不可读（判不出，绝不升级成 pass）。
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { isPgBackend, syncSqlLines } from "../lib/tide-sync-db.js";

const SQL =
  "SELECT COUNT(DISTINCT t.wave_id) FROM task_events e " +
  "JOIN task_ledger t ON t.task_id = e.task_id " +
  "WHERE e.kind = 'task.claimed' AND e.at > (extract(epoch from now()) - 3600) * 1000";

let out;
try {
  if (isPgBackend()) {
    out = syncSqlLines(SQL)[0];
  } else {
    const db = process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db");
    const sqliteSql =
      "SELECT COUNT(DISTINCT t.wave_id) FROM task_events e " +
      "JOIN task_ledger t ON t.task_id = e.task_id " +
      "WHERE e.kind = 'task.claimed' AND e.at > (strftime('%s','now') - 3600) * 1000";
    out = execFileSync("sqlite3", [db, sqliteSql], { encoding: "utf8" });
  }
} catch (err) {
  console.error(`probe-batch-claim-evidence: ledger unreadable: ${err?.message ?? err}`);
  process.exit(2);
}
const n = Number(String(out ?? "").trim());
if (!Number.isFinite(n)) {
  console.error(`probe-batch-claim-evidence: unparseable count: ${String(out).slice(0, 80)}`);
  process.exit(2);
}
if (n <= 0) {
  console.error("probe-batch-claim-evidence: no wave claimed any card in the last hour");
  process.exit(1);
}
console.log(`probe-batch-claim-evidence: ${n} wave(s) claimed cards in the last hour`);