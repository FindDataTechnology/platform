// 二〇二六年十二月三十日那次“内核收口”：三件容易被说成“已经支持”的事情，
// 用引擎的公开面（declare / tick / settle）逐条钉住。
//
//   1. 计划 → 工作卡：execution-plan/1 的 needs 边原样落进内核依赖闸门，
//      第一波立刻到期、后续波次靠上游 committed 放行（内容/视频计划不必挤进
//      代码台账才有顺序）。
//   2. 执行器自报失败 → 判定绝不为绿：验收断言碰巧通过也不能把一次
//      “额度已用完”结算成 committed。
//   3. 严格验收（可选）：跑 harness 的卡必须带至少一条产物型断言。
//
//   额度耗尽独立成类且不重试，也在第 2 条里一并钉住（failureClass 透传）。

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import { createWorkEngine, settleVerdict, validateRunCard, createSessionHarnessExecutor, ARTIFACT_ACCEPTANCE_KINDS } from "../packages/facet-kernel/src/work.js";
import { planToRunCards, materializePlanToWork } from "../server/execution-plan-work.js";

const T0 = Date.parse("2026-12-30T00:00:00.000Z");
const MIN = 60_000;

/** 一张最小可用计划：两卡一串 + 一张自动 merge。 */
function samplePlan(overrides = {}) {
  return {
    schema: "execution-plan/1",
    planId: "promo-v1",
    goalId: "goal-promo",
    title: "宣传片 v1",
    objective: "做一支 45 秒竖屏宣传片",
    acceptance: ["成片 out/promo-v1.mp4 存在，45 秒竖版"],
    executionMode: "multi_session",
    roles: [
      { id: "writer", kind: "implementer", pack: "promo", permissions: [{ resource: "out/script.md", actions: ["read", "create", "update"] }] },
      { id: "editor", kind: "implementer", pack: "promo", permissions: [{ resource: "out/promo-v1.mp4", actions: ["read", "create", "update"] }] },
      { id: "boss", kind: "steward", pack: "promo", permissions: [{ resource: "out/*", actions: ["read", "create", "update", "delete"] }] },
    ],
    clusters: [{ id: "script", title: "脚本" }, { id: "edit", title: "剪辑" }],
    cards: [
      {
        id: "script",
        title: "写脚本与分镜",
        kind: "implement",
        role: "writer",
        cluster: "script",
        approach: "按三个去品牌名钩子各写一版 3 秒开场",
        files: ["out/script.md"],
        acceptance: [{ id: "script-file", kind: "artifact-exists", target: "out/script.md" }],
        needs: [],
      },
      {
        id: "edit",
        title: "按脚本剪第一版",
        kind: "implement",
        role: "editor",
        cluster: "edit",
        approach: "照脚本剪 45 秒竖版，字幕压边",
        files: ["out/promo-v1.mp4"],
        acceptance: [{ id: "mp4", kind: "artifact-exists", target: "out/promo-v1.mp4" }],
        needs: ["script"],
      },
    ],
    merge: {
      mode: "auto",
      title: "合并交付",
      role: "boss",
      after: ["script", "edit"],
      acceptance: [{ id: "final", kind: "artifact-exists", target: "out/promo-v1.mp4" }],
    },
    budget: { maxConcurrent: 2 },
    ...overrides,
  };
}

/** 记录执行顺序的桩执行器；`fail` 里的卡自报失败。 */
function stubExecutor({ fail = new Set(), delayMs = 1 } = {}) {
  const started = [];
  return {
    started,
    executor: {
      name: "stub",
      kind: "harness",
      capabilities: [],
      async execute(task) {
        started.push(task.id);
        await new Promise((r) => setTimeout(r, delayMs));
        if (fail.has(task.id)) return { success: false, output: "", facts: {}, error: "boom" };
        // 一张真的交了产物的卡：artifact-exists 只看 evidence.artifacts
        const artifacts = (task.card?.acceptance ?? [])
          .filter((a) => a.kind === "artifact-exists" && a.target)
          .map((a) => ({ path: a.target, bytes: 1024 }));
        return { success: true, output: `${task.id} done`, facts: {}, artifacts };
      },
    },
  };
}

