// ── 运维能力的 ability op 面（establish-tide-ops-capability 4.4）────────────
//
// 会话侧只能通过 ability op 问机器现状（ops.nodes / ops.verdict / ops.nodeEvents /
// ops.identities / ops.actions）。这组断言盯住三件事，任何一条退化会话就"看不见机器"：
//   1. 五个 op 的命名与能力名一致（OPS_ABILITY 前缀），改名字必须一起改；
//   2. 每个 op 都吐 read envelope（{ data | empty, sources, sampledAt }），不是裸数组；
//   3. 账本读不到时如实回 SOURCE_UNAVAILABLE，而不是假装"没有机器"。

import { test } from "node:test";
import assert from "node:assert/strict";

import { createOpsService, OPS_ABILITY } from "../lib/ops-service.js";

function fakeLedger({ workNodes = [], identities = [], events = [], failTables = [] } = {}) {
  const queries = [];
  const query = async (sql, params = []) => {
    queries.push({ sql, params });
    for (const t of failTables) {
      if (new RegExp(`FROM ${t}`, "i").test(sql)) throw new Error(`${t} unavailable`);
    }
    if (/FROM work_nodes/i.test(sql)) return { rows: workNodes };
    if (/FROM node_identities/i.test(sql)) return { rows: identities };
    if (/FROM node_events/i.test(sql)) return { rows: events };
    return { rows: [] };
  };
  return { query, queries };
}

const now = () => Date.parse("2027-01-02T12:00:00Z");
const sampledAt = "2027-01-02T12:00:00.000Z";

test("providers() 暴露且只暴露这十个读面 op（六个账本读面 + 四个看板投影），命名带能力前缀", () => {
  const { query } = fakeLedger();
  const service = createOpsService({ query, now });
  const ops = service.providers();
  assert.deepEqual(Object.keys(ops).sort(), [
    `${OPS_ABILITY}/ops.actionRequests`,
    `${OPS_ABILITY}/ops.actions`,
    // 四个看板投影：只重排上面读面的结果，供本机看板 widget 取数
    // （establish-tide-ops-capability us-ops-fleet-board）。
    `${OPS_ABILITY}/ops.board.machines`,
    `${OPS_ABILITY}/ops.board.retired`,
    `${OPS_ABILITY}/ops.board.signals`,
    `${OPS_ABILITY}/ops.board.summary`,
    `${OPS_ABILITY}/ops.identities`,
    `${OPS_ABILITY}/ops.nodeEvents`,
    `${OPS_ABILITY}/ops.nodes`,
    `${OPS_ABILITY}/ops.verdict`,
  ]);
  for (const [name, fn] of Object.entries(ops)) {
    assert.equal(typeof fn, "function", `${name} 必须是可调用 provider`);
  }
});

test("每个 op 都回 read envelope（有 sources 与 sampledAt，不是裸数组）", async () => {
  const { query } = fakeLedger();
  const service = createOpsService({ query, now });
  const ops = service.providers();
  for (const [name, fn] of Object.entries(ops)) {
    // nodeEvents 是唯一需要参数（nodeId）的 op：缺参时它按 NODE_ID_REQUIRED 拒绝，
    // 那条拒绝本来就不该有 sources。所以这里喂一个 nodeId 再断言 envelope。
    const envelope = await fn({ args: { nodeId: "mac-steward-duty" }, sampledAt });
    assert.equal(typeof envelope, "object", `${name} 必须回对象`);
    assert.ok(Array.isArray(envelope.sources), `${name} 缺 sources（读者无法判断数据来源）`);
    assert.equal(envelope.sampledAt, sampledAt, `${name} 的 sampledAt 必须原样回传`);
  }
});

test("空账本不伪装成有机器：ops.nodes 明确 empty，且不说账本坏了", async () => {
  const { query } = fakeLedger();
  const service = createOpsService({ query, now });
  const ops = service.providers();
  const nodes = await ops[`${OPS_ABILITY}/ops.nodes`]({ sampledAt });
  assert.equal(nodes.empty, true, "没有节点行时必须显式 empty");
  assert.equal(nodes.ok, undefined, "账本可读时不得报 ok:false");
  assert.match(nodes.reason, /没有 node 心跳记录/, "reason 要说清是空而不是坏");
  assert.ok(
    nodes.sources.every((s) => !s.missing),
    `可读的空账本不能被标成 missing：${JSON.stringify(nodes.sources)}`,
  );
  const verdict = await ops[`${OPS_ABILITY}/ops.verdict`]({ sampledAt });
  assert.ok(verdict.data, "verdict 必须带 data");
  assert.equal(verdict.data.level, "unknown", "没数据时判定只能是 unknown，不能装 ok");
  assert.ok(Array.isArray(verdict.data.items) && verdict.data.items.length > 0, "verdict.data.items 要给运维岗一条可行动的条目");
  assert.ok(Array.isArray(verdict.sources) && verdict.sources.length > 0, "判定必须带 sources，否则读者无从复查");
});

test("账本读不到时 ops.nodes 如实 SOURCE_UNAVAILABLE，不退化成空列表", async () => {
  const { query } = fakeLedger({ failTables: ["work_nodes"] });
  const service = createOpsService({ query, now });
  const nodes = await service.providers()[`${OPS_ABILITY}/ops.nodes`]({ sampledAt });
  assert.equal(nodes.ok, false, "读不到账本必须显式 ok:false");
  assert.equal(nodes.code, "SOURCE_UNAVAILABLE");
  assert.match(nodes.reason, /work_nodes/);
});

test("ops.nodeEvents 把调用方参数带进查询（nodeId/since/limit），不静默忽略", async () => {
  const { query, queries } = fakeLedger();
  const service = createOpsService({ query, now });
  const out = await service.providers()[`${OPS_ABILITY}/ops.nodeEvents`]({
    args: { nodeId: "mac-steward-duty", since: "2027-01-02T00:00:00.000Z", limit: 7 },
    sampledAt,
  });
  assert.ok(out);
  const hit = queries.find((q) => /FROM node_events/i.test(q.sql));
  assert.ok(hit, "必须真的查 node_events");
  assert.ok(
    hit.params.includes("mac-steward-duty"),
    `nodeId 必须进查询参数，实际：${JSON.stringify(hit.params)}`,
  );
});
