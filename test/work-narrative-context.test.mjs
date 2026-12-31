// Pure tests for the deterministic agent context pack (work-narrative-context/1).
import test from "node:test";
import assert from "node:assert/strict";
import {
  CONTEXT_TRIM_PRIORITY,
  WORK_NARRATIVE_CONTEXT_SCHEMA,
  buildContextPack,
  buildGoalRoundContext,
  buildNarrativeHarnessPromptSection,
  contextPackRef,
  estimateContextTokens,
  renderContextPackMarkdown,
} from "../lib/work-narrative-context.js";
import { buildGoalRoundWorkCard, resolveGoalWorkConfig } from "../lib/goal-loop-work-adapter.js";

function fixture() {
  const narrative = {
    narrativeId: "goal:g-ctx",
    kind: "goal",
    subjectId: "g-ctx",
    title: "目标：长期协作层",
    objective: "让所有 harness 在开工前拿到确定性上下文包",
    status: "active",
    phase: "local_converging",
    summary: "进行中 · 第 2 轮",
    nextAction: "补齐上下文包注入；验证跨 harness 接力",
    evidence: [
      { kind: "test", label: "单测", value: "npm test" },
      { kind: "file", label: "实现", value: "lib/work-narrative-context.js" },
    ],
    metadata: {
      refs: ["goal:g-ctx", "blueprint:long-term-collaboration"],
      sourceVersion: "2026-12-26T00:00:00.000Z#abc12345",
      fingerprint: "fp:1111222233334444",
      standards: [
        { id: "std-context", version: "2.1.0", status: "active", sourceRef: "openspec/specs/work-narrative/spec.md" },
        { id: "std-draft", version: "9.9.9", status: "draft", sourceRef: "openspec/changes/wip/spec.md" },
      ],
      memoryCitations: [{ ref: "fd-memory:page-ctx-1", title: "上下文包决策" }],
      knowledgeCitations: [{ ref: "knowledge:doc-ctx-2", title: "长期协作指标" }],
      decisions: ["没有引用的断言不应该出现"],
    },
    lastSeq: 9,
    updatedAt: 1_800_000_000_000,
  };
  const events = [
    { eventId: "goal:g-ctx:declared", narrativeId: "goal:g-ctx", seq: 1, kind: "goal_declared", title: "目标声明", occurredAt: 1_799_999_000_000, refs: ["goal:g-ctx"], meta: { sourceVersion: "v1", fingerprint: "fp:1" } },
    { eventId: "goal:g-ctx:decision-1", narrativeId: "goal:g-ctx", seq: 2, kind: "decision", title: "采用 PG-only 持久化", body: "禁止 SQLite 回退", refs: ["adr:pg-only"], occurredAt: 1_799_999_100_000, actor: "owner" },
    { eventId: "goal:g-ctx:blocked-1", narrativeId: "goal:g-ctx", seq: 3, kind: "blocked", title: "等待共享 PG 凭证", occurredAt: 1_799_999_200_000 },
    { eventId: "goal:g-ctx:question-1", narrativeId: "goal:g-ctx", seq: 4, kind: "open_question", title: "是否把接力测试扩到两个 harness？", occurredAt: 1_799_999_300_000 },
    { eventId: "goal:g-ctx:std-1", narrativeId: "goal:g-ctx", seq: 5, kind: "standard_revised", title: "上下文预算口径更新", refs: ["standard:std-context@2.1.0"], occurredAt: 1_799_999_400_000, meta: { standards: [{ id: "std-context", version: "2.1.0", status: "active", sourceRef: "openspec/specs/work-narrative/spec.md" }, { id: "std-draft", version: "9.9.9", status: "draft" }] } },
    { eventId: "goal:g-ctx:mem-1", narrativeId: "goal:g-ctx", seq: 6, kind: "memory_ref", title: "引用长期记忆", refs: ["fd-memory:page-ctx-1", "knowledge:doc-ctx-2"], occurredAt: 1_799_999_500_000 },
    { eventId: "goal:g-ctx:decision-request", narrativeId: "goal:g-ctx", seq: 7, kind: "decision_request", title: "等用户拍板是否拆两期", occurredAt: 1_799_999_600_000 },
  ];
  return { narrative, events };
}

