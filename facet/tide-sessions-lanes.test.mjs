// facet-multi-agent-surface 接线判据（b7 2026-12-15 补，最后一公里审计后）。
//
// 病：组件 1.1-1.5 全交付、8/8 卡 done、归档，但 MultiAgentGrid 在页面里引用数
// 为 0，且 /api/tide/lanes 是 change 级聚合行——网格要会话级行。判据全是组件级
// node --test，没有一条要求「数据源真喂得动网格」。
//
// 本测试钉三件事：
//   1. readLiveSessions 的 SQL 列别名 = buildSessionLanes 读的驼峰键（第一次实现
//      在这里踩过：SELECT sb.session_id 没起别名 → 恒 0 行）。
//   2. 真台账（~/.facet/tide.db）上跑 через 真 SQL：活会话数 > 0 时 lane 数 > 0。
//   3. 形状 = AgentSessionLane（网格的输入契约）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { buildSessionLanes, readLiveSessions } from "./tide-task-routes.js";

const require = createRequire(import.meta.url);
const DB = process.env.TIDE_DB || path.join(homedir(), ".facet", "tide.db");

test("buildSessionLanes: 纯形状——claim 合入、缺 taskId 行不成 lane、未知不编造", () => {
  const out = buildSessionLanes({
    sessions: [
      { sessionId: "facet-acp-a", taskId: "t1", openedAt: 1000, changeId: "c1" },
      { sessionId: "facet-acp-b", taskId: "t2", openedAt: 2000 },
      { sessionId: "x", taskId: null },
    ],
    claimedByTask: { t1: { agent: "backlog-claude", role: "tide-implementer", harness: "claude" } },
    startedAtByTask: { t1: 900 },
    now: 5000,
  });
  assert.equal(out.sessions.length, 2, "缺 taskId 的行不成 lane");
  const a = out.sessions.find((s) => s.sessionId === "facet-acp-a");
  assert.equal(a.agent, "backlog-claude");
  assert.equal(a.harness, "claude");
  assert.equal(a.role, "tide-implementer");
  assert.equal(a.startedAt, 900, "claim 起始时间优先于 openedAt");
  assert.equal(a.alive, true);
  const b = out.sessions.find((s) => s.sessionId === "facet-acp-b");
  assert.equal(b.agent, null, "没有 claim 证据就是 null，不编造");
});

test("readLiveSessions: SQL 别名与驼峰键对齐（真台账上活会话 > 0 则 lane > 0）", { skip: !existsSync(DB) }, () => {
  const Database = require("better-sqlite3");
  const db = new Database(DB, { readonly: true, fileMustExist: true });
  try {
    const live = readLiveSessions(db);
    if (live.sessions.length === 0) return; // 此刻真没活会话：无可判，不是红
    // 第一次实现（SELECT sb.session_id 未起别名）在这里恒 0——钉住它。
    assert.ok(live.sessions[0].sessionId, "session_id 必须以 sessionId 键出现");
    assert.ok(live.sessions[0].taskId, "task_id 必须以 taskId 键出现");
    const out = buildSessionLanes({ ...live, now: Date.now() });
    assert.equal(out.sessions.length, live.sessions.length, "读到的活会话全部成 lane");
  } finally {
    db.close();
  }
});

test("AgentSessionLane 契约：网格要的字段全在", () => {
  const out = buildSessionLanes({
    sessions: [{ sessionId: "s1", taskId: "t1", changeId: "c1", openedAt: 5 }],
    claimedByTask: {},
    startedAtByTask: {},
    now: 10,
  });
  const lane = out.sessions[0];
  for (const key of ["sessionId", "taskId", "changeId", "agent", "harness", "role", "status", "alive", "startedAt"]) {
    assert.ok(key in lane, `AgentSessionLane 缺字段 ${key}`);
  }
});
