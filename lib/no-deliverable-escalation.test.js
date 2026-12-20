// Run: node --test lib/no-deliverable-escalation.test.js
//
// tide-no-deliverable-escalation 1.1 的验收：
//   escalation-unit  — 纯函数 shouldEscalateHarness：连续空转 → 换人；有交付/空序列 → 不换；阈值可配。
//   escalation-event — 换人事件的形状与接线：resolveCardHarness 接线后 declared/tiering/
//                      rolePref 都被替换为 claude(via=no-deliverable-escalation)，并带
//                      task.harness_escalated 事件（from = 不换人时会跑的 harness，streak = 连续空转轮数）。
//
// 真实 reason 取值以 `server/tide-convergence.js::classifyConvergence` 为准：
// `opening_only_no_deliverable`。验收口径把同一失败写成 `opening_only`，两种拼写都必须命中。
import test from "node:test";
import assert from "node:assert/strict";

import {
  CONVERGENCE_EVENT,
  DEFAULT_ESCALATION_THRESHOLD,
  ESCALATE_TO,
  ESCALATE_VIA,
  ESCALATABLE_REASONS,
  ESCALATION_EVENT,
  NO_DELIVERABLE_REASON,
  SETTLED_EVENT,
  convergenceReasonsOf,
  decideCardHarness,
  escalateEvent,
  escalationFor,
  isNoDeliverableReason,
  recordEscalationEvent,
  shouldEmitEscalation,
  shouldEscalateHarness,
  trailingNoDeliverableStreak,
} from "./no-deliverable-escalation.js";
// 接线本体：只注入台账读取（listEvents），rolePreferenceFor / tierHarnessForCard 全是真解析器。
import { resolveCardHarness } from "../scripts/tide-run-backlog.mjs";

const conv = (reason, extra = {}) => ({ kind: CONVERGENCE_EVENT, detail: { reason, ...extra } });
const convEvents = (...reasons) => reasons.map((r) => conv(r));
// settle 面：真实 dispatcher 把 turn_timeout 只写在这里（server/tide-dispatch.js
// push 完 round 就 break，早于收敛事件写入），settle reason 是终态 "incomplete"。
const settledWithRounds = (reasons, attempt = 1) => ({
  kind: SETTLED_EVENT,
  attempt,
  detail: {
    reason: "incomplete",
    evidenceRef: {
      runner: "acp",
      attempt,
      rounds: reasons.map((reason, i) => ({ round: i + 1, verdict: "not_converged", reason })),
      turnOutcome: reasons.some((r) => r === "turn_timeout") ? "turn_timeout" : "incomplete",
    },
  },
});

test("reason 真值：classifyConvergence 的 opening_only_no_deliverable 与口径简写 opening_only 都算空转", () => {
  assert.equal(NO_DELIVERABLE_REASON, "opening_only_no_deliverable");
  assert.equal(isNoDeliverableReason("opening_only_no_deliverable"), true);
  assert.equal(isNoDeliverableReason("opening_only"), true);
  assert.equal(isNoDeliverableReason("turn_timeout"), true);
  assert.equal(isNoDeliverableReason("deliverable_observed"), false);
  assert.equal(isNoDeliverableReason(null), false);
  assert.equal(isNoDeliverableReason(undefined), false);
});

test("ESCALATABLE_REASONS 含两族：opening_only_no_deliverable + turn_timeout", () => {
  assert.ok(ESCALATABLE_REASONS.has("opening_only_no_deliverable"));
  assert.ok(ESCALATABLE_REASONS.has("turn_timeout"));
});

test("escalation-unit: [opening_only, opening_only] → true（真值 + 口径简写两种拼写）", () => {
  assert.equal(shouldEscalateHarness([NO_DELIVERABLE_REASON, NO_DELIVERABLE_REASON]), true);
  assert.equal(shouldEscalateHarness(["opening_only", "opening_only"]), true);
});

test("escalation-unit: [turn_timeout, turn_timeout] → true（1.1 自己的死法）", () => {
  assert.equal(shouldEscalateHarness(["turn_timeout", "turn_timeout"]), true);
});

test("escalation-unit: [opening_only, turn_timeout] 混合同族 → true", () => {
  assert.equal(shouldEscalateHarness([NO_DELIVERABLE_REASON, "turn_timeout"]), true);
  assert.equal(shouldEscalateHarness(["turn_timeout", NO_DELIVERABLE_REASON]), true);
});

