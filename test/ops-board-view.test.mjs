// 机队运维看板的行投影单测（establish-tide-ops-capability）：
// 看板与 ops-cli 必须给同一个答案——同一批读函数，只是换了排列与人读年龄。
// 这里钉住三件事：未在线与退役分开数、坏机器排前面、空表是 empty 而不是 0。
import test from "node:test";
import assert from "node:assert/strict";

import { boardMachines, boardRetired, boardSignals, boardSummary, fmtAgo } from "../lib/ops-board-view.js";
import { BOARD_ABILITY, BOARD_WIDGETS, platformBoardSpec } from "../lib/platform-board-spec.js";
import { BUILTIN_DASHBOARDS } from "../facet/dashboard-catalog.js";

const T0 = 1_800_000_000_000;

function nodesPayload(rows) {
  return { data: rows, sources: [{ id: "ops.nodes", label: "ops.nodes" }], sampledAt: T0 };
}

test("fmtAgo：秒/分/时/天，坏值给 — 而不是 1970 或 NaN", () => {
  assert.equal(fmtAgo(39_000), "39s");
  assert.equal(fmtAgo(60_000), "1m");
  assert.equal(fmtAgo(6.7 * 3600_000), "7h");
  assert.equal(fmtAgo(3 * 24 * 3600_000), "3d");
  assert.equal(fmtAgo(undefined), "—");
  assert.equal(fmtAgo(-1), "—");
});

test("总览：未在线与退役分开计数，判定等级原样透出", () => {
  const out = boardSummary({
    verdict: { data: { level: "ok", items: [{ id: "all-clear", level: "ok" }], acknowledged: [{ nodeId: "a" }, { nodeId: "b" }] } },
    nodes: nodesPayload([{ nodeId: "node-a", state: "online" }, { nodeId: "node-b", state: "online" }, { nodeId: "node-c", state: "silent" }]),
    retired: { data: [{ nodeId: "cheap4" }, { nodeId: "cheap5" }] },
    sampledAt: T0,
  });
  assert.equal(out.data.label, "机队判定");
  assert.equal(out.data.value, "ok");
  assert.match(out.data.hint, /3 台在编/);
  assert.match(out.data.hint, /2 台在线/);
  assert.match(out.data.hint, /1 台未在线/);
  assert.match(out.data.hint, /2 条退役在册/);
  assert.match(out.data.hint, /2 条链断点已结案/);
  // 未在线不能混进退役数里：3 台在编 = 2 在线 + 1 未在线，退役是账本外的结案。
  assert.equal(out.sources.length, 3);
});

test("总览：读面缺字段/缺失时 ok:false + 原因，绝不画 0", () => {
  const noLevel = boardSummary({ verdict: { data: {} }, nodes: nodesPayload([]), retired: { data: [] }, sampledAt: T0 });
  assert.equal(noLevel.ok, false);
  assert.match(noLevel.reason, /level/);
  const noVerdict = boardSummary({ verdict: null, nodes: nodesPayload([]), sampledAt: T0 });
  assert.equal(noVerdict.ok, false);
  assert.match(noVerdict.reason, /ops\.verdict/);
  const noNodes = boardSummary({ verdict: { data: { level: "ok" } }, nodes: null, sampledAt: T0 });
  assert.equal(noNodes.ok, false);
  assert.match(noNodes.reason, /ops\.nodes/);
});

test("逐台：未在线在前；同组里最久没动静的在前；旧事件写清多大年龄", () => {
  const out = boardMachines({
    nodes: nodesPayload([
      { nodeId: "fresh", state: "online", lastHeartbeatAgoMs: 5_000, lastEvent: { kind: "disk.pressure", severity: "info", at: T0 - 5_000 } },
      { nodeId: "old", state: "online", lastHeartbeatAgoMs: 120_000, lastEvent: { kind: "heartbeat.gap", severity: "warn", at: T0 - 6.7 * 3600_000 } },
      { nodeId: "gone", state: "silent", lastHeartbeatAgoMs: 900_000, lastEvent: null, evidenceGap: "agent_no_events", identityStatus: "revoked" },
    ]),
    sampledAt: T0,
  });
  assert.deepEqual(out.data.map((r) => r.node), ["gone", "old", "fresh"]);
  assert.equal(out.data[0].last, "—");
  assert.match(out.data[0].note, /agent_no_events/);
  assert.match(out.data[0].note, /凭据 revoked/);
  assert.equal(out.data[1].last, "heartbeat.gap(warn) 7h前");
  assert.equal(out.data[2].last, "disk.pressure(info) 5s前");
  assert.equal(out.data[2].note, "");
});

