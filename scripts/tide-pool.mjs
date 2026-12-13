#!/usr/bin/env node
// ── tide pool: ordered read face for the work pool ─────────────────────────
//
// Answers "what is in the pool right now, in what order, and how much room is
// left". Pure read — no claims, no writes, no wave creation.
//
//   tide pool [--wave <id>] [--db <path>] [--json]
//   node scripts/tide-pool.mjs [--wave <id>] [--db <path>] [--json]
//
// --wave   specific wave id (default: newest open wave)
// --db     ledger db path (default: TIDE_DB env or ~/.facet/tide.db)
// --json   structured output for scripting

import { fileURLToPath } from "node:url";
import path from "node:path";
import { homedir } from "node:os";
import { mkdirSync } from "node:fs";
import { readPoolFace, poolFaceView, POOL_RANK, POOL_STATES } from "../lib/tide-pool.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
void REPO_ROOT;

function flagValue(argv, name, fallback = null) {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? fallback : argv[i + 1];
}

function hasFlag(argv, name) {
  return argv.includes(`--${name}`);
}

function dbPathOf(argv) {
  const p = flagValue(argv, "db", process.env.TIDE_DB || path.join(homedir(), ".facet", "tide.db"));
  mkdirSync(path.dirname(p), { recursive: true });
  return path.resolve(p);
}

function usageText() {
  return [
    "用法: tide pool [--wave <id>] [--db <path>] [--json]",
    "",
    "  --wave <id>    指定波次（默认：最新的 open 波次）",
    "  --db <path>    台账数据库路径（默认：TIDE_DB 或 ~/.facet/tide.db）",
    "  --json         结构化输出",
    "",
    `只读面：池中任务按状态排序（${POOL_STATES.join(" → ")}），blocked 单列且不占池槽。`,
  ].join("\n");
}

async function main(argv) {
  const json = hasFlag(argv, "json");
  const waveId = flagValue(argv, "wave");

  if (hasFlag(argv, "help") || argv.includes("-h")) {
    console.log(usageText());
    return 0;
  }

  const dbPath = dbPathOf(argv);
  const face = await readPoolFace({ waveId, dbPath });
  const view = poolFaceView(face);

  if (json) {
    console.log(JSON.stringify(view, null, 2));
    return 0;
  }

  if (!view.wave) {
    console.log("tide pool: 无可用波次（先 dispatch 起一个）");
    return 0;
  }

  const { wave, rows, blocked, slots } = view;
  console.log(`tide pool: ${wave.waveId}  [${wave.status}]  capacity=${wave.capacity}  wipLimit=${wave.wipLimit}`);
  console.log(`slots: ceiling=${slots.ceiling}  reserved=${slots.reserved}  active=${slots.active}  freeToPool=${slots.freeToPool}  freeToOffer=${slots.freeToOffer}`);
  console.log("");

  if (rows.length === 0) {
    console.log("（池为空）");
  } else {
    const STATUS_MARK = { running: "⟳", leased: "◑", offered: "○", ready: "·", queued: "·" };
    for (const r of rows) {
      const mark = STATUS_MARK[r.status] || "?";
      console.log(`  ${mark}  ${r.taskId}  [${r.status}]  pri=${r.priority}  role=${r.role ?? "—"}  change=${r.changeId ?? "—"}`);
    }
  }

  // Blocked cards are shown, never counted: they cannot be dispatched, so they
  // must not consume the ceiling that ready work needs.
  if (blocked.length > 0) {
    console.log("");
    console.log(`blocked（不占池槽）: ${blocked.length}`);
    for (const b of blocked) console.log(`  ⊘  ${b.taskId}  pri=${b.priority}  change=${b.changeId ?? "—"}`);
  }
  return 0;
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  main(process.argv.slice(2)).then(
    (code) => { if (code) process.exitCode = code; },
    (err) => { console.error(`tide pool: ${err?.stack ?? err}`); process.exitCode = 1; },
  );
}

export { main, POOL_RANK };
