#!/usr/bin/env node
// lane-skip: 需要共享 PG 连通（PLATFORM_PG_URI 或 ~/.config/fd-shared-pg/roles.env），
//   本机手动 smoke 探针，不在 CI 单测护栏内跑。
// Platform PG 读写 smoke（临时验证，不进 CI 单测护栏）。
//
// 前置：共享 PG 可达（本机 127.0.0.1:15432 端口转发）。PG 连接串优先读
// PLATFORM_PG_URI 环境变量；未设置时从 ~/.config/fd-shared-pg/roles.env 读
// （仅本机 smoke 便利；口令不打印、不落仓库）。
//
// 跑法：
//   node scripts/test-platform-pg-smoke.mjs
//
// 覆盖：db.js 主库（main schema）会话/消息读写；trace / fleets / clusters /
// blueprints / task_flows 各 store 经 opener 建连 + 一条读写。测试行末尾清理。

import { readFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { initDb, isDbReady, getDb, upsertSession, appendMessage, getChatMessages, deleteSession } from "../db.js";
import { openPlatformStore, isPgHandle } from "../lib/platform-store.js";

function loadPlatformUri() {
  if (process.env.PLATFORM_PG_URI) return process.env.PLATFORM_PG_URI;
  const envFile = path.join(os.homedir(), ".config", "fd-shared-pg", "roles.env");
  if (!existsSync(envFile)) throw new Error("PLATFORM_PG_URI 未设置且 roles.env 不存在");
  for (const line of readFileSync(envFile, "utf8").split("\n")) {
    const i = line.indexOf("=");
    if (i > 0 && line.slice(0, i) === "PLATFORM_PG_URI") return line.slice(i + 1);
  }
  throw new Error("roles.env 中未找到 PLATFORM_PG_URI");
}

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "✔" : "✘"} ${name}${detail ? ` — ${detail}` : ""}`);
}

async function main() {
  process.env.PLATFORM_PG_URI = loadPlatformUri();

  // ── main（db.js）─────────────────────────────────────────────────────────
  await initDb();
  check("db.js ready on PG", isDbReady(), `backend=${getDb().__platform?.backend ?? "?"} schema=${getDb().__platform?.schema ?? "?"}`);

  const sid = `smoke-${Date.now()}`;
  const now = Date.now();
  upsertSession(sid, "PG smoke", now, now, null, null, null, null);
  appendMessage(sid, "user", "hello from PG smoke", now, null);
  const msgs = getChatMessages(sid);
  check("main session+message round-trip", msgs.length === 1 && msgs[0].content === "hello from PG smoke", `${msgs.length} message(s)`);
  deleteSession(sid);
  check("main smoke row cleaned", !getDb().prepare("SELECT 1 FROM chat_sessions WHERE id = ?").get(sid));

  // ── trace ─────────────────────────────────────────────────────────────────
  const trace = openPlatformStore({ kind: "trace", sqlitePath: "/tmp/smoke-trace.db" });
  check("trace store on PG", isPgHandle(trace.db), `schema=${trace.schema}`);
  trace.db.prepare(
    "INSERT INTO trace_events (turn_id, session_id, seq, ts, method, event_type, payload) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(`smoke-${now}`, sid, 1, now, "platform/stream", "smoke", '{"ok":true}');
  const traceRow = trace.db.prepare("SELECT * FROM trace_events WHERE turn_id = ?").get(`smoke-${now}`);
  check("trace round-trip", Boolean(traceRow) && traceRow.method === "platform/stream");
  trace.db.prepare("DELETE FROM trace_events WHERE turn_id = ?").run(`smoke-${now}`);

  // ── fleets ────────────────────────────────────────────────────────────────
  const fleets = openPlatformStore({ kind: "fleets", sqlitePath: "/tmp/smoke-fleets.db" });
  check("fleets store on PG", isPgHandle(fleets.db), `schema=${fleets.schema}`);
  fleets.db.prepare(
    "INSERT INTO fleets (id, name, owner_email, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(`smoke-fleet-${now}`, "PG smoke", "smoke@example.com", "active", now, now);
  const fleetRow = fleets.db.prepare("SELECT * FROM fleets WHERE id = ?").get(`smoke-fleet-${now}`);
  check("fleets round-trip", Boolean(fleetRow) && fleetRow.name === "PG smoke");
  fleets.db.prepare("DELETE FROM fleets WHERE id = ?").run(`smoke-fleet-${now}`);

  // ── 其余 schema 建连 + 读面校验 ────────────────────────────────────────────
  for (const kind of ["clusters", "blueprints", "task_flows"]) {
    const store = openPlatformStore({ kind, sqlitePath: `/tmp/smoke-${kind}.db` });
    const tbl = { clusters: "dynamic_clusters", blueprints: "blueprints", task_flows: "task_flows" }[kind];
    const row = store.db.prepare(`SELECT count(*) AS c FROM ${tbl}`).get();
    check(`${kind} connected`, isPgHandle(store.db) && Number(row.c) >= 0, `schema=${store.schema} rows=${row.c}`);
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${failed.length ? "✘ SMOKE FAILED" : "✔ SMOKE PASS"} (${results.length - failed.length}/${results.length})`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error(`✘ smoke crashed: ${err.stack || err.message}`);
  process.exit(1);
});