test("plan→work: 卡片携带 needs 边、第一波立刻到期、merge 挂在最后一波", () => {
  const { cards, idByPlanCard, mergeId } = planToRunCards(samplePlan(), { space: "content:promo", now: T0 });
  assert.equal(cards.length, 3, "两卡 + merge");
  assert.equal(idByPlanCard.script, "promo-v1--script");
  assert.equal(mergeId, "promo-v1--merge");
  assert.deepEqual(cards[0].needs, []);
  assert.deepEqual(cards[1].needs, ["promo-v1--script"], "计划里的顺序落成内核依赖边");
  assert.equal(cards[1].cadence.at, new Date(T0 + 2000).toISOString(), "计划内所有卡共用同一个到期点");
  assert.ok(cards.every((c) => c.space === "content:promo"), "卡按 space 隔离，不落 default");
  assert.ok(cards.every((c) => c.input.prompt.includes("宣传片")), "提示词带计划级上下文");
  assert.deepEqual(cards[2].needs, ["promo-v1--script", "promo-v1--edit"], "merge 等全部实现卡");
});

test("plan→work: 缺 space / 无引擎都直接报错，不静默落进 default", () => {
  assert.throws(() => planToRunCards(samplePlan(), { now: T0 }), /space/);
  assert.throws(() => materializePlanToWork(samplePlan(), { space: "content:promo", now: T0 }), /work engine/);
});

test("plan→work: 物化进工作台账后，第二波要等第一波 committed；重复物化幂等", async () => {
  const store = createWorkStore({ backend: "memory" });
  const { executor, started } = stubExecutor();
  const engine = createWorkEngine({ store, space: "content:promo", holder: "A", executors: [executor], slots: 3 });

  const first = materializePlanToWork(samplePlan(), { engine, space: "content:promo", now: T0, atDelayMs: 2_000 });
  assert.equal(first.created.length, 3);
  assert.equal(first.skipped.length, 0);

  const again = materializePlanToWork(samplePlan(), { engine, space: "content:promo", now: T0, atDelayMs: 2_000 });
  assert.equal(again.created.length, 0, "重复 import 不重复建卡");
  assert.equal(again.skipped.length, 3);

  const tick1 = await engine.tick(T0 + 2_000);
  assert.deepEqual(started, ["promo-v1--script"], "只有第一波跑了");
  assert.ok(
    tick1.skipped.some((s) => s.taskId === "promo-v1--edit" && s.reason === "upstream_pending"),
    "被依赖闸门挡住的原因要报出来",
  );
  assert.equal(engine.get("promo-v1--script").state, "committed");

  await engine.tick(T0 + 3_000);
  assert.deepEqual(started, ["promo-v1--script", "promo-v1--edit"], "上游提交后下一 tick 自动放行");
  assert.equal(engine.get("promo-v1--edit").state, "committed");

  await engine.tick(T0 + 4_000);
  assert.equal(engine.get("promo-v1--merge").state, "committed", "merge 在最后一波之后才跑");
});

test("plan→work: 同一计划落到另一个 space 时报冲突，不装作已就位", () => {
  const store = createWorkStore({ backend: "memory" });
  const a = createWorkEngine({ store, space: "content:a", holder: "A" });
  const b = createWorkEngine({ store, space: "content:b", holder: "B" });
  materializePlanToWork(samplePlan(), { engine: a, space: "content:a", now: T0 });
  assert.throws(
    () => materializePlanToWork(samplePlan(), { engine: b, space: "content:b", now: T0 }),
    (err) => err.code === "PLAN_WORK_SPACE_CONFLICT",
    "卡 id 全局唯一，跨 space 重复物化必须报出来",
  );
});

