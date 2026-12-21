// Tests for the agent-level harness layer (openspec: add-agent-harness-layer 1.1).
// Run: node --test scripts/test-agent-harness-layer.mjs
//
// 覆盖三面：
//   1. resolveAgentHarness 纯函数——四级优先级的四个分支 + model 跟随 + 空输入；
//   2. dispatch 接线 resolveCardHarness——agent 层填卡空档、卡声明零变化、换人压过声明；
//   3. pack manifest 校验——合法声明通过、模型族错配 model_mismatch、未声明零影响。
import test from "node:test";
import assert from "node:assert/strict";

import { resolveAgentHarness } from "./lib/agent-harness-layer.mjs";
import { validatePackManifest } from "../lib/pack-manifest.js";
import {
  CONVERGENCE_EVENT,
  DEFAULT_ESCALATION_THRESHOLD,
  ESCALATE_VIA,
  NO_DELIVERABLE_REASON,
} from "../lib/no-deliverable-escalation.js";
// 接线本体：与 lib/no-deliverable-escalation.test.js 同一入口（真解析器，不 mock tiering/rolePref）。
import { resolveCardHarness } from "./tide-run-backlog.mjs";

// ── 1. 纯函数 ────────────────────────────────────────────────────────────────

test("resolveAgentHarness: 卡声明压过 agent/tiered/run → via=card", () => {
  const got = resolveAgentHarness({ card: { harness: "claude" }, agent: { harness: "doubao" }, tiered: "doubao", run: "doubao" });
  assert.deepEqual(got, { harness: "claude", via: "card", model: null });
});

test("resolveAgentHarness: agent 声明填卡未声明的空档并压过 tiered/run → via=agent", () => {
  const got = resolveAgentHarness({ card: null, agent: { harness: "claude" }, tiered: "doubao", run: "doubao" });
  assert.deepEqual(got, { harness: "claude", via: "agent", model: null });
});

test("resolveAgentHarness: 卡与 agent 均未声明且 tiered=null → run 默认（负向对照，与今天一致）", () => {
  const got = resolveAgentHarness({ card: null, agent: null, tiered: null, run: "doubao" });
  assert.deepEqual(got, { harness: "doubao", via: "run", model: null });
});

test("resolveAgentHarness: tiered 压过 run（object 与裸名两种形态都收）", () => {
  assert.deepEqual(
    resolveAgentHarness({ card: null, agent: null, tiered: { harness: "claude", via: "tiered" }, run: "doubao" }),
    { harness: "claude", via: "tiered", model: null },
  );
  assert.deepEqual(
    resolveAgentHarness({ card: null, agent: null, tiered: "claude", run: "doubao" }),
    { harness: "claude", via: "tiered", model: null },
  );
});

test("resolveAgentHarness: model 跟随生效 harness（via=agent → agent.model_family）", () => {
  const got = resolveAgentHarness({ card: null, agent: { harness: "claude", model_family: "fable" }, tiered: "doubao", run: "doubao" });
  assert.deepEqual(got, { harness: "claude", via: "agent", model: "fable" });
});

test("resolveAgentHarness: 空参数不抛（纯函数，无 IO 依赖）", () => {
  assert.deepEqual(resolveAgentHarness(), { harness: null, via: "run", model: null });
  assert.deepEqual(resolveAgentHarness({}), { harness: null, via: "run", model: null });
});

// ── 2. dispatch 接线：resolveCardHarness ─────────────────────────────────────

const cardTask = ({ tide = {}, taskId = "bl-x--1.1", acceptance = [] } = {}) => ({
  taskId,
  attempt: 1,
  card: { source: { tide }, acceptance },
});
const bigCard = () => cardTask({ acceptance: [{ id: "a" }, { id: "b" }, { id: "c" }] }); // ≥3 → 大卡保护 claude
const convEvents = (n) => Array.from({ length: n }, () => ({ kind: CONVERGENCE_EVENT, detail: { reason: NO_DELIVERABLE_REASON } }));
const eventsReader = (events) => (taskId) => (taskId === "bl-x--1.1" ? events : []);

test("接线: 卡未声明 + agent 声明 claude 压过档位兜底 → claude-acp(agent)（别名归一）", () => {
  const got = resolveCardHarness(cardTask(), { agentDecl: { harness: "claude" } });
  assert.deepEqual({ harness: got.harness, via: got.via }, { harness: "claude-acp", via: "agent" });
});