test("escalation-unit: [opening_only, deliverable] → false（有交付就打断连续空转）", () => {
  assert.equal(shouldEscalateHarness([NO_DELIVERABLE_REASON, "deliverable_observed"]), false);
  assert.equal(shouldEscalateHarness(["opening_only", "deliverable_observed"]), false);
});

test("escalation-unit: 空序列 / 一轮 / 不可观测都不换人", () => {
  assert.equal(shouldEscalateHarness([]), false);
  assert.equal(shouldEscalateHarness([NO_DELIVERABLE_REASON]), false);
  assert.equal(shouldEscalateHarness(["deliverable_unobservable", "deliverable_unobservable"]), false);
  assert.equal(shouldEscalateHarness(undefined), false);
});

test("escalation-unit: 阈值可配——threshold=3 时 2 轮不换、3 轮换", () => {
  assert.equal(DEFAULT_ESCALATION_THRESHOLD, 2);
  const two = [NO_DELIVERABLE_REASON, NO_DELIVERABLE_REASON];
  assert.equal(shouldEscalateHarness(two, { threshold: 3 }), false);
  assert.equal(shouldEscalateHarness([...two, NO_DELIVERABLE_REASON], { threshold: 3 }), true);
  // 只看最近 N 条：更早有过交付不影响「最近 N 轮全空转」。
  assert.equal(shouldEscalateHarness(["deliverable_observed", ...two], { threshold: 2 }), true);
  assert.equal(shouldEscalateHarness(two, { threshold: 0 }), false);
});

test("streak：末尾连续空转轮数（不是只回 threshold）", () => {
  assert.equal(trailingNoDeliverableStreak([]), 0);
  assert.equal(trailingNoDeliverableStreak([NO_DELIVERABLE_REASON]), 1);
  assert.equal(trailingNoDeliverableStreak([NO_DELIVERABLE_REASON, NO_DELIVERABLE_REASON, NO_DELIVERABLE_REASON]), 3);
  assert.equal(trailingNoDeliverableStreak([NO_DELIVERABLE_REASON, "deliverable_observed"]), 0);
  assert.equal(trailingNoDeliverableStreak(null), 0);
});

test("convergenceReasonsOf：双读面——task.convergence ∪ settle 的 evidenceRef.rounds，时间正序，缺 reason 记 null（会打断连续）", () => {
  const events = [
    { kind: "task.claimed", detail: {} },
    conv(NO_DELIVERABLE_REASON, { round: 1 }),
    { kind: CONVERGENCE_EVENT, detail: {} },
    conv(NO_DELIVERABLE_REASON, { round: 3 }),
  ];
  assert.deepEqual(convergenceReasonsOf(events), [NO_DELIVERABLE_REASON, null, NO_DELIVERABLE_REASON]);
  assert.deepEqual(convergenceReasonsOf([]), []);
  assert.deepEqual(convergenceReasonsOf(null), []);
});

test("双读面（1.1 自己的死法）：turn_timeout 只出现在 settle.evidenceRef.rounds 时同样计入", () => {
  // 真实形状：收敛事件面上 0 条，两批 settle 各带一轮 turn_timeout。
  const events = [settledWithRounds(["turn_timeout"], 1), settledWithRounds(["turn_timeout"], 2)];
  assert.deepEqual(convergenceReasonsOf(events), ["turn_timeout", "turn_timeout"]);
  assert.equal(shouldEscalateHarness(convergenceReasonsOf(events)), true);
  assert.equal(trailingNoDeliverableStreak(convergenceReasonsOf(events)), 2);
});

test("双读面去重：同一轮两面都记（非 timeout 轮）只计一次，不虚增 streak", () => {
  // attempt=3：round 1/2 非超时（两面都有），round 3 超时（只有 settle 面）。
  // 真实台账的 task.convergence 带 attempt（recordTaskEvent 顶层字段），与
  // settle 的 evidenceRef.attempt 同源——去重键由此对上。
  const events = [
    { kind: CONVERGENCE_EVENT, attempt: 3, detail: { round: 1, reason: NO_DELIVERABLE_REASON } },
    { kind: CONVERGENCE_EVENT, attempt: 3, detail: { round: 2, reason: NO_DELIVERABLE_REASON } },
    settledWithRounds([NO_DELIVERABLE_REASON, NO_DELIVERABLE_REASON, "turn_timeout"], 3),
  ];
  assert.deepEqual(convergenceReasonsOf(events), [NO_DELIVERABLE_REASON, NO_DELIVERABLE_REASON, "turn_timeout"]);
});