test("结算地板：执行器自报失败，验收碰巧通过也判 fail", async () => {
  // 裸验收判定会放行（输出里确实有 done），结算判定必须拦住。
  const acceptance = [{ id: "said-done", kind: "output-contains", expect: "done" }];
  const evidence = {
    success: false,
    output: "script done",
    error: "额度已用完，请充值后再试",
    failureClass: "quota_exhausted",
    retryable: false,
    facts: { failureClass: "quota_exhausted" },
  };
  const raw = settleVerdict(acceptance, { ...evidence, success: true });
  assert.equal(raw.outcome, "pass", "前提：断言本身是通过的");

  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({
    store,
    holder: "A",
    space: "content:promo",
    executors: [{
      name: "quota",
      kind: "tool",
      capabilities: [],
      async execute() { return evidence; },
    }],
  });
  engine.declare({
    schema: "run-card/1",
    id: "quota-card",
    input: { prompt: "写脚本" },
    requires: { kinds: ["tool"], capabilities: [] },
    acceptance,
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    cadence: { at: new Date(T0 + MIN).toISOString() },
    space: "content:promo",
  }, { now: T0 });

  await engine.tick(T0 + MIN);
  const task = engine.get("quota-card");
  assert.equal(task.lastRunState, "predicate_failed", "自报失败绝不结算成 committed");
  // 额度类失败不是「这张卡做错了」：一次性卡撞上额度会按短冷却重排同一张卡，
  // 所以这里看到的是 pending + 失败结论，而不是永久终态（见 quota-rearm 用例）。
  assert.equal(task.state, "pending", "额度失败按短冷却重排，不永久判死");
  assert.equal(task.failureClass, "quota_exhausted", "额度耗尽保留独立失败类");
  assert.equal(task.failureRetryable, false, "额度耗尽不当作可重试抖动");
  const verdict = task.evidence.verdict;
  assert.equal(verdict.outcome, "fail");
  assert.ok(verdict.failed.some((f) => f.kind === "executor-self-report"), "失败来源写在失败项里");
  assert.equal(verdict.floor.failureClass, "quota_exhausted");
});

test("严格验收：校验函数本身不预设口径，明确要求时才拒弱验收", () => {
  const weak = {
    schema: "run-card/1",
    id: "weak",
    input: { prompt: "写脚本" },
    requires: { kinds: ["harness"], capabilities: [] },
    acceptance: [{ id: "judged", kind: "llm-judged", rubric: "看起来不错" }],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    cadence: { at: new Date(T0 + MIN).toISOString() },
    space: "content:promo",
  };
  // validateRunCard 是校验原语，默认不做策略判断；策略在引擎层（默认开）。
  assert.doesNotThrow(() => validateRunCard(weak));

  assert.throws(
    () => validateRunCard(weak, { strictAcceptance: true }),
    (err) => err.code === "CARD_WEAK_ACCEPTANCE",
  );
  // 豁免列表里的 space 放行
  assert.doesNotThrow(() => validateRunCard(weak, { strictAcceptance: true, strictAcceptanceExemptSpaces: ["content:promo"] }));
  // 带产物断言就放行
  assert.doesNotThrow(() => validateRunCard({
    ...weak,
    acceptance: [...weak.acceptance, { id: "file", kind: "artifact-exists", target: "out/script.md" }],
  }, { strictAcceptance: true }));
  // 工具卡（非 harness）不在此闸门范围内
  assert.doesNotThrow(() => validateRunCard({ ...weak, requires: { kinds: ["tool"], capabilities: [] } }, { strictAcceptance: true }));
});