test("context pack is byte-stable for the same state and profile (JSON + Markdown)", () => {
  const { narrative, events } = fixture();
  const opts = { narrative, events, role: "worker", harness: "doubao-acp", tokenBudget: 2400 };
  const a = buildContextPack(opts);
  const b = buildContextPack({ ...opts, narrative: structuredClone(narrative), events: structuredClone(events) });
  assert.equal(JSON.stringify(a), JSON.stringify(b), "same state → byte-identical JSON");
  assert.equal(renderContextPackMarkdown(a), renderContextPackMarkdown(b), "same state → byte-identical Markdown");
  assert.equal(a.schema, WORK_NARRATIVE_CONTEXT_SCHEMA);
  assert.equal(a.narrativeId, "goal:g-ctx");
  assert.match(a.version, /^ctxv:[0-9a-f]{16}$/);
  assert.equal(a.sourceWatermark, "seq:9:updatedAt:1800000000000");
  assert.equal(a.budget.estimatedTokens <= a.budget.tokenBudget, true);
  assert.ok(a.budget.estimatedTokens >= Math.max(estimateContextTokens(JSON.stringify(a)), estimateContextTokens(renderContextPackMarkdown(a))));
  assert.equal(a.profile.profileFallback, true, "default profile explicitly marked fallback");
  assert.equal(a.profile.role, "worker");
  assert.equal(a.profile.harness, "doubao-acp");
});

test("context pack includes cited objective/stage/nextActions/blockers/decisions/openQuestions/standards/memory/knowledge", () => {
  const { narrative, events } = fixture();
  const pack = buildContextPack({ narrative, events, role: "worker", harness: "doubao-acp", profileId: "ent-a", profileVersion: "7", tenantId: "tenant-a" });
  assert.equal(pack.profile.profileId, "ent-a");
  assert.equal(pack.profile.profileVersion, "7");
  assert.equal(pack.profile.tenantId, "tenant-a");
  assert.equal(pack.profile.profileFallback, false);
  assert.match(pack.objective, /确定性上下文包/);
  assert.equal(pack.stage, "local_converging");
  assert.deepEqual(pack.nextActions.map((a) => a.text), ["补齐上下文包注入", "验证跨 harness 接力"]);
  assert.ok(pack.nextActions.every((a) => a.sourceRefs.length > 0));
  assert.ok(pack.blockers.some((b) => b.text.includes("共享 PG 凭证") && b.eventIds.includes("goal:g-ctx:blocked-1")));
  assert.ok(pack.decisions.some((d) => d.text.includes("PG-only") && d.eventIds.includes("goal:g-ctx:decision-1") && d.refs.includes("adr:pg-only")));
  assert.ok(!pack.decisions.some((d) => d.text.includes("没有引用")), "uncited metadata assertion is dropped");
  assert.ok(pack.openQuestions.some((q) => q.question.includes("两个 harness") && q.eventIds.includes("goal:g-ctx:question-1")));
  assert.ok(pack.openQuestions.some((q) => q.question.includes("拆两期") && q.eventIds.includes("goal:g-ctx:decision-request")));
  assert.deepEqual(pack.standards.map((s) => `${s.id}@${s.effectiveVersion}`), ["std-context@2.1.0"], "draft standard excluded; effective version kept");
  assert.equal(pack.standards[0].status, "effective");
  assert.ok(pack.citations.memory.some((c) => c.ref === "fd-memory:page-ctx-1" && c.title === "上下文包决策"));
  assert.ok(pack.citations.knowledge.some((c) => c.ref === "knowledge:doc-ctx-2" && c.title === "长期协作指标"));
  for (const id of ["goal:g-ctx:decision-1", "goal:g-ctx:blocked-1", "goal:g-ctx:question-1", "goal:g-ctx:decision-request", "goal:g-ctx:mem-1", "goal:g-ctx:std-1"]) {
    assert.ok(pack.evidenceEventIds.includes(id), `evidenceEventIds contains ${id}`);
  }
  const md = renderContextPackMarkdown(pack);
  assert.match(md, /适用标准（生效版本）/);
  assert.match(md, /std-context@2\.1\.0/);
  assert.doesNotMatch(md, /std-draft@/);
  assert.match(md, /\[ev:goal:g-ctx:decision-1\]/);
});