test("双读面不误伤：最终交付的卡（末轮 converged）不触发换人", () => {
  const events = [
    conv(NO_DELIVERABLE_REASON, { round: 1 }),
    conv("converged", { round: 2 }),
    settledWithRounds([NO_DELIVERABLE_REASON, "converged"], 4),
  ];
  assert.equal(shouldEscalateHarness(convergenceReasonsOf(events)), false);
});

test("escalation-event: escalateEvent(taskId, from, streak) 的形状（任务卡 / from / to / 第几轮）", () => {
  assert.deepEqual(escalateEvent("bl-x--1.1", "doubao", 2), {
    kind: "task.harness_escalated",
    detail: {
      taskId: "bl-x--1.1",
      from: "doubao",
      to: "claude-acp",
      streak: 2,
      via: "no-deliverable-escalation",
      reason: "opening_only_no_deliverable",
    },
  });
  // turn_timeout 触发时 reason 记录实际触发原因。
  assert.equal(escalateEvent("t", "doubao", 2, "turn_timeout").detail.reason, "turn_timeout");
  // 缺 from / 非法 streak 不编值。
  assert.equal(escalateEvent("t", null, -1).detail.from, null);
  assert.equal(escalateEvent("t", null, -1).detail.streak, 0);
  assert.equal(ESCALATION_EVENT, "task.harness_escalated");
  assert.equal(ESCALATE_TO, "claude-acp");
});

test("同一段空转只写一次事件：已有更晚的 harness_escalated → emit=false", () => {
  const two = convEvents(NO_DELIVERABLE_REASON, NO_DELIVERABLE_REASON);
  assert.equal(shouldEmitEscalation(two), true);
  assert.equal(shouldEmitEscalation([...two, { kind: ESCALATION_EVENT, detail: {} }]), false);
  // 换人之后又空转了一轮 = 新事实，再写一次。
  assert.equal(
    shouldEmitEscalation([...two, { kind: ESCALATION_EVENT, detail: {} }, conv(NO_DELIVERABLE_REASON)]),
    true,
  );
  assert.equal(shouldEmitEscalation([]), false);
});

test("emit 双读面：timeout 只落 settle 面——换人后再次 timeout 的 settle 仍要再留痕", () => {
  const r1 = settledWithRounds(["turn_timeout"], 1);
  const r2 = settledWithRounds(["turn_timeout"], 2);
  // 无收敛事件的面（1.1 自己的死法）：第一轮就该 emit（旧口径 lastConv=-1 恒 false）。
  assert.equal(shouldEmitEscalation([r1]), true);
  // 换人已留痕 + 又一次 timeout settle = 新事实。
  assert.equal(shouldEmitEscalation([r1, { kind: ESCALATION_EVENT, detail: {} }, r2]), true);
  // 换人后没有新的轮次事实 → 不刷屏。
  assert.equal(shouldEmitEscalation([r1, { kind: ESCALATION_EVENT, detail: {} }]), false);
});

test("decideCardHarness 优先级：换人 > declared > agent > tiered > rolePref > 阶梯主力", () => {
  const ladder = { priority: ["doubao", "claude"] };
  const rolePref = { harness: "codex", via: "role" };
  // 换人压过一切（缺省 escalateTo = ESCALATE_TO = 兜底车道 claude-acp）
  assert.deepEqual(decideCardHarness({ declared: "doubao", rolePref, ladder, escalate: true }), {
    harness: "claude-acp",
    via: "no-deliverable-escalation",
  });
  assert.deepEqual(decideCardHarness({ declared: "doubao", rolePref, ladder, escalate: true, escalateTo: "qwen" }), {
    harness: "qwen",
    via: "no-deliverable-escalation",
  });
  // declared 压过 tiered / rolePref / agent / ladder
  assert.deepEqual(decideCardHarness({ declared: "doubao", rolePref, agent: "kimi", ladder }), {
    harness: "doubao",
    via: "declared",
  });
  // agent 压过 tiered / rolePref
  assert.deepEqual(decideCardHarness({ agent: "gemini-cli", rolePref, ladder }), {
    harness: "gemini-cli",
    via: "agent",
  });
  // 2026-12-20 三车道：tiered 压过 rolePref（有体量分层就按大/小卡落车道）
  assert.deepEqual(decideCardHarness({ tiered: { harness: "doubao-cdp", via: "tiered" }, rolePref, ladder }), {
    harness: "doubao-cdp",
    via: "tiered",
  });
  // 无 tiered 时 rolePref 压过阶梯主力
  assert.deepEqual(decideCardHarness({ rolePref, ladder }), { harness: "codex", via: "role" });
  // 零依据 → 阶梯主力（不写死，随 priority）
  assert.deepEqual(decideCardHarness({ ladder }), { harness: "doubao", via: "ladder" });
  assert.deepEqual(decideCardHarness({ ladder: { priority: ["codex", "qwen"] } }), { harness: "codex", via: "ladder" });
});