test("严格验收：引擎默认就收紧，豁免列表与全局关闭都真的生效", () => {
  const store = createWorkStore({ backend: "memory" });
  const weakCard = (space, id) => ({
    schema: "run-card/1",
    id,
    input: { prompt: "x" },
    requires: { kinds: ["harness"], capabilities: [] },
    acceptance: [{ id: "judged", kind: "llm-judged", rubric: "ok" }],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    cadence: { at: new Date(T0 + MIN).toISOString() },
    space,
  });

  // 默认：任何 space 的 harness 弱验收卡都拒收
  const strictDefault = createWorkEngine({ store, space: "content:promo", holder: "A" });
  const isWeak = (err) => err.code === "CARD_WEAK_ACCEPTANCE";
  assert.throws(() => strictDefault.declare(weakCard("content:promo", "w1"), { now: T0 }), isWeak);
  assert.throws(() => strictDefault.declare(weakCard("tide", "w2"), { now: T0 }), isWeak, "没有“代码 space 例外”这种暗门");

  // 豁免某个 space：只放行它
  const exempt = createWorkEngine({ store, space: "legacy:lane", holder: "B", strictAcceptanceExemptSpaces: ["legacy:lane"] });
  assert.ok(exempt.declare(weakCard("legacy:lane", "w3"), { now: T0 }), "豁免 space 照旧可声明");
  assert.throws(
    () => exempt.declare(weakCard("content:promo", "w4"), { now: T0 }),
    (err) => err.code === "CARD_WEAK_ACCEPTANCE",
  );

  // 全局关闭：退回旧行为
  const off = createWorkEngine({ store, space: "content:promo", holder: "C", strictAcceptance: false });
  assert.ok(off.declare(weakCard("content:promo", "w5"), { now: T0 }), "显式关闭后不拦");

  // 带产物断言始终放行（包括默认收紧的引擎）
  const good = weakCard("content:promo", "w6");
  good.acceptance = [...good.acceptance, { id: "mp4", kind: "artifact-exists", target: "out/x.mp4" }];
  assert.ok(strictDefault.declare(good, { now: T0 }));
});

test("产物层验收：content 线只认产物型断言（artifact-exists / file-contains）", () => {
  const card = (space, id, acceptance) => ({
    schema: "run-card/1",
    id,
    input: { prompt: "出片" },
    requires: { kinds: ["harness"], capabilities: [] },
    acceptance,
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    cadence: { at: new Date(T0 + MIN).toISOString() },
    space,
  });
  const outputOnly = [{ id: "said", kind: "output-contains", expect: "done" }];
  const withArtifact = [...outputOnly, { id: "mp4", kind: "artifact-exists", target: "out/promo.mp4" }];
  const isNonArtifact = (err) => err.code === "CARD_NON_ARTIFACT_ACCEPTANCE";
  assert.deepEqual([...ARTIFACT_ACCEPTANCE_KINDS].sort(), ["artifact-exists", "file-contains"], "自报类断言不算产物断言");

  // 默认引擎：content 线拒 output-contains-only，收 artifact-exists
  const content = createWorkEngine({ store: createWorkStore({ backend: "memory" }), space: "content", holder: "A" });
  assert.throws(() => content.declare(card("content", "c-weak", outputOnly), { now: T0 }), isNonArtifact);
  assert.throws(
    () => content.declare(card("content", "c-cmd", [{ id: "cmd", kind: "command-succeeds" }]), { now: T0 }),
    isNonArtifact,
    "command-succeeds 是执行器自报，不算产物",
  );
  assert.ok(content.declare(card("content", "c-good", withArtifact), { now: T0 }));

  // 其它 space 不受产物层约束（仍在严格验收第一层里）
  const other = createWorkEngine({ store: createWorkStore({ backend: "memory" }), space: "content:promo", holder: "B" });
  assert.ok(other.declare(card("content:promo", "p-ok", outputOnly), { now: T0 }));

  // 显式把别的 space 纳入产物层，或关掉这一层
  const widened = createWorkEngine({ store: createWorkStore({ backend: "memory" }), space: "content:promo", holder: "C", strictAcceptanceArtifactSpaces: ["content", "content:promo"] });
  assert.throws(() => widened.declare(card("content:promo", "p-weak", outputOnly), { now: T0 }), isNonArtifact);
  const noTier = createWorkEngine({ store: createWorkStore({ backend: "memory" }), space: "content", holder: "D", strictAcceptanceArtifactSpaces: [] });
  assert.ok(noTier.declare(card("content", "c-off", outputOnly), { now: T0 }));
});

