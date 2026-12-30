// ── revive-failed.test: 环境级失败复活判据的正负例 ────────────────────────────
import test from "node:test";
import assert from "node:assert/strict";
import { envFailureOf, planRevives } from "./revive-failed.mjs";

const settle = (error) => ({ evidenceRef: { error } });

test("四种环境级签名全部命中", () => {
  assert.equal(envFailureOf(settle("facet chat timed out after 1200000ms"))?.id, "turn-timeout");
  assert.equal(envFailureOf(settle("facet chat exited 1: facet: 未起会话——加 --harness dsh"))?.id, "harness-not-started");
  assert.equal(envFailureOf(settle("facet chat exited SIGTERM: [paths] PLATFORM_DATA_DIR"))?.id, "killed-by-signal");
  assert.equal(envFailureOf(settle("role_product_missing worktree HEAD 越过基线（merge commit / ref 变化）"))?.id, "steward-probe-misattributed");
});

test("Doubao 换号/CDP 不可用/ACP transport/runtime 未就绪均归环境失败可复活", () => {
  assert.equal(envFailureOf(settle("facet chat exited 1: facet: ACP doubao transport failed (rc=1): doubao: Doubao CDP is unavailable at http://127.0.0.1:9225"))?.id, "doubao-cdp-unavailable");
  assert.equal(envFailureOf(settle("facet chat exited 1: facet: ACP doubao transport failed (rc=1): doubao: Doubao local runtime is not ready"))?.id, "doubao-runtime-unavailable");
  assert.equal(envFailureOf(settle("facet chat exited 1: facet: ACP doubao transport failed (rc=1)"))?.id, "acp-transport-failed");
  assert.equal(envFailureOf(settle("facet chat exited 1: MCP servers did not become ready in time"))?.id, "mcp-servers-not-ready");
});

test("负例：真交付失败不命中（worker 自己退 1 且错误与花架无关）", () => {
  assert.equal(envFailureOf(settle("facet chat exited 1: Error: TASK_PLAN_REQUIRED")), null);
  assert.equal(envFailureOf(settle("facet chat exited 1: assertion failed: expected 2 rows")), null);
  assert.equal(envFailureOf(settle("")), null);
  assert.equal(envFailureOf(null), null);
});

test("per-card 上限：同一张卡环境性失败 3 次后不再复活（那是缺陷不是偶发）", () => {
  const cards = [{ taskId: "bl-x--1.1", changeId: "x", status: "failed", lastSettleDetail: settle("facet chat timed out after 1200000ms") }];
  assert.equal(planRevives(cards, { reviveCounts: new Map() }).length, 1);
  assert.equal(planRevives(cards, { reviveCounts: new Map([["bl-x--1.1", 3]]) }).length, 0);
});

test("非 failed 卡与非环境失败卡都不在计划里", () => {
  const cards = [
    { taskId: "bl-a", changeId: "a", status: "done", lastSettleDetail: null },
    { taskId: "bl-b", changeId: "b", status: "failed", lastSettleDetail: settle("Error: boom") },
  ];
  assert.equal(planRevives(cards).length, 0);
});

test("归档 change 的 failed 行不复活（历史不是欠账）", () => {
  const settle = (error) => ({ evidenceRef: { error } });
  const cards = [
    { taskId: "bl-done-long-ago", changeId: "old-change", status: "failed", archived: true, lastSettleDetail: settle("facet chat timed out after 1200000ms") },
    { taskId: "bl-still-owed", changeId: "live-change", status: "failed", lastSettleDetail: settle("facet chat timed out after 1200000ms") },
  ];
  const plan = planRevives(cards);
  assert.equal(plan.length, 1);
  assert.equal(plan[0].taskId, "bl-still-owed");
});