test("escalationFor：baseHarness 已是阶梯终点 claude-acp 时不造噪音事件；doubao-cdp 换到下一家 doubao-acp", () => {
  const events = convEvents(NO_DELIVERABLE_REASON, NO_DELIVERABLE_REASON);
  assert.equal(escalationFor({ taskId: "t", events, baseHarness: "claude-acp" }), null);
  const esc = escalationFor({ taskId: "t", events, baseHarness: "doubao-cdp" });
  assert.equal(esc.streak, 2);
  assert.equal(esc.emit, true);
  assert.equal(esc.event.kind, "task.harness_escalated");
  assert.equal(esc.event.detail.from, "doubao-cdp");
  assert.equal(esc.event.detail.to, "doubao-acp");
  assert.equal(escalationFor({ taskId: "t", events: convEvents(NO_DELIVERABLE_REASON), baseHarness: "doubao-cdp" }), null);
});

test("escalation-event: 换人时把事件写给 recordTaskEvent（taskId, kind, {attempt, detail}）；emit=false 不写", () => {
  const events = convEvents(NO_DELIVERABLE_REASON, NO_DELIVERABLE_REASON);
  const esc = escalationFor({ taskId: "bl-x--1.1", events, baseHarness: "doubao-cdp" });
  const writes = [];
  const wrote = recordEscalationEvent((id, kind, opts) => writes.push([id, kind, opts]), {
    taskId: "bl-x--1.1",
    attempt: 3,
    escalation: esc,
  });
  assert.equal(wrote, true);
  assert.deepEqual(writes, [["bl-x--1.1", "task.harness_escalated", {
    attempt: 3,
    detail: escalateEvent("bl-x--1.1", "doubao-cdp", 2, NO_DELIVERABLE_REASON, { to: "doubao-acp" }).detail,
  }]]);

  // 同一段空转已留痕 → 不重复写；没有 recordEvent / 没有 taskId 也不写。
  assert.equal(recordEscalationEvent(() => writes.push("nope"), { taskId: "t", escalation: { ...esc, emit: false } }), false);
  assert.equal(writes.length, 1);
  assert.equal(recordEscalationEvent(null, { taskId: "t", escalation: esc }), false);
  assert.equal(recordEscalationEvent(() => {}, { taskId: "", escalation: esc }), false);
  assert.equal(recordEscalationEvent(() => {}, { taskId: "t", escalation: null }), false);
});

// ── 接线：resolveCardHarness（scripts/tide-run-backlog.mjs）───────────────────
const cardTask = ({ tide = {}, taskId = "bl-x--1.1" } = {}) => ({
  taskId,
  attempt: 3,
  card: { source: { tide }, acceptance: [] },
});
const eventsReader = (events) => (taskId) => (taskId === "bl-x--1.1" ? events : []);

test("接线: declared=doubao + 连续 2 轮空转 → doubao-acp(no-deliverable-escalation)，事件 from=doubao-cdp/streak=2", () => {
  const task = cardTask({ tide: { harness: "doubao", role: "tide-implementer", acceptance: [{ id: "a" }], files: ["lib/a.js"] } });
  const events = convEvents(NO_DELIVERABLE_REASON, NO_DELIVERABLE_REASON);
  const got = resolveCardHarness(task, { listEvents: eventsReader(events) });

  assert.equal(got.harness, "doubao-acp");
  assert.equal(got.via, ESCALATE_VIA);
  assert.equal(got.escalation.streak, 2);
  // 事件就是纯函数 escalateEvent 的产物：runner 落事件时逐字用它。
  assert.deepEqual(got.escalation.event, escalateEvent("bl-x--1.1", "doubao-cdp", 2, NO_DELIVERABLE_REASON, { to: "doubao-acp" }));
  assert.equal(got.escalation.emit, true);
});