test("artifact-exists：harness 会话没有 JSON-RPC artifacts 清单，按 facts.workspace 里的真实文件判", async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "facet-artifact-ws-"));
  fs.mkdirSync(path.join(ws, "out"), { recursive: true });
  fs.writeFileSync(path.join(ws, "out", "promo.mp4"), "fake video bytes");
  fs.writeFileSync(path.join(ws, "out", "empty.bin"), "");
  fs.writeFileSync(path.join(ws, "out", "notes.txt"), "storyboard done");

  const cardFor = (id, acceptance) => ({
    schema: "run-card/1",
    id,
    input: { prompt: "出片" },
    requires: { kinds: ["harness"], capabilities: [] },
    acceptance,
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    cadence: { at: new Date(T0 + MIN).toISOString() },
    space: "content",
  });
  // 一个复刻真实 harness 执行器行为的会话：不产出 artifacts，只有 facts.workspace
  const workspaceExecutor = {
    name: "ws-harness",
    kind: "harness",
    capabilities: [],
    async execute(task) {
      return { success: true, output: "done", facts: { workspace: ws }, acceptance: task.card?.acceptance };
    },
  };
  const engine = createWorkEngine({ store: createWorkStore({ backend: "memory" }), space: "content", holder: "A", executors: [workspaceExecutor] });
  engine.declare(cardFor("has-mp4", [{ id: "mp4", kind: "artifact-exists", target: "out/promo.mp4" }]), { now: T0 });
  engine.declare(cardFor("no-mp4", [{ id: "mp4", kind: "artifact-exists", target: "out/missing.mp4" }]), { now: T0 });
  engine.declare(cardFor("empty-bin", [{ id: "mp4", kind: "artifact-exists", target: "out/empty.bin" }]), { now: T0 });
  engine.declare(cardFor("escapes-ws", [{ id: "mp4", kind: "artifact-exists", target: "../outside.mp4" }]), { now: T0 });
  engine.declare(cardFor("file-has", [{ id: "txt", kind: "file-contains", target: "out/notes.txt", expect: "storyboard" }]), { now: T0 });

  await engine.tick(T0 + MIN);
  assert.equal(engine.get("has-mp4").state, "committed", "文件真存在且非空 → 通过");
  assert.equal(engine.get("no-mp4").state, "predicate_failed", "文件缺失 → 失败，不是 unknown");
  assert.equal(engine.get("empty-bin").state, "predicate_failed", "0 字节不算交付");
  assert.equal(engine.get("escapes-ws").state, "predicate_failed", "越出 workspace 的路径不认");
  assert.equal(engine.get("file-has").state, "committed", "同一 workspace 下 file-contains 也成立");
});

test("harness 执行器：openSession 返回的 workspace 会进 facts.workspace，产物断言据此结算", async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "facet-artifact-session-"));
  fs.mkdirSync(path.join(ws, "out"), { recursive: true });
  const executor = createSessionHarnessExecutor({
    name: "fake-session",
    openSession: async () => ({
      harness: "fake",
      workspace: ws,
      session: {
        async turn() {
          fs.writeFileSync(path.join(ws, "out", "final.mp4"), "rendered");
          return { text: "RESULT: done", stopReason: "end_turn" };
        },
        async stop() {},
      },
    }),
  });
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, space: "content", holder: "A", executors: [executor] });
  engine.declare({
    schema: "run-card/1",
    id: "session-artifact",
    input: { prompt: "出片" },
    requires: { kinds: ["harness"], capabilities: [] },
    acceptance: [{ id: "mp4", kind: "artifact-exists", target: "out/final.mp4" }],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    cadence: { at: new Date(T0 + MIN).toISOString() },
    space: "content",
  }, { now: T0 });
  await engine.tick(T0 + MIN);
  const task = engine.get("session-artifact");
  assert.equal(task.state, "committed");
  const evRow = store.listRecords("evidence", { taskId: "session-artifact" }).at(-1);
  assert.equal(evRow.evidence.facts.workspace, ws, "会话工作目录随证据落账");
  assert.equal(evRow.verdict.outcome, "pass");
});

