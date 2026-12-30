// execution-plan/1 → work 内核卡片（run-card/1）物化。
//
// 为什么要有这条路：`facet plan` 早就能把一张计划拆成带 `needs` 的波次图，
// 但只有 Tide 一个出口（`server/execution-plan-tide.js` 物化成 wave/task_ledger）。
// 宣传视频、内容生产、运营这类"不是代码合入"的计划只能手写卡。这里把同一张
// 波次图直接编译成 run-card：`needs` 边原样落进内核依赖闸门，`at` cadence 让
// 第一波立刻到期，后续波次在上游 committed 的下一 tick 自动放行。
//
// 纯函数：不碰 store、不碰时钟（`now` 由调用方注入），因此可被 CLI、HTTP
// 路由和测试共用。

import { validateExecutionPlan, planSchedule } from "../lib/execution-plan.js";

/** 计划卡 → 工作内核任务 id。稳定、可预测，重复物化靠它做幂等。 */
export function planCardWorkId(planId, cardId) {
  return `${planId}--${cardId}`;
}

/** 计划自动 merge 卡 → 工作内核任务 id。 */
export function planMergeWorkId(planId) {
  return `${planId}--merge`;
}

function roleOf(plan, roleId) {
  return (plan.roles ?? []).find((r) => r.id === roleId) ?? null;
}

const UNIT_LABELS = { minute: "分钟", hour: "小时", day: "天", week: "周" };

/** 节律的人类可读描述（写进提示词，让执行会话知道这是不是周期卡）。 */
export function describeCadence(cadence) {
  if (!cadence) return "一次性（物化后立刻跑一次）";
  if (cadence.at) return `一次性定时（${cadence.at}）`;
  if (cadence.every) {
    const { number, unit } = cadence.every;
    return `每 ${number} ${UNIT_LABELS[unit] ?? unit}一次（首次 ${cadence.anchor ?? "物化时刻"}）`;
  }
  if (cadence.cron) return `cron \`${cadence.cron}\`（${cadence.tz}）`;
  return "一次性（物化后立刻跑一次）";
}

/**
 * 计划里声明的 cadence → 工作内核认的形状。
 *   · null            → 一次性的 `{at: 物化时刻}`（现行行为，区别只在调用方言）
 *   · `{at}`          → 定时一次性；已经过去的时间直接拒（声明即过期 = 静默不跑）
 *   · `{every,anchor}`→ 周期；anchor 省略时用物化时刻，避免用户手算启点
 *   · `{cron,tz}`     → 周期，原样交给内核
 */
function compileCadence(cadence, { now, fallbackAt }) {
  if (!cadence) return { at: fallbackAt };
  const shared = {};
  if (cadence.maxRuns !== undefined) shared.maxRuns = cadence.maxRuns;
  if (cadence.missPolicy !== undefined) shared.missPolicy = cadence.missPolicy;
  if (cadence.toleranceMs !== undefined) shared.toleranceMs = cadence.toleranceMs;
  if (cadence.at) {
    const atMs = Date.parse(cadence.at);
    if (!Number.isFinite(atMs)) {
      throw Object.assign(new Error(`计划节律 at 不可解析：${cadence.at}`), { code: "PLAN_CADENCE_AT_INVALID" });
    }
    if (atMs <= now) {
      throw Object.assign(
        new Error(`计划节律 at=${cadence.at} 已经过去（现在 ${new Date(now).toISOString()}）：一次性卡在声明那一刻就会过期、永远不跑，请改成未来时间或 every/cron`),
        { code: "PLAN_CADENCE_AT_PAST" },
      );
    }
    return { at: cadence.at };
  }
  if (cadence.every) {
    return { every: { ...cadence.every }, anchor: cadence.anchor || fallbackAt, ...shared };
  }
  if (cadence.cron) {
    return { cron: cadence.cron, tz: cadence.tz, ...shared };
  }
  throw Object.assign(new Error(`无法识别的计划节律：${JSON.stringify(cadence)}`), { code: "PLAN_CADENCE_INVALID" });
}

/**
 * 一张卡给执行会话的提示词：计划级上下文（目标、仓库、波次位置）+ 这张卡的
 * approach / 文件范围 / 上游产物要求。不做任何"替我思考"的加工。
 */