test("逐台：空表是 empty + 原因（不是 0 行静默通过）", () => {
  const out = boardMachines({ nodes: nodesPayload([]), sampledAt: T0 });
  assert.equal(out.empty, true);
  assert.match(out.reason, /在编清单为空/);
  const missing = boardMachines({ nodes: null, sampledAt: T0 });
  assert.equal(missing.ok, false);
});

test("需要处理：按 fail → warn → ok 排序；空 items 报 empty", () => {
  const out = boardSignals({
    verdict: { data: { items: [{ id: "a", level: "ok", evidence: "全清" }, { id: "b", level: "fail", evidence: "链断", action: "ack-chain" }, { id: "c", level: "warn", evidence: "静默" }] } },
    sampledAt: T0,
  });
  assert.deepEqual(out.data.map((r) => r.item), ["b", "c", "a"]);
  assert.equal(out.data[0].action, "ack-chain");
  const none = boardSignals({ verdict: { data: { items: [] } }, sampledAt: T0 });
  assert.equal(none.empty, true);
  const broken = boardSignals({ verdict: { data: {} }, sampledAt: T0 });
  assert.equal(broken.ok, false);
});

test("退役在册：最近退的在前；空表说明是「没有退役记录」而不是读不到", () => {
  const out = boardRetired({ retired: { data: [{ nodeId: "cheap4", note: "误注册", retiredAt: T0 - 3600_000 }, { nodeId: "cheap5", note: "误注册", retiredAt: T0 - 60_000 }] }, sampledAt: T0 });
  assert.deepEqual(out.data.map((r) => r.node), ["cheap5", "cheap4"]);
  assert.equal(out.data[0].since, "1m前");
  const noTime = boardRetired({ retired: { data: [{ nodeId: "x", note: "n", retiredAt: null }] }, sampledAt: T0 });
  assert.equal(noTime.data[0].since, "—", "时间坏值只写 —，不写「— 前」");
  const none = boardRetired({ retired: { data: [] }, sampledAt: T0 });
  assert.equal(none.empty, true);
  assert.match(none.reason, /没有退役记录/);
});

test("采样时间没给（null/0/坏值）按现在算，绝不落到 1970", () => {
  // 回归：Number(null) === 0，早先按 isFinite 判会把"没给"当 1970，
  // 于是每条年龄都成负数、整张表全是「—」。
  const now = Date.now();
  const out = boardMachines({
    nodes: nodesPayload([{ nodeId: "a", state: "online", lastHeartbeatAgoMs: 5_000, lastEvent: { kind: "disk.pressure", severity: "info", at: now - 5_000 } }]),
    sampledAt: null,
  });
  assert.match(out.data[0].last, /^disk\.pressure\(info\) \d+s前$/);
  const outZero = boardRetired({ retired: { data: [{ nodeId: "cheap4", note: "n", retiredAt: now - 120_000 }] }, sampledAt: 0 });
  assert.equal(outZero.data[0].since, "2m前");
  const summary = boardSummary({ verdict: { data: { level: "ok", items: [] } }, nodes: nodesPayload([]), retired: { data: [] }, sampledAt: null });
  assert.doesNotMatch(summary.data.hint, /1970/);
  assert.match(summary.data.hint, /采样于 \d{1,2}:\d{2}:\d{2}/);
});

test("看板已在册：builtin:fleet 有 4 个 widget，全部绑 tide-ops-capability 读 op", () => {
  const ids = BUILTIN_DASHBOARDS.map((b) => b.id);
  assert.ok(ids.includes("fleet"), "fleet 必须进 builtin 看板目录");
  assert.equal(BOARD_ABILITY["builtin:fleet"], "tide-ops-capability");
  const widgets = BOARD_WIDGETS["builtin:fleet"];
  assert.equal(widgets.length, 4);
  const spec = platformBoardSpec({ key: "builtin:fleet", id: "fleet", title: "机队运维看板", description: "d", kind: "static" });
  assert.equal(spec.schema, "workbench-spec/1");
  assert.equal(spec.id, "board-fleet");
  const dataGroup = spec.groups.find((g) => g.id === "data");
  assert.equal(dataGroup.widgets.length, 4);
  for (const w of dataGroup.widgets) {
    assert.equal(w.ability, "tide-ops-capability");
    assert.match(w.op, /^ops\.board\./);
  }
  const table = dataGroup.widgets.find((w) => w.op === "ops.board.machines");
  assert.equal(table.type, "table");
  assert.equal(table.rowKey, "node");
  assert.deepEqual(table.columns.map((c) => c.key), ["node", "platform", "state", "since", "last", "note"]);
});