test("接线: 卡声明保持零变化（agent 声明不覆盖卡）→ doubao(declared)", () => {
  const got = resolveCardHarness(cardTask({ tide: { harness: "doubao" } }), { agentDecl: { harness: "claude" } });
  assert.deepEqual({ harness: got.harness, via: got.via }, { harness: "doubao-cdp", via: "declared" });
});

test("接线: agent 声明按 D1 顺序压过大卡 claude 保护（agent > tiered）", () => {
  const got = resolveCardHarness(bigCard(), { agentDecl: { harness: "doubao" } });
  assert.deepEqual({ harness: got.harness, via: got.via }, { harness: "doubao-cdp", via: "agent" });
});

test("接线: 无 agentDecl → 空卡小卡走体量分层 doubao-acp(tiered)（三车道）", () => {
  const got = resolveCardHarness(cardTask(), {});
  assert.deepEqual({ harness: got.harness, via: got.via }, { harness: "doubao-acp", via: "tiered" });
});

test("接线: 空转换人压过 agent 层（事实 > 声明）：agent doubao→base doubao-cdp，换到阶梯下一家 doubao-acp", () => {
  const got = resolveCardHarness(cardTask(), {
    agentDecl: { harness: "doubao" },
    listEvents: eventsReader(convEvents(DEFAULT_ESCALATION_THRESHOLD)),
  });
  assert.deepEqual({ harness: got.harness, via: got.via }, { harness: "doubao-acp", via: ESCALATE_VIA });
  assert.equal(got.escalation.event.detail.from, "doubao-cdp");
  assert.equal(got.escalation.event.detail.to, "doubao-acp");
});

test("接线: disabledHarnesses=[doubao-cdp] → 大卡与声明 doubao 都落 doubao-acp；换人落到 codex-acp", () => {
  const cfg = { priority: ["doubao-acp", "codex-acp", "claude-acp"], disabledHarnesses: ["doubao-cdp"] };
  const big = resolveCardHarness(bigCard(), { harnessConfig: cfg });
  assert.deepEqual({ harness: big.harness, via: big.via }, { harness: "doubao-acp", via: "tiered" });
  const declared = resolveCardHarness(cardTask({ tide: { harness: "doubao" }, acceptance: [{ id: "a" }, { id: "b" }, { id: "c" }] }), { harnessConfig: cfg });
  assert.deepEqual({ harness: declared.harness, via: declared.via }, { harness: "doubao-acp", via: "declared" });
  const escalated = resolveCardHarness(bigCard(), { harnessConfig: cfg, listEvents: eventsReader(convEvents(DEFAULT_ESCALATION_THRESHOLD)) });
  assert.equal(escalated.harness, "codex-acp");
  assert.equal(escalated.escalation.event.detail.from, "doubao-acp");
  assert.equal(escalated.escalation.event.detail.to, "codex-acp");
});

// ── 3. pack manifest 校验 ────────────────────────────────────────────────────

const manifestWithAgent = (agent) => ({
  name: "p",
  description: "d",
  skills: [{ name: "s1", description: "x", content: "body" }],
  mcpServers: [],
  agents: [{ id: "tide-proposer", name: "提案岗", persona: "你是提案岗", ...agent }],
});
const codes = (errs) => errs.map((e) => e.code);

test("pack manifest: 合法 agent harness+model_family 声明通过", () => {
  assert.deepEqual(validatePackManifest(manifestWithAgent({ harness: "claude", model_family: "fable" })), []);
});

test("pack manifest: 模型族错配被拒（fable 给 doubao）→ model_mismatch 点名字段", () => {
  const errs = validatePackManifest(manifestWithAgent({ harness: "doubao", model_family: "fable" }));
  assert.ok(codes(errs).includes("model_mismatch"), `codes: ${codes(errs)}`);
  assert.ok(errs.some((e) => e.entry === "agents[0].model_family"), `entries: ${errs.map((e) => e.entry)}`);
});

test("pack manifest: 未知 harness 名被拒 → harness_unknown", () => {
  const errs = validatePackManifest(manifestWithAgent({ harness: "nope" }));
  assert.ok(codes(errs).includes("harness_unknown"), `codes: ${codes(errs)}`);
});

test("pack manifest: agent 块只有 id/name（未声明）→ 零影响", () => {
  assert.deepEqual(validatePackManifest(manifestWithAgent({})), []);
});

test("pack manifest: model_family 无 harness → 明确拒绝（不静默成空转声明）", () => {
  const errs = validatePackManifest(manifestWithAgent({ model_family: "fable" }));
  assert.ok(codes(errs).includes("agent_model_family_without_harness"), `codes: ${codes(errs)}`);
});