export function planCardWorkPrompt(plan, card, { schedule = null, workspace = null, cadence = null } = {}) {
  const role = roleOf(plan, card.role);
  const wave = schedule?.waves?.find((w) => w.cards.includes(card.id)) ?? null;
  const ws = workspace || card.workspace || plan.workspace || null;
  const lines = [
    `# 执行计划 ${plan.planId} — ${card.title}`,
    "",
    `计划目标：${plan.objective ?? plan.title ?? plan.planId}`,
    ws ? `工作目录：${ws}（卡里的相对路径、产物断言都以它为根）` : null,
    plan.goalId ? `目标单：${plan.goalId}` : null,
    wave ? `波次：第 ${wave.index} 波（同波：${wave.cards.join(", ")}）` : null,
    `节律：${describeCadence(cadence || card.cadence || plan.cadence)}`,
    `岗位：${card.role}${role?.kind ? `（${role.kind}）` : ""}`,
    card.needs?.length ? `上游卡（必须先完成）：${card.needs.join(", ")}` : null,
    "",
    "## 这张卡要做什么",
    card.approach ?? card.title,
    "",
    card.files?.length ? `## 可改动范围\n${card.files.map((f) => `- ${f}`).join("\n")}` : null,
    "",
    "## 验收（必须全部满足）",
    ...(card.acceptance ?? []).map((a) => `- [${a.kind}] ${a.id}${a.target ? ` → ${a.target}` : ""}${a.expect ? ` 期望 ${a.expect}` : ""}`),
    "",
    "完成时在回复末尾写 `RESULT: done`；做不到就写 `RESULT: blocked` 或 `RESULT: failed` 并说明原因——内核按自报状态判定，谎报会直接失败。",
  ];
  return lines.filter((l) => l !== null).join("\n");
}

/**
 * 把计划编译成 run-card 数组（含自动 merge 卡）。
 *
 * @param {object} rawPlan  execution-plan/1（未校验的原始对象也可以）
 * @param {object} opts
 * @param {string} opts.space        目标 space（必填，按产品线隔离）
 * @param {number} [opts.now]        时钟注入
 * @param {number} [opts.atDelayMs]  第一波到期延迟（默认 2s，避免"声明即过期"）
 * @param {string} [opts.harness]    指定 harness（写进 input.harness + allowed_harnesses）
 * @param {number} [opts.deadlineSeconds] 每张卡的 seconds_max（默认 1800）
 * @param {string} [opts.workspace]  覆盖 plan.workspace 的工作目录（写进每张卡的 input.cwd）
 * @returns {{ cards: object[], idByPlanCard: Record<string,string>, mergeId: string|null }}
 */