test("接线: [turn_timeout, turn_timeout] → 换人，event.reason=turn_timeout", () => {
  const task = cardTask({ tide: { harness: "doubao", role: "tide-implementer" } });
  const events = convEvents("turn_timeout", "turn_timeout");
  const got = resolveCardHarness(task, { listEvents: eventsReader(events) });

  assert.equal(got.harness, "doubao-acp");
  assert.equal(got.via, ESCALATE_VIA);
  assert.equal(got.escalation.event.detail.reason, "turn_timeout");
});

test("接线（双读面）: turn_timeout 只在 settle.evidenceRef.rounds（收敛面 0 条）→ 换人，from=doubao-cdp/streak=2", () => {
  // 2.1 探针夹具的单元版：timeout 路径在收敛事件写入前就 break，事实只留在
  // settle 证据里——只读一个面的判据对这种卡永远不触发（verify r1 的真红）。
  const task = cardTask({ tide: { harness: "doubao", role: "tide-implementer" } });
  const events = [settledWithRounds(["turn_timeout"], 1), settledWithRounds(["turn_timeout"], 2)];
  const got = resolveCardHarness(task, { listEvents: eventsReader(events) });

  assert.equal(got.harness, "doubao-acp");
  assert.equal(got.via, ESCALATE_VIA);
  assert.equal(got.escalation.streak, 2);
  assert.equal(got.escalation.event.detail.from, "doubao-cdp");
  assert.equal(got.escalation.event.detail.to, "doubao-acp");
  assert.equal(got.escalation.event.detail.reason, "turn_timeout");
});

test("接线: [opening_only, deliverable] → 不换人，declared doubao 原样保留", () => {
  const task = cardTask({ tide: { harness: "doubao", role: "tide-implementer" } });
  const got = resolveCardHarness(task, {
    listEvents: eventsReader(convEvents(NO_DELIVERABLE_REASON, "deliverable_observed")),
  });
  assert.equal(got.harness, "doubao-cdp"); // tide-harness-doubao-cdp：旧声明 doubao 归一 doubao-cdp
  assert.equal(got.via, "declared");
  assert.equal(got.escalation, null);
});

test("接线: 空事件 / 无读取器 → 无声明小卡走体量分层 doubao-acp，via=tiered", () => {
  const task = cardTask({ tide: { role: "tide-implementer", acceptance: [{ id: "a" }], files: ["lib/a.js"] } });
  const noEvents = resolveCardHarness(task, { listEvents: eventsReader([]) });
  assert.equal(noEvents.harness, "doubao-acp");
  assert.equal(noEvents.via, "tiered");
  assert.equal(noEvents.escalation, null);
  // raw-acp 路径：listEvents=null 时完全不读台账（不会让记账与执行答出不同 harness）。
  const noReader = resolveCardHarness(task, { listEvents: null });
  assert.equal(noReader.harness, "doubao-acp");
  assert.equal(noReader.escalation, null);
});

test("接线: 三车道分层压过 rolePref（小卡→doubao-acp），空转后换到阶梯下一家 claude-acp", () => {
  const task = cardTask({ tide: { role: "tide-implementer", acceptance: [{ id: "a" }], files: ["lib/a.js"] } });
  // 真实配置带 priority：codex 主、claude 备；rolePrefs implementer=codex。
  // 2026-12-20 三车道：无 declared 的小卡先按体量落 doubao-acp，rolePref 不再压过分层。
  const config = { priority: ["codex", "claude"], rolePrefs: { implementer: { harness: "codex" } } };
  const base = resolveCardHarness(task, { harnessConfig: config, listEvents: eventsReader([]) });
  assert.equal(base.harness, "doubao-acp");
  assert.equal(base.via, "tiered");

  const got = resolveCardHarness(task, {
    harnessConfig: config,
    listEvents: eventsReader(convEvents(NO_DELIVERABLE_REASON, NO_DELIVERABLE_REASON)),
  });
  // 配置阶梯经 canonical 归一：[codex, claude-acp]；doubao-acp 不在该阶梯里 → nextHarness 回落首位 codex。
  assert.equal(got.via, ESCALATE_VIA);
  assert.equal(got.escalation.event.detail.from, "doubao-acp");
  assert.equal(got.escalation.event.detail.to, "codex");
  assert.equal(got.harness, "codex");
});