test("plan→work: 计划的 workspace 落进每张卡的 input.cwd（含 merge），调用方 workspace 可覆盖", () => {
  const ws = "/srv/content/tide-video-preproduction";
  const { cards } = planToRunCards(samplePlan({ workspace: ws }), { space: "content:promo", now: T0 });
  assert.equal(cards.length, 3);
  assert.ok(cards.every((c) => c.input.cwd === ws), "每张卡（含 merge）都带 cwd，相对产物断言不再按 worker cwd 解析");
  assert.ok(cards.every((c) => c.input.prompt.includes(`工作目录：${ws}`)), "提示词写明工作目录");

  const without = planToRunCards(samplePlan(), { space: "content:promo", now: T0 });
  assert.ok(without.cards.every((c) => c.input.cwd === undefined), "没声明 workspace 就不写 cwd（旧计划行为不变）");

  const overridden = planToRunCards(samplePlan({ workspace: ws }), { space: "content:promo", now: T0, workspace: "/other/dir" });
  assert.ok(overridden.cards.every((c) => c.input.cwd === "/other/dir"), "调用方 workspace 覆盖计划声明");
});

test("plan→work: 单卡 workspace 覆盖计划级，调用方 workspace 覆盖全部（含单卡）；单卡目录只声明时可独立落地", () => {
  const plan = samplePlan({ workspace: "/srv/content/a" });
  plan.cards[0].workspace = "/srv/other/b"; // script 卡落在另一个目录
  const { cards } = planToRunCards(plan, { space: "content:promo", now: T0 });
  const script = cards.find((c) => c.id === "promo-v1--script");
  const edit = cards.find((c) => c.id === "promo-v1--edit");
  const merge = cards.find((c) => c.id === "promo-v1--merge");
  assert.equal(script.input.cwd, "/srv/other/b", "单卡 workspace 覆盖计划级");
  assert.ok(script.input.prompt.includes("工作目录：/srv/other/b"));
  assert.equal(edit.input.cwd, "/srv/content/a", "没写卡级 workspace 的卡沿用计划级");
  assert.equal(merge.input.cwd, "/srv/content/a");

  // 上游卡落在别的目录：合并卡提示词里文件带目录，避免同名相对路径分不清
  assert.ok(merge.input.prompt.includes("/srv/other/b/out/script.md"), merge.input.prompt);
  assert.ok(merge.input.prompt.includes("out/promo-v1.mp4"), merge.input.prompt);

  // 计划没写 workspace、只有单卡写了：只有那张卡带 cwd
  const cardOnly = samplePlan();
  cardOnly.cards[0].workspace = "/srv/only/one";
  const onlyCards = planToRunCards(cardOnly, { space: "content:promo", now: T0 }).cards;
  assert.equal(onlyCards.find((c) => c.id === "promo-v1--script").input.cwd, "/srv/only/one");
  assert.equal(onlyCards.find((c) => c.id === "promo-v1--edit").input.cwd, undefined);

  // 调用方 --workspace 覆盖全部（含单卡声明的目录）
  const overridden = planToRunCards(plan, { space: "content:promo", now: T0, workspace: "/other/dir" }).cards;
  assert.ok(overridden.every((c) => c.input.cwd === "/other/dir"), "调用方 workspace 优先级最高");
  assert.ok(overridden.every((c) => c.input.prompt.includes("工作目录：/other/dir")));
});