export function planToRunCards(rawPlan, {
  space,
  now = Date.now(),
  atDelayMs = 2_000,
  harness = null,
  deadlineSeconds = 1800,
  workspace = null,
} = {}) {
  if (!space || !String(space).trim()) {
    throw Object.assign(new Error("plan→work 物化需要 space（按产品线隔离，不能落到 default）"), { code: "PLAN_WORK_SPACE_REQUIRED" });
  }
  const checked = validateExecutionPlan(rawPlan, { now });
  if (!checked.ok) {
    throw Object.assign(new Error(`执行计划无效：${checked.errors.map((e) => e.message).join("; ")}`), {
      code: "PLAN_INVALID",
      errors: checked.errors,
    });
  }
  const plan = checked.plan;
  const schedule = planSchedule(plan);
  // 工作目录优先级：调用方（`plan apply --workspace`）> 单卡 `workspace` > 计划 `workspace`。
  // 写进每张卡的 `input.cwd` —— 没有它，相对产物断言会按执行节点的 cwd 解析（死法四）。
  const overrideWorkspace = (typeof workspace === "string" && workspace.trim()) ? workspace.trim() : null;
  const planWorkspace = (typeof plan.workspace === "string" && plan.workspace) ? plan.workspace : null;
  const effectiveWorkspace = overrideWorkspace || planWorkspace;
  const cwdField = effectiveWorkspace ? { cwd: effectiveWorkspace } : {};
  const delay = Math.max(0, Math.floor(Number(atDelayMs) || 0));
  const at = new Date(now + delay).toISOString();
  // 节律：计划/卡片声明的 cadence 编译成内核形状；没声明就是「物化即到期」的一次性卡。
  const planCadence = compileCadence(plan.cadence, { now, fallbackAt: at });
  const idByPlanCard = {};
  const base = {
    schema: "run-card/1",
    requires: { kinds: ["harness"], capabilities: [] },
    budget: {},
    deadline: { seconds_max: Math.max(1, Math.floor(Number(deadlineSeconds) || 1800)) },
    allowed_harnesses: harness ? [String(harness)] : [],
    // One-shot due at the shared instant: `at` only expires rows whose instant
    // had already passed AT DECLARATION, so declaring all waves up front is
    // safe — a blocked downstream keeps its window and runs on the tick after
    // its upstream commits, then stops for good.
    cadence: planCadence,
    space: String(space).trim(),
    // 计划血缘：卡上有 planId/cardId/role，叙事与看板能反查回计划。
    flow: plan.planId,
    sourceTag: "execution-plan",
  };

  const cards = plan.cards.map((card) => {
    const id = planCardWorkId(plan.planId, card.id);
    idByPlanCard[card.id] = id;
    // 单卡 workspace 覆盖计划级；调用方 --workspace 覆盖全部（含单卡）。
    const cardCwd = overrideWorkspace || (typeof card.workspace === "string" && card.workspace ? card.workspace : null) || planWorkspace;
    const cardCadence = card.cadence ? compileCadence(card.cadence, { now, fallbackAt: at }) : planCadence;
    return {
      ...base,
      cadence: cardCadence,
      id,
      title: card.title,
      input: {
        prompt: planCardWorkPrompt(plan, card, { schedule, workspace: cardCwd, cadence: cardCadence }),
        ...(cardCwd ? { cwd: cardCwd } : {}),
        ...(harness ? { harness: String(harness) } : {}),
        arguments: {
          planId: plan.planId,
          cardId: card.id,
          role: card.role,
          kind: card.kind,
          files: card.files,
        },
      },
      needs: card.needs.map((n) => planCardWorkId(plan.planId, n)),
      acceptance: card.acceptance,
      plan: { planId: plan.planId, cardId: card.id, role: card.role, kind: card.kind, cluster: card.cluster, priority: card.priority },
    };
  });

  let mergeId = null;
  if (plan.merge?.mode === "auto") {
    mergeId = planMergeWorkId(plan.planId);
    const after = plan.merge.after.map((id) => idByPlanCard[id] ?? planCardWorkId(plan.planId, id));
    const afterCards = plan.cards.filter((c) => plan.merge.after.includes(c.id));
    // 上游卡落在别的目录时把目录带出来，否则同名相对路径在合并卡眼里分不清在哪。
    const files = [...new Set(afterCards.flatMap((c) => {
      const ws = overrideWorkspace || (typeof c.workspace === "string" && c.workspace ? c.workspace : null) || planWorkspace;
      return (c.files ?? []).map((f) => (ws && ws !== effectiveWorkspace ? `${ws.replace(/[\\/]+$/, "")}/${f}` : f));
    }))];
    cards.push({
      ...base,
      id: mergeId,
      title: plan.merge.title,
      input: {
        prompt: [
          `# 执行计划 ${plan.planId} — 合并/收口`,
          "",
          `计划目标：${plan.objective ?? plan.title ?? plan.planId}`,
          effectiveWorkspace ? `工作目录：${effectiveWorkspace}` : null,
          `节律：${describeCadence(planCadence)}`,
          after.length ? `上游卡：${after.join(", ")}` : null,
          files.length ? `涉及文件：${files.join(", ")}` : null,
          "",
          "把上游产物合成一个可交付结果；不改上游卡已声明的范围之外的东西。",
          "完成时写 `RESULT: done`。",
        ].filter((l) => l !== null).join("\n"),
        ...cwdField,
        ...(harness ? { harness: String(harness) } : {}),
        arguments: { planId: plan.planId, cardId: "merge", role: plan.merge.role },
      },
      needs: after,
      acceptance: plan.merge.acceptance,
      plan: { planId: plan.planId, cardId: "merge", role: plan.merge.role, kind: "merge" },
    });
  }

  return { cards, idByPlanCard, mergeId };
}

/**
 * 物化到工作台账：声明每张卡，已存在的跳过（幂等），返回 created/skipped。
 * `engine` 是 createWorkEngine 的实例（只用 declare/get 两个方法）。
 */
export function materializePlanToWork(rawPlan, { engine, space, now = Date.now(), atDelayMs = 2_000, harness = null, deadlineSeconds = 1800, workspace = null } = {}) {
  if (!engine || typeof engine.declare !== "function") {
    throw Object.assign(new Error("plan→work 物化需要 work engine"), { code: "PLAN_WORK_ENGINE_REQUIRED" });
  }
  const compiled = planToRunCards(rawPlan, { space, now, atDelayMs, harness, deadlineSeconds, workspace });
  const created = [];
  const skipped = [];
  for (const card of compiled.cards) {
    const existing = typeof engine.get === "function" ? engine.get(card.id) : null;
    if (existing) {
      // Task ids are global, so a plan imported into another space keeps those
      // rows. Silently skipping would report "space B is fine" while A owns the
      // cards — surface the split instead of hiding it.
      if (existing.space && existing.space !== compiled.cards[0].space) {
        throw Object.assign(new Error(`计划 ${card.plan?.planId ?? ""} 已物化到 space '${existing.space}'（卡 ${card.id}），不能重复落到 '${compiled.cards[0].space}'`), {
          code: "PLAN_WORK_SPACE_CONFLICT",
          details: { cardId: card.id, existingSpace: existing.space, requestedSpace: compiled.cards[0].space },
        });
      }
      skipped.push({ cardId: card.id, state: existing.state });
      continue;
    }
    engine.declare(card, { now });
    created.push({ cardId: card.id, needs: card.needs });
  }
  return {
    ok: true,
    planId: compiled.cards[0]?.plan?.planId ?? null,
    space,
    at: compiled.cards[0]?.cadence?.at ?? null,
    mergeId: compiled.mergeId,
    created,
    skipped,
    cards: compiled.cards.length,
  };
}