test("接线: 无 priority 配置时走默认三车道阶梯，小卡 doubao-acp 空转 → 阶梯终点 claude-acp", () => {
  const task = cardTask({ tide: { role: "tide-implementer", acceptance: [{ id: "a" }], files: ["lib/a.js"] } });
  // 只给 rolePrefs 不给 priority：默认阶梯 [doubao-cdp, doubao-acp, claude-acp]；小卡 base=tiered doubao-acp → 下一家 claude-acp。
  const config = { rolePrefs: { implementer: { harness: "codex" } } };
  const got = resolveCardHarness(task, {
    harnessConfig: config,
    listEvents: eventsReader(convEvents(NO_DELIVERABLE_REASON, NO_DELIVERABLE_REASON)),
  });
  assert.equal(got.harness, "claude-acp");
  assert.equal(got.escalation.event.detail.from, "doubao-acp");
});

test("接线: 已经落在 claude-acp 的卡不写换人事件（阶梯终点兜底，也空转 = 卡的问题）", () => {
  const task = cardTask({ tide: { harness: "claude", role: "tide-implementer" } });
  const got = resolveCardHarness(task, {
    listEvents: eventsReader(convEvents(NO_DELIVERABLE_REASON, NO_DELIVERABLE_REASON)),
  });
  assert.equal(got.harness, "claude-acp");
  assert.equal(got.via, "declared");
  assert.equal(got.escalation, null);
});

test("接线: 阈值从调用方透传（3 轮才换）；已留痕的同一段空转 emit=false", () => {
  const task = cardTask({ tide: { harness: "doubao", role: "tide-implementer" } });
  const two = convEvents(NO_DELIVERABLE_REASON, NO_DELIVERABLE_REASON);
  const high = resolveCardHarness(task, { listEvents: eventsReader(two), escalationThreshold: 3 });
  assert.equal(high.harness, "doubao-cdp");
  assert.equal(high.escalation, null);

  const three = resolveCardHarness(task, {
    listEvents: eventsReader([...two, conv(NO_DELIVERABLE_REASON)]),
    escalationThreshold: 3,
  });
  assert.equal(three.harness, "doubao-acp");
  assert.equal(three.escalation.streak, 3);

  const already = resolveCardHarness(task, {
    listEvents: eventsReader([...two, { kind: ESCALATION_EVENT, detail: { from: "doubao", to: "claude" } }]),
  });
  assert.equal(already.harness, "doubao-acp");
  assert.equal(already.escalation.emit, false);
});

test("接线: 台账读取抛错 → 不换人（读不到事实不猜事实），但仍回答旧优先级", () => {
  const task = cardTask({ tide: { harness: "doubao", role: "tide-implementer" } });
  const got = resolveCardHarness(task, {
    listEvents: () => { throw new Error("ledger down"); },
  });
  assert.equal(got.harness, "doubao-cdp");
  assert.equal(got.escalation, null);
});

// ── 环境级秒死即换人（2026-12-16 用户点破：风控后没有任何机制换 harness）──────
import { latestIsEnvDeath, ENV_DEATH_EVENT, ENV_DEATH_REASON } from "./no-deliverable-escalation.js";

test("latestIsEnvDeath：最后一条 retry_capped 是 immediate_death 才为真", () => {
  assert.equal(latestIsEnvDeath([]), false);
  assert.equal(latestIsEnvDeath([{ kind: ENV_DEATH_EVENT, detail: { reason: ENV_DEATH_REASON } }]), true);
  assert.equal(latestIsEnvDeath([{ kind: ENV_DEATH_EVENT, detail: { reason: "other" } }]), false);
  // 秒死之后又跑了一轮正常：不再算环境死（旧事件不追杀）
  assert.equal(latestIsEnvDeath([
    { kind: ENV_DEATH_EVENT, detail: { reason: ENV_DEATH_REASON } },
    { kind: ENV_DEATH_EVENT, detail: { reason: "other" } },
  ]), false);
});