test("context pack trims strictly by documented priority and never exceeds tokenBudget", () => {
  const { narrative, events } = fixture();
  const full = buildContextPack({ narrative, events, tokenBudget: 2400 });
  assert.equal(full.budget.trimmed, false);
  assert.deepEqual(full.budget.dropped, {});
  assert.match(renderContextPackMarkdown(full), new RegExp(CONTEXT_TRIM_PRIORITY.join(" > ").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  for (const budget of [600, 500, 400, 300]) {
    const pack = buildContextPack({ narrative, events, tokenBudget: budget });
    const md = renderContextPackMarkdown(pack);
    const weight = Math.max(estimateContextTokens(JSON.stringify(pack)), estimateContextTokens(md));
    assert.ok(weight <= budget, `budget ${budget}: actual ${weight} must not exceed budget`);
    assert.ok(pack.budget.estimatedTokens >= weight, "budget meter is conservative");
    assert.ok(pack.budget.estimatedTokens <= budget, "budget meter itself stays within budget");
    assert.equal(pack.budget.tokenBudget, Math.max(300, budget), "effective budget respects requested or documented minimum");
    assert.equal(pack.budget.trimmed, true, `budget ${budget} trims something`);
    assert.ok((pack.budget.dropped.memoryKnowledge || 0) >= 1, "lowest priority memory/knowledge dropped first");
    assert.ok(Object.values(pack.budget.dropped).every((n) => n > 0), "dropped counter is sparse (only non-zero keys)");
    // Higher-value sections must still be present when a lower one was dropped.
    if ((pack.budget.dropped.decisions || 0) > 0) assert.ok((pack.budget.dropped.memoryKnowledge || 0) > 0 && (pack.budget.dropped.evidence || 0) > 0);
  }
  const tight = buildContextPack({ narrative, events, tokenBudget: 500 });
  assert.ok(tight.decisions.length >= 1, "decisions (higher priority than evidence/memory) survive at 500");
  assert.equal(tight.budget.dropped.memoryKnowledge, 2);
});

test("same state under two harnesses reports the same goal/nextActions/decisions; prompt section cites the pack", () => {
  const { narrative, events } = fixture();
  const acp = buildContextPack({ narrative, events, role: "worker", harness: "doubao-acp", tokenBudget: 1600 });
  const cdp = buildContextPack({ narrative, events, role: "worker", harness: "doubao-cdp", tokenBudget: 1600 });
  assert.equal(acp.objective, cdp.objective);
  assert.deepEqual(acp.nextActions.map((a) => a.text), cdp.nextActions.map((a) => a.text));
  assert.deepEqual(acp.decisions.map((d) => d.text), cdp.decisions.map((d) => d.text));
  assert.deepEqual(acp.evidenceEventIds, cdp.evidenceEventIds);
  const ref = contextPackRef(acp);
  assert.equal(ref.narrativeId, "goal:g-ctx");
  assert.equal(ref.contextPackVersion, acp.version);
  assert.equal(ref.harness, "doubao-acp");
  const section = buildNarrativeHarnessPromptSection(acp);
  assert.match(section, /智能体长期协作上下文包/);
  assert.match(section, /goal:g-ctx/);
  assert.match(section, new RegExp(acp.version));
  assert.match(section, /写回要求/);
});

test("Goal Loop work card embeds the narrative context pack + prompt reference deterministically", () => {
  const goal = {
    goalId: "g-card-ctx",
    status: "active",
    updatedAt: 1_800_000_000_000,
    contract: {
      schema: "goal-loop/1",
      goalId: "g-card-ctx",
      title: "长期协作层",
      objective: "上下文包进入 Goal Loop 工作卡",
      definitionOfDone: ["卡片携带 narrativeContext"],
      nonGoals: [],
      candidates: [
        { id: "c1", title: "实现上下文包", description: "构建确定性上下文包", evidence: ["lib/work-narrative-context.js"], value: 5, riskReduction: 4, cost: 2 },
      ],
      standards: [{ id: "std-context", version: "2.1.0", status: "active", sourceRef: "openspec/specs/work-narrative/spec.md" }],
    },
  };
  const round = {
    roundId: "r-1",
    roundNumber: 1,
    candidateId: "c1",
    status: "local_converging",
    localAttempts: 1,
    ciRetries: 0,
    events: [{ type: "local_red", note: "context test failed" }, { type: "decision", note: "保持 PG-only" }],
  };
  const config = {
    ...resolveGoalWorkConfig({ goal, repoRoot: "/tmp", flags: { localCommand: "true" }, env: {} }),
    packsDirExists: false,
    allowedHarnesses: [],
    space: "tide",
  };
  const card = buildGoalRoundWorkCard({ goal, round, config, now: 1_800_000_000_000 });
  assert.ok(card.input.narrativeContext, "work card carries narrativeContext");
  assert.equal(card.input.narrativeContext.schema, "work-narrative-context/1");
  assert.equal(card.input.narrativeContext.narrativeId, "goal:g-card-ctx");
  assert.match(card.input.narrativeContext.contextPackVersion, /^ctxv:/);
  assert.equal(card.input.narrativeContext.pack.schema, "work-narrative-context/1");
  assert.match(card.input.prompt, /## 叙事上下文包引用/);
  assert.match(card.input.prompt, /contextPackVersion：ctxv:/);
  assert.match(card.input.prompt, /facet narrative context --id goal:g-card-ctx/);
  assert.match(card.input.prompt, /不要向用户重复询问上下文中已有答案的背景/);
  // No wall clock leaks into the pack.
  const again = buildGoalRoundContext({ goal, round, role: "worker", tokenBudget: config.contextTokenBudget });
  const card2 = buildGoalRoundWorkCard({ goal, round, config, now: 1_800_000_123_456 });
  assert.equal(JSON.stringify(card.input.narrativeContext.pack), JSON.stringify(card2.input.narrativeContext.pack));
  assert.equal(JSON.stringify(card.input.narrativeContext.pack), JSON.stringify(again));
});
