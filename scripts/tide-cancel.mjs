#!/usr/bin/env node
// ── tide-cancel: cancel a tide task via the ledger ──────────────────────────
//
// Standalone script for cancelling a tide task. The CLI in tide.mjs delegates
// to this for the same operation. Usage:
//
//   tide cancel <taskId> [--db path] [--json]
//
// Four-step sequence (spec tide-task-cancel):
//   1. Write task.cancel_requested event (intent first)
//   2. CAS close claim (WHERE id=? AND status='active')
//   3. Call executorStop (best effort)
//   4. Write task.cancelled terminal state
//
// Idempotent: already cancelled → no-op with ok=true.
import { homedir } from "node:os";
import path from "node:path";
import { mkdirSync } from "node:fs";
import { configureWaveLedgerDb, cancelTask } from "../lib/wave-ledger.js";

const usage = `用法: tide cancel <taskId> [--db path] [--json]

取消一个 tide 任务（四步序：intent → CAS 关 claim → executorStop → cancelled 终态）。
幂等：已 cancelled 再跑返回 no-op。

   --db <path>      tide 数据库路径（默认 ~/.facet/tide.db）
   --json           结构化 JSON 输出`;

async function main(argv) {
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
    console.log(usage);
    return 0;
  }

  const taskId = argv[0];
  const json = argv.includes("--json");

  // Parse db path
  const dbIdx = argv.indexOf("--db");
  const dbPath = dbIdx !== -1 && argv[dbIdx + 1]
    ? argv[dbIdx + 1]
    : process.env.TIDE_DB || path.join(homedir(), ".facet", "tide.db");

  mkdirSync(path.dirname(dbPath), { recursive: true });

  configureWaveLedgerDb(dbPath);

  const result = await cancelTask(taskId);

  if (json) {
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
  }

  if (!result.ok) {
    console.error(`tide cancel: ${result.error ?? result.code}`);
    return 1;
  }

  if (result.noop) {
    console.log(result.message);
    return 0;
  }

  console.log(`tide cancel: task ${taskId} → cancelled`);
  if (result.claimClosed) console.log(`  claim closed: ${result.claim?.claimId ?? "N/A"}`);
  if (result.stopError) console.log(`  stop error: ${result.stopError}`);
  return 0;
}

const selfEntry = import.meta.url;
const selfPath = path.resolve(new URL(selfEntry).pathname);
const isMain = process.argv[1] && path.resolve(process.argv[1]) === selfPath;
export { main };
if (isMain) {
  const code = await main(process.argv.slice(2));
  if (code) process.exit(code);
}