test("escalationFor：一次环境秒死即换人（不等二连空转）", () => {
  const events = [
    { kind: "task.claimed", detail: { role: "tide-implementer", agent: "backlog-doubao" } },
    { kind: "task.settled", detail: { reason: "incomplete", evidenceRef: { rounds: [{ round: 1, reason: null }] } } },
    { kind: ENV_DEATH_EVENT, attempt: 1, detail: { reason: ENV_DEATH_REASON, deaths: 3, harness: "doubao" } },
  ];
  const esc = escalationFor({ taskId: "t1", events, baseHarness: "doubao-cdp" });
  assert.ok(esc, "环境秒死必须触发换人");
  assert.equal(esc.event.detail.reason, ENV_DEATH_REASON);
  assert.equal(esc.event.detail.to, "doubao-acp");
  assert.equal(esc.emit, true, "秒死事件之后必须允许写换人事件");
});

test("负例：已在阶梯终点 claude-acp 上就不重复换人", () => {
  const events = [{ kind: ENV_DEATH_EVENT, detail: { reason: ENV_DEATH_REASON } }];
  assert.equal(escalationFor({ taskId: "t2", events, baseHarness: "claude-acp" }), null);
});


// ── 2026-12-20 用户裁决：大卡 doubao-cdp 不行 → 优先 claude-acp（跳过 doubao-acp）──
test("接线: 大卡（acc>=3）doubao-cdp 空转 → claude-acp，不先掉回 doubao-acp", () => {
  const bigTask = {
    taskId: "bl-x--1.1",
    attempt: 3,
    card: {
      source: { tide: { role: "tide-implementer", acceptance: [{ id: "a1" }, { id: "a2" }, { id: "a3" }] } },
      acceptance: [],
    },
  };
  const got = resolveCardHarness(bigTask, {
    listEvents: eventsReader(convEvents(NO_DELIVERABLE_REASON, NO_DELIVERABLE_REASON)),
  });
  assert.equal(got.harness, "claude-acp");
  assert.equal(got.via, ESCALATE_VIA);
  assert.equal(got.escalation.event.detail.from, "doubao-cdp");
  assert.equal(got.escalation.event.detail.to, "claude-acp");
});

test("接线: 大卡 doubao-cdp 单次 turn_timeout → 快换 claude-acp", () => {
  const bigTask = {
    taskId: "bl-x--1.1",
    attempt: 1,
    card: {
      source: { tide: { role: "tide-implementer", files: ["a.js", "b.js", "c.js", "d.js"] } },
      acceptance: [],
    },
  };
  const got = resolveCardHarness(bigTask, { listEvents: eventsReader(convEvents("turn_timeout")) });
  assert.equal(got.harness, "claude-acp");
  assert.equal(got.via, ESCALATE_VIA);
  assert.equal(got.escalation.event.detail.from, "doubao-cdp");
  assert.equal(got.escalation.event.detail.to, "claude-acp");
});

test("接线: 小卡 doubao-acp 空转仍走原阶梯到 claude-acp（不受大卡规则影响）", () => {
  const smallTask = {
    taskId: "bl-x--1.1",
    attempt: 2,
    card: { source: { tide: { role: "tide-implementer", acceptance: [{ id: "a1" }], files: ["a.js"] } }, acceptance: [] },
  };
  const got = resolveCardHarness(smallTask, {
    listEvents: eventsReader(convEvents(NO_DELIVERABLE_REASON, NO_DELIVERABLE_REASON)),
  });
  assert.equal(got.harness, "claude-acp");
  assert.equal(got.escalation.event.detail.from, "doubao-acp");
  assert.equal(got.escalation.event.detail.to, "claude-acp");
});

test("接线: 配置 priority 含 codex-acp 时，大卡 doubao-cdp 空转 → codex-acp", () => {
  const bigTask = {
    taskId: "bl-x--1.1",
    attempt: 3,
    card: {
      source: { tide: { role: "tide-implementer", acceptance: [{ id: "a1" }, { id: "a2" }, { id: "a3" }] } },
      acceptance: [],
    },
  };
  const got = resolveCardHarness(bigTask, {
    harnessConfig: { priority: ["doubao-cdp", "doubao-acp", "codex-acp"] },
    listEvents: eventsReader(convEvents(NO_DELIVERABLE_REASON, NO_DELIVERABLE_REASON)),
  });
  assert.equal(got.harness, "codex-acp");
  assert.equal(got.escalation.event.detail.from, "doubao-cdp");
  assert.equal(got.escalation.event.detail.to, "codex-acp");
});