test("plan→work: 计划的 cadence 落到每张卡（含 merge）；卡级覆盖；at 过期直接拒；every 省略 anchor 用物化时刻", () => {
  const every = planToRunCards(samplePlan({ cadence: { every: { number: 30, unit: "minute" } } }), { space: "content:promo", now: T0 });
  assert.ok(every.cards.every((c) => c.cadence.every?.number === 30 && c.cadence.every?.unit === "minute"), "每张卡都带周期节律");
  const anchor = new Date(T0 + 2_000).toISOString();
  assert.ok(every.cards.every((c) => c.cadence.anchor === anchor), "anchor 省略时从物化时刻起算");
  assert.ok(every.cards.every((c) => c.input.prompt.includes("节律：每 30 分钟一次")), "提示词写明节律");

  const plain = planToRunCards(samplePlan(), { space: "content:promo", now: T0 });
  assert.ok(plain.cards.every((c) => c.cadence.at === anchor), "不声明 cadence = 物化后一次性到期（行为不变）");

  const plan = samplePlan({ cadence: { cron: "0 9 * * *", tz: "Asia/Shanghai" } });
  const later = new Date(T0 + 3_600_000).toISOString();
  plan.cards[1].cadence = { at: later };
  const mixed = planToRunCards(plan, { space: "content:promo", now: T0 }).cards;
  const script = mixed.find((c) => c.id === "promo-v1--script");
  const edit = mixed.find((c) => c.id === "promo-v1--edit");
  assert.equal(script.cadence.cron, "0 9 * * *", "没写卡级节律的卡沿用计划级");
  assert.equal(script.cadence.tz, "Asia/Shanghai");
  assert.equal(edit.cadence.at, later, "卡级 at 覆盖计划级 cron");
  assert.ok(edit.input.prompt.includes("一次性定时"), edit.input.prompt);

  assert.throws(
    () => planToRunCards(samplePlan({ cadence: { at: new Date(T0 - 60_000).toISOString() } }), { space: "content:promo", now: T0 }),
    /已经过去/,
    "at 指向过去 = 声明即过期，必须在物化时就拦住",
  );
});

test("plan→work: 周期计划在内核里真的按节律重复跑（上游 every 1 分钟，下游 needs 上游）", async () => {
  const plan = {
    ...samplePlan({ cadence: { every: { number: 1, unit: "minute" } }, merge: { mode: "none" } }),
    cards: [
      {
        id: "poll", title: "每分钟查一次源", kind: "implement", role: "writer", approach: "查源",
        files: ["out/poll.txt"],
        acceptance: [{ id: "ran", kind: "command-succeeds", target: "true" }],
        needs: [],
      },
      {
        id: "digest", title: "汇总", kind: "implement", role: "writer", approach: "汇总",
        files: ["out/digest.txt"],
        acceptance: [{ id: "ran2", kind: "command-succeeds", target: "true" }],
        needs: ["poll"],
      },
    ],
  };
  const { cards } = planToRunCards(plan, { space: "content:promo", now: T0, atDelayMs: 0 });
  const store = createWorkStore({ backend: "memory" });
  const started = [];
  const executor = {
    name: "rec", kind: "tool", capabilities: [],
    async execute(task) { started.push(task.id); return { success: true, output: "ok", facts: {} }; },
  };
  const engine = createWorkEngine({ store, holder: "A", space: "content:promo", executors: [executor] });
  // 物化出来的卡要求 harness；这里的假执行器是 tool 类，声明时换掉 requires（只测节律，不测 harness 路由）
  for (const c of cards) engine.declare({ ...c, requires: { kinds: ["tool"], capabilities: [] } }, { now: T0 });

  await engine.tick(T0 + 60_000);
  assert.equal(started.filter((id) => id.endsWith("--poll")).length, 1, "第 1 分钟跑一次上游");
  const poll1 = engine.get("promo-v1--poll");
  assert.equal(poll1.state, "pending", "周期卡 commit 后重新挂起等下一次");
  assert.equal(poll1.lastRunState, "committed");

  await engine.tick(T0 + 120_000);
  assert.equal(started.filter((id) => id.endsWith("--poll")).length, 2, "第 2 分钟再跑一次：节律真的在循环");
  assert.equal(started.filter((id) => id.endsWith("--digest")).length, 1, "下游靠上游 lastRunState=committed 放行");
  assert.equal(engine.get("promo-v1--digest").lastRunState, "committed");
});
