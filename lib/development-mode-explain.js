import { workflowStateMachine } from "./tide-workflow-state.js";

// Development-mode contract explanation and readiness checks.
//
// Turns a mode snapshot/summary into an inspectable contract: every stage with
// its playbook materials, required object documents, gates and roles, plus a
// deterministic readiness report. This powers `facet mode explain/compare`,
// the mode catalog API/readiness badge and the /sprint mode cards.

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function arr(value) {
  return Array.isArray(value) ? value : [];
}

function materialAppliesToStage(material, stageId) {
  const scope = arr(material?.stages).map(text).filter(Boolean);
  return scope.length === 0 || scope.includes(stageId);
}

function gateHasEffectiveDocCheck(gate) {
  const check = text(gate?.check);
  return check === "documents-stage" || check === "documents-required";
}

function judgeConfigured(gate) {
  const judge = gate?.judge;
  if (!judge || typeof judge !== "object") return false;
  const harness = text(judge.harness);
  const command = text(judge.command);
  if (!harness && !command) return false;
  if (harness && !text(judge.rubric)) return false;
  return true;
}

const STATE_TITLES = Object.freeze({
  queued: "排队待执行",
  running: "执行中",
  interrupted: "被中断，可续跑",
  verify_failed: "局部验证/门禁未过",
  blocked: "前置核对或外部依赖阻断",
  failed: "执行失败",
  no_changes: "无改动",
  awaiting_integration: "等待集成",
  merge_conflict: "集成冲突",
  integrated: "已进入集成批次",
  ci_failed: "批次 CI 失败",
  ci_passed: "批次 CI 通过",
  awaiting_release: "等待显式发布审批",
  landed: "已发布落地 main",
  canceled: "已取消",
  pending: "阶段待执行",
  passed: "阶段通过",
  blocked_stage: "阶段等待门禁/审批",
  skipped: "阶段跳过",
});

function buildModePlaybook(mode, { stageContracts, gates, documents, stageExecution }) {
  const gov = mode?.governance && typeof mode.governance === "object" ? mode.governance : {};
  const preflight = gov.preflight ?? {};
  const verification = gov.verification ?? {};
  const release = gov.release ?? {};
  const worktree = gov.worktree ?? {};
  const recovery = gov.recovery ?? {};
  const machine = workflowStateMachine();
  const releaseMode = text(release.mode) || "manual";
  const ciProvider = text(verification.ciProvider) || "local";
  const perPacket = text(verification.perPacket) || "targeted";
  const releasesToMain = releaseMode !== "none";

  const hardGuarantees = [
    {
      id: "runtime-owned-state",
      statement: "工作包与阶段状态由运行时状态机写入，模型输出里的 `SPRINT_RESULT: DONE` 只是建议信号，不能自行宣布完成；`BLOCKED` 仍会阻断。",
      enforcedBy: "lib/tide-workflow-state.js / lib/development-gates.js / facet/cli/sprint-commands.mjs",
    },
    {
      id: "evidence-transition",
      statement: "阶段通过必须有提交/改动 diff、文档与门禁证据；工作包进入等待集成必须有完成证据（提交、文档、无阻断门禁）。",
      enforcedBy: "stageCompletionEvidence / packetCompletionEvidence",
    },
    {
      id: "worktree-lease",
      statement: `每个 packet/integration/landing worktree 必须持有租约；终态/死进程/丢失目录会被清理，每 run 配额=${worktree.maxPerRun == null ? "跟随全局槽位配置" : worktree.maxPerRun}。`,
      enforcedBy: "lib/tide-worktree-lease.js + sprint worktree sweep",
    },
    {
      id: "no-per-packet-land",
      statement: "任务包不能自行 merge 或 land 到 main；autoLand 被强制关闭，所有包先进入集成批次。",
      enforcedBy: "development-modes.js 禁止 execution.autoLand=true；sprint run 强制 autoLand=false",
    },
    ...(releasesToMain ? [{
      id: "batch-ci-before-release",
      statement: `批次 CI 必须先通过且回执精确绑定集成 SHA（provider=${ciProvider}，默认仅允许 ${(release.allowedCiProviders ?? []).join(", ") || "无"}）；包内只做 ${perPacket === "targeted" ? "定向局部验证" : "完整验证"}。`,
      enforcedBy: "lib/tide-ci-release.js evaluateReleaseGate + facet sprint ci",
    }, {
      id: "explicit-release",
      statement: "落地 main 必须经过独立发布动作：显式审批人 + 与集成 SHA 绑定的已通过 CI 回执，缺一不可。",
      enforcedBy: "facet sprint release --approve --by <name> [--land]",
    }] : [{
      id: "no-release",
      statement: "该 mode 的 release.mode=none：集成后可留作审阅证据，不会执行发布落地 main。",
      enforcedBy: "governance.release.mode=none",
    }]),
    {
      id: "stage-recovery",
      statement: `恢复以阶段为粒度，复用已通过阶段（reusePassedStages=${recovery.reusePassedStages !== false}）；默认不重置整个工作包，只有显式 --reset 才重建包。`,
      enforcedBy: "facet sprint recover / runRecover",
    },
  ];

  const phases = [
    {
      id: "preflight",
      order: 1,
      title: "前置文档核对",
      hard: Boolean(preflight.enabled !== false),
      description: "在创建/复用 worktree 后、调用模型前核对任务来源文档与验收条件；失败直接把包置为 blocked，不消耗模型轮次。",
      checks: [
        preflight.requireBlueprintStory ? "工作包必须引用蓝图与 story，且对应蓝图文档存在非空" : "不强制蓝图 story 引用（change/领域来源仍核对变更源文档）",
        preflight.requireAcceptance ? "工作包必须带验收标准（蓝图 story 的 acceptance）" : "不强制蓝图验收标准（按 mode 模板参数）",
        ...(Array.isArray(preflight.requiredDocuments) && preflight.requiredDocuments.length ? [`额外必读文档：${preflight.requiredDocuments.join("、")}`] : []),
        preflight.requireCleanWorktree ? "worktree 进入执行前保持干净基线" : "允许复用已有工作区改动",
      ],
      hardRule: preflight.enabled === false ? "disabled by params" : "失败即 blocked，禁止进入模型实现阶段",
    },
    {
      id: "implement",
      order: 2,
      title: stageExecution === "serial" ? "分阶段实现（serial 阶段串行）" : "单会话实现",
      hard: false,
      description: "模型在阶段内可自由选择实现方式与局部检查，但每个阶段的出口由运行时证据和门禁裁决。",
      stageFlow: stageContracts.map((stage) => ({ id: stage.id, title: stage.title, intent: stage.intent, exitCriteria: stage.exitCriteria, gates: stage.gates.map((g) => g.id) })),
      hardRule: "阶段状态只允许 pending→running→passed/failed/blocked；passed 阶段恢复时复用，不重复消耗模型轮次。",
    },
    {
      id: "packet-verify",
      order: 3,
      title: "包内局部验证与文档证据",
      hard: true,
      description: perPacket === "full"
        ? "按治理参数在包内执行完整验证命令，并把真实回执写入 change-summary 自动起草的 verification。"
        : "包内只做定向局部验证（如 mode 声明的 packetVerifyCommand），完整验证留给集成批次 CI。",
      hardRule: "完成后运行器检查提交、改动文件、必选文档和阻断门禁；通过才允许 transition 到 awaiting_integration。",
      artifacts: documents.filter((doc) => doc.required).map((doc) => ({ id: doc.id, title: doc.title, stage: doc.stage, format: doc.format })),
    },
    {
      id: "integrate",
      order: 4,
      title: "集成到批次分支",
      hard: true,
      description: "只把等待集成的工作包合并进 sprint 集成分支并检查 git diff --check；不在集成阶段逐包重复完整验证。",
      hardRule: "冲突/校验失败会重置该包合并并 transition 为 merge_conflict/verify_failed；成功进入 integrated 并记录集成 headSha。",
    },
  ];

  if (releasesToMain) {
    const providerDefault = ciProvider === "github-actions" ? "github-actions" : "local";
    phases.push({
      id: "ci",
      order: 5,
      title: "批次 CI 留证",
      hard: true,
      description: `在集成批次 worktree/指定 SHA 上运行批次验证并保存 tide-ci-run/1 回执；默认 provider=${providerDefault}，可用 --provider 覆盖为允许范围内的 provider。`,
      command: "facet sprint ci --id <sprint> [--provider github-actions|local] [--workflow <file>] [--verify-command '...']",
      hardRule: "回执必须精确匹配当前 integration headSha；陈旧 SHA 或缺 CI 回执时发布门禁拒绝。",
    });
    phases.push({
      id: "release",
      order: 6,
      title: "显式审批与发布落地",
      hard: true,
      description: "独立发布动作：先 --check 核对门禁，再由审批人 --approve --by 记录审批（approval 必须绑定通过 CI 的 SHA），最后 --land 推进 main。",
      command: "facet sprint release --id <sprint> --check; facet sprint release --id <sprint> --approve --by <name> [--land]",
      hardRule: "evaluateReleaseGate 要求：集成批次存在 + 精确 SHA 的 passed CI + 显式审批；任一缺失返回 RELEASE_GATE_REQUIRED。",
    });
  } else {
    phases.push({
      id: "review",
      order: 5,
      title: "审阅与决策（不发布）",
      hard: true,
      description: "探索轮进入集成批次后只产出可审阅证据；release.mode=none 禁止发布到 main。",
      hardRule: "facet sprint release/land 会被治理配置拒绝（no-release）。",
    });
  }

  phases.push({
    id: "recovery",
    order: phases.length + 1,
    title: "阶段级恢复与 worktree 硬约束",
    hard: true,
    description: "失败或中断后按阶段恢复：保留已通过阶段和中间提交；孤儿租约由启动清扫与 `facet sprint worktree sweep` 回收。",
    command: "facet sprint recover --id <sprint> [--reset]; facet sprint worktree sweep",
    hardRule: "worktree 创建前取租约、结束/清理时释放并 git worktree remove --force；丢失或死 PID 租约自动清扫。",
  });

  const tunables = [
    { path: "governance.template", value: gov.template ?? null, kind: "template-pin", description: "治理模板引用（id@version），核心不变量由模板固定，不可用 params 关闭。" },
    { path: "governance.verification.perPacket", value: perPacket, kind: "params", allowed: ["targeted", "full"], description: "包内验证强度；默认 targeted 保留 LLM 局部验证灵活性，完整验证交给批次 CI。" },
    { path: "governance.verification.batch", value: verification.batch ?? "required", kind: "params", allowed: ["required", "optional"], description: "批次 CI 是否必需；可发布流程不得设为 optional。" },
    { path: "governance.verification.ciProvider", value: ciProvider, kind: "params", description: "默认 CI provider；GitHub Actions 适配器会校验 remote 并使用精确 SHA。" },
    { path: "governance.release.mode", value: releaseMode, kind: "params", allowed: ["manual", "none"], description: "manual=必须显式审批发布；none=不发布 main。" },
    { path: "governance.release.allowedCiProviders", value: release.allowedCiProviders ?? [], kind: "params", description: "允许作为发布证据的 CI provider 列表。" },
    { path: "governance.worktree.maxPerRun", value: worktree.maxPerRun ?? null, kind: "params", description: "每 run 活动 packet 租约上限；null 表示跟随全局槽位配置。" },
    { path: "governance.preflight.enabled", value: preflight.enabled !== false, kind: "params", description: "是否启用执行前文档/来源核对。" },
    { path: "governance.preflight.requireBlueprintStory", value: preflight.requireBlueprintStory === true, kind: "params", description: "是否强制蓝图 story 引用及蓝图文档存在（change 来源自动核对变更文档）。" },
    { path: "governance.preflight.requireAcceptance", value: preflight.requireAcceptance === true, kind: "params", description: "是否强制验收标准；默认 fast-sprint 开启。" },
    { path: "governance.preflight.requiredDocuments", value: preflight.requiredDocuments ?? [], kind: "params", description: "额外必读文档相对路径列表（支持 {sprintId}/{packetId}/{blueprint} 占位符）。" },
    { path: "governance.recovery.reusePassedStages", value: recovery.reusePassedStages !== false, kind: "params", description: "恢复时复用已通过阶段证据。" },
  ];

  const packetStates = machine.packet.states.map((id) => ({ id, title: STATE_TITLES[id] ?? id, next: machine.packet.transitions[id] ?? [] }));
  const stageStates = machine.stage.states.map((id) => ({
    id,
    title: id === "blocked" ? "等待门禁/审批" : (STATE_TITLES[id] ?? id),
    next: machine.stage.transitions[id] ?? [],
  }));

  return {
    schema: "tide-mode-playbook/1",
    modeId: text(mode?.id),
    modeName: text(mode?.name) || text(mode?.id),
    version: text(mode?.version) || "1",
    default: mode?.default === true,
    summary: text(mode?.description),
    workUnit: stageExecution === "serial" ? "Sprint/工作包（阶段串行）" : "Sprint/工作包（单会话）",
    governance: {
      template: gov.template ?? null,
      templateDigest: gov.templateDigest ?? null,
      stateMachine: gov.stateMachine ?? null,
      invariants: Array.isArray(gov.invariants) ? [...gov.invariants] : [],
      preflight: { ...preflight },
      verification: { ...verification },
      release: { ...release },
      worktree: { ...worktree },
      recovery: { ...recovery },
    },
    hardGuarantees,
    freedomBoundaries: {
      runtimeOwned: ["workflowState/stage 状态迁移", "完成证据判定", "worktree 租约/配额/清理", "批次 CI 绑定与发布门禁"],
      agentFlexible: ["阶段内实现方案与文件组织", "局部验证方式（在治理参数允许范围内）", "文档正文与实现细节", "是否拆分子任务与沟通说明"],
    },
    phases,
    stateMachine: { packet: packetStates, stage: stageStates },
    tunables,
    stageFlow: stageContracts.map((stage) => ({ id: stage.id, title: stage.title, role: stage.role, gates: stage.gates.map((g) => g.id), documents: stage.documents.map((d) => d.id) })),
    gateSummary: gates.map((gate) => ({ id: gate.id, title: gate.title, type: gate.type, required: gate.required, stage: gate.stage })),
  };
}

function diffValues(base, next, prefix, out) {
  if (Array.isArray(base) || Array.isArray(next)) {
    if (JSON.stringify(base) !== JSON.stringify(next)) out.push({ path: prefix, modeValue: next ?? null, defaultModeValue: base ?? null });
    return;
  }
  if (base && typeof base === "object" || next && typeof next === "object") {
    const keys = new Set([...Object.keys(base ?? {}), ...Object.keys(next ?? {})]);
    for (const key of [...keys].sort()) diffValues(base?.[key], next?.[key], prefix ? `${prefix}.${key}` : key, out);
    return;
  }
  if (!Object.is(base, next)) out.push({ path: prefix, modeValue: next ?? null, defaultModeValue: base ?? null });
}

export function diffDevModeFromDefault(mode, defaultMode) {
  if (!mode || !defaultMode) return null;
  if (mode.id === defaultMode.id) return { isDefault: true, defaultModeId: defaultMode.id, changed: [], stageFlow: null };
  const govMode = mode.governance ?? {};
  const govDefault = defaultMode.governance ?? {};
  const changed = [];
  for (const key of ["template", "templateId", "templateVersion"]) {
    if (govMode[key] !== govDefault[key]) changed.push({ path: `governance.${key}`, modeValue: govMode[key] ?? null, defaultModeValue: govDefault[key] ?? null });
  }
  for (const key of ["preflight", "verification", "release", "worktree", "recovery"]) {
    diffValues(govDefault[key] ?? null, govMode[key] ?? null, `governance.${key}`, changed);
  }
  const modeStages = arr(mode.method?.stages).map((stage) => text(stage?.id)).filter(Boolean);
  const defStages = arr(defaultMode.method?.stages).map((stage) => text(stage?.id)).filter(Boolean);
  return {
    isDefault: false,
    defaultModeId: defaultMode.id ?? null,
    changed,
    stageFlow: {
      mode: modeStages,
      defaultMode: defStages,
      added: modeStages.filter((id) => !defStages.includes(id)),
      removed: defStages.filter((id) => !modeStages.includes(id)),
    },
    execution: {
      autoIntegrate: mode.execution?.autoIntegrate !== false,
      defaultAutoIntegrate: defaultMode.execution?.autoIntegrate !== false,
      autoLand: false,
      defaultAutoLand: false,
    },
  };
}

export function explainDevMode(mode, { abilityBinding = null } = {}) {
  const method = mode?.method && typeof mode.method === "object" ? mode.method : {};
  const stagesRaw = arr(method.stages);
  const gatesRaw = arr(method.gates);
  const rolesRaw = arr(method.roles);
  const materialsRaw = arr(mode?.materials);
  const documentsRaw = arr(mode?.documents);
  const stageIds = new Set(stagesRaw.map((stage) => text(stage?.id)).filter(Boolean));

  const roleFor = (roleId) => rolesRaw.find((role) => text(role?.id) === text(roleId)) ?? null;

  const gates = gatesRaw.map((gate) => {
    const judge = gate?.judge && typeof gate.judge === "object"
      ? {
        harness: text(gate.judge.harness) || null,
        command: text(gate.judge.command) || null,
        auto: gate.judge.auto === true,
        ...(text(gate.judge.rubric) ? { rubric: text(gate.judge.rubric) } : {}),
        ...(Number.isFinite(Number(gate.judge.timeoutMs)) ? { timeoutMs: Number(gate.judge.timeoutMs) } : {}),
      }
      : null;
    return {
      id: text(gate?.id),
      title: text(gate?.title) || text(gate?.id),
      stage: text(gate?.stage) || null,
      type: text(gate?.type) || "auto",
      required: Boolean(gate?.required),
      ...(text(gate?.description) ? { description: text(gate?.description) } : {}),
      ...(text(gate?.check) ? { check: text(gate?.check) } : {}),
      ...(text(gate?.command) ? { command: text(gate?.command) } : {}),
      ...(judge ? { judge } : {}),
    };
  });

  const documents = documentsRaw.map((doc) => ({
    id: text(doc?.id),
    title: text(doc?.title) || text(doc?.id),
    stage: text(doc?.stage) || null,
    scope: text(doc?.scope) || "packet",
    required: Boolean(doc?.required),
    ...(text(doc?.when) ? { when: text(doc.when) } : {}),
    ...(text(doc?.path) ? { path: text(doc.path) } : {}),
    format: text(doc?.format) || "file",
    ...(doc?.template ? { template: { ...doc.template } } : {}),
  }));

  const materials = materialsRaw.map((material) => ({
    id: text(material?.id),
    title: text(material?.title) || text(material?.id),
    chars: Number.isFinite(Number(material?.chars))
      ? Number(material.chars)
      : (typeof material?.content === "string" ? material.content.length : null),
    sha256: text(material?.sha256) || null,
    scoped: arr(material?.stages).length > 0,
    stages: arr(material?.stages).map(text).filter(Boolean),
  }));

  const stageContracts = stagesRaw.map((stage) => {
    const id = text(stage?.id);
    const roleId = text(stage?.role) || null;
    const role = roleFor(roleId);
    return {
      id,
      title: text(stage?.title) || id,
      intent: text(stage?.intent),
      method: text(stage?.method) || null,
      role: roleId ? { id: roleId, title: text(role?.title) || roleId, responsibility: text(role?.responsibility) || "" } : null,
      practices: arr(stage?.practices).map(text).filter(Boolean),
      exitCriteria: arr(stage?.exitCriteria).map(text).filter(Boolean),
      materials: materials
        .filter((material) => materialAppliesToStage(material, id))
        .map((material) => ({ id: material.id, title: material.title, chars: material.chars, scope: material.scoped ? [...material.stages] : "all" })),
      documents: documents.filter((doc) => doc.stage === id),
      gates: gates.filter((gate) => gate.stage === id),
    };
  });

  const checks = [];
  checks.push({
    id: "stages",
    ok: stageContracts.length > 0,
    detail: stageContracts.length > 0 ? `${stageContracts.length} 个阶段` : "未声明阶段",
  });

  const stageExecution = text(method.stageExecution) || "single";
  checks.push({
    id: "stage-execution",
    ok: stageExecution !== "serial" || stageContracts.length >= 2,
    detail: stageExecution === "serial"
      ? (stageContracts.length >= 2 ? `serial 阶段串行（${stageContracts.length} 阶段）` : "serial 至少需要 2 个阶段")
      : "single 单会话执行",
  });

  const uncoveredStages = stageContracts.filter((stage) => stage.materials.length === 0).map((stage) => stage.id);
  checks.push({
    id: "stage-materials",
    ok: uncoveredStages.length === 0,
    detail: uncoveredStages.length ? `缺少阶段素材：${uncoveredStages.join("、")}` : "每个阶段都有可注入的执行手册素材",
  });

  const docIssues = [];
  for (const doc of documents) {
    if (!doc.required) continue;
    if (!doc.stage) {
      docIssues.push(`${doc.id} 未绑定阶段`);
      continue;
    }
    if (!stageIds.has(doc.stage)) {
      docIssues.push(`${doc.id} 指向未知阶段 ${doc.stage}`);
      continue;
    }
    const hasGate = gates.some((gate) => gate.stage === doc.stage && gateHasEffectiveDocCheck(gate));
    if (!hasGate) docIssues.push(`${doc.id}@${doc.stage} 没有文档门禁`);
  }
  for (const gate of gates) {
    if (!gateHasEffectiveDocCheck(gate)) continue;
    if (!gate.stage || !stageIds.has(gate.stage)) {
      docIssues.push(`${gate.id} 指向未知阶段 ${gate.stage || "?"}`);
      continue;
    }
    const stageHasRequiredDoc = documents.some((doc) => doc.required && doc.stage === gate.stage);
    if (!stageHasRequiredDoc) docIssues.push(`${gate.id}@${gate.stage} 没有对应的必选文档`);
  }
  checks.push({
    id: "document-gates",
    ok: docIssues.length === 0,
    detail: docIssues.length ? docIssues.join("；") : "必选文档与阶段文档门禁互相对应",
  });

  const judgeGates = gates.filter((gate) => gate.type === "judge");
  const misconfiguredJudges = judgeGates.filter((gate) => !judgeConfigured(gate)).map((gate) => gate.id);
  checks.push({
    id: "judge-config",
    ok: misconfiguredJudges.length === 0,
    detail: misconfiguredJudges.length
      ? `judge 门禁缺少 harness/command/rubric：${misconfiguredJudges.join("、")}`
      : (judgeGates.length ? `${judgeGates.length} 个 judge 门禁均已配置` : "无 judge 门禁"),
  });

  const manualJudges = judgeGates.filter((gate) => gate.required && gate.judge?.auto !== true).map((gate) => gate.id);
  checks.push({
    id: "judge-auto",
    ok: manualJudges.length === 0,
    detail: manualJudges.length
      ? `必选 judge 门禁未启用 auto：${manualJudges.join("、")}`
      : (judgeGates.length ? "必选 judge 门禁均可在阶段执行时自动评审" : "无 judge 门禁"),
  });

  const needsVerifyCommand = stageContracts.some((stage) => ["implement", "verify", "refactor", "green", "red"].includes(stage.id));
  const hasVerifyCommandGate = gates.some((gate) => gate.check === "verify-command");
  checks.push({
    id: "verify-command",
    ok: !needsVerifyCommand || hasVerifyCommandGate,
    detail: !needsVerifyCommand
      ? "非代码实现阶段，不适用"
      : (hasVerifyCommandGate ? "已声明 verify-command 门禁" : "代码实现阶段缺少 verify-command 门禁"),
  });

  const missingTemplatePins = documents
    .filter((doc) => doc.format === "object")
    .filter((doc) => !text(doc.template?.id) || !text(doc.template?.version) || !text(doc.template?.digest))
    .map((doc) => doc.id);
  checks.push({
    id: "template-pins",
    ok: missingTemplatePins.length === 0,
    detail: missingTemplatePins.length
      ? `对象文档缺少 template id/version/digest：${missingTemplatePins.join("、")}`
      : "对象文档均固定了模板 id/version/digest",
  });

  let abilityCheck = {
    id: "abilities",
    ok: true,
    detail: "未提供能力库存，跳过缺失检查",
  };
  if (abilityBinding && typeof abilityBinding === "object") {
    const missingPacks = arr(abilityBinding.missingPacks).map(text).filter(Boolean);
    const missingSkills = arr(abilityBinding.missingSkills).map(text).filter(Boolean);
    const missing = [...missingPacks.map((id) => `pack:${id}`), ...missingSkills.map((id) => `skill:${id}`)];
    abilityCheck = {
      id: "abilities",
      ok: missing.length === 0,
      detail: missing.length ? `缺少能力装配：${missing.join("、")}` : "能力装配全部可解析",
    };
  }
  checks.push(abilityCheck);

  const conditionalDocs = documents.filter((doc) => doc.when);
  const conditionalRequired = conditionalDocs.filter((doc) => doc.required);
  const conditionalAdvisory = conditionalDocs.filter((doc) => !doc.required);
  const conditionalIssues = [];
  for (const doc of conditionalRequired) {
    if (!stageIds.has(doc.stage)) conditionalIssues.push(`${doc.id} 条件必选但阶段未知 ${doc.stage || "?"}`);
    else {
      const hasGate = gates.some((gate) => gate.stage === doc.stage && gateHasEffectiveDocCheck(gate));
      if (!hasGate) conditionalIssues.push(`${doc.id} 条件必选（${doc.when}）但阶段 ${doc.stage} 缺少文档门禁`);
    }
  }
  checks.push({
    id: "conditional-docs",
    ok: conditionalIssues.length === 0,
    detail: conditionalIssues.length
      ? conditionalIssues.join("；")
      : (conditionalDocs.length
        ? `条件文档：${conditionalRequired.map((d) => `${d.id}(${d.when})条件命中即必选`).concat(conditionalAdvisory.map((d) => `${d.id}(${d.when})仅提示`)).join("、")}`
        : "无条件文档"),
  });

  const scopeValues = new Set(["domain", "packet", "run"]);
  const badScopes = documents.filter((doc) => !scopeValues.has(doc.scope)).map((doc) => `${doc.id}:${doc.scope}`);
  checks.push({
    id: "document-scopes",
    ok: badScopes.length === 0,
    detail: badScopes.length ? `文档 scope 非法：${badScopes.join("、")}` : (documents.length ? `文档作用域：${documents.map((d) => `${d.id}=${d.scope}`).join("、")}` : "无文档"),
  });

  const failedChecks = checks.filter((check) => !check.ok).map((check) => check.id);
  const readiness = {
    ok: failedChecks.length === 0,
    failedChecks,
    checks,
  };

  const orchestration = mode?.orchestration && typeof mode.orchestration === "object"
    ? { ...mode.orchestration }
    : null;
  const strategy = text(orchestration?.strategy) || null;
  const isSprintBatch = strategy === "batch";

  const requiredDocCount = documents.filter((doc) => doc.required).length;
  const autoJudgeGates = judgeGates.filter((gate) => gate.required && gate.judge?.auto === true);

  const playbook = buildModePlaybook(mode, { stageContracts, gates, documents, stageExecution });

  return {
    schema: "tide-development-mode-explain/1",
    id: text(mode?.id),
    name: text(mode?.name) || text(mode?.id),
    version: text(mode?.version) || "1",
    description: text(mode?.description),
    default: mode?.default === true,
    ...(mode?.governance ? { governance: mode.governance } : {}),
    playbook,
    ...(text(mode?.extends) ? { extends: text(mode.extends) } : {}),
    orchestration,
    workUnit: strategy === "batch"
      ? `Sprint（batch，workUnit=${text(orchestration?.workUnit) || "story"}）`
      : (strategy ? `${text(orchestration?.label) || strategy}（${strategy}，workUnit=${text(orchestration?.workUnit) || "item"}，不强制 Sprint）` : null),
    stageExecution,
    stages: stageContracts,
    gates,
    documents,
    materials,
    roles: rolesRaw.map((role) => ({
      id: text(role?.id),
      title: text(role?.title) || text(role?.id),
      responsibility: text(role?.responsibility),
    })),
    bindings: method.bindings && typeof method.bindings === "object" ? method.bindings : null,
    summary: {
      stageCount: stageContracts.length,
      gateCount: gates.length,
      requiredGateCount: gates.filter((gate) => gate.required).length,
      judgeGateCount: judgeGates.length,
      autoJudgeGateCount: autoJudgeGates.length,
      documentCount: documents.length,
      requiredDocumentCount: requiredDocCount,
      materialCount: materials.length,
      materialCoveredStageCount: stageContracts.filter((stage) => stage.materials.length > 0).length,
      isSprintBatch,
    },
    readiness,
  };
}

function compareDocument(doc = {}) {
  const template = doc?.template && typeof doc.template === "object" ? doc.template : null;
  return {
    id: text(doc.id),
    title: text(doc.title) || text(doc.id),
    stage: text(doc.stage) || null,
    scope: text(doc.scope) || "packet",
    required: Boolean(doc.required),
    ...(text(doc.when) ? { when: text(doc.when) } : {}),
    format: text(doc.format) || "file",
    ...(text(doc.path) ? { path: text(doc.path) } : {}),
    ...(template ? {
      template: {
        id: text(template.id),
        version: text(template.version),
        ...(text(template.digest) ? { digest: text(template.digest) } : {}),
      },
    } : {}),
  };
}

export function compareDevModeExplanations(explanations = []) {
  const list = arr(explanations).filter((item) => item && typeof item === "object");
  const modes = list.map((entry) => {
    const summary = entry.summary || {};
    const stages = arr(entry.stages);
    const documents = arr(entry.documents).map(compareDocument);
    const documentsByStage = {};
    for (const stage of stages) {
      const id = text(stage?.id);
      if (id) documentsByStage[id] = documents.filter((doc) => doc.stage === id);
    }
    const unscoped = documents.filter((doc) => !doc.stage || !Object.hasOwn(documentsByStage, doc.stage));
    if (unscoped.length) documentsByStage["(unscoped)"] = unscoped;
    const stageDocuments = stages.map((stage) => ({
      stage: text(stage?.id),
      title: text(stage?.title) || text(stage?.id),
      documents: documentsByStage[text(stage?.id)] ?? [],
    }));
    return {
      id: entry.id,
      name: entry.name,
      version: entry.version,
      description: entry.description,
      stageExecution: entry.stageExecution,
      orchestration: entry.orchestration,
      workUnit: entry.workUnit,
      sprintBatch: Boolean(summary.isSprintBatch),
      stageFlow: stages.map((stage) => stage.id),
      stageTitles: stages.map((stage) => stage.title),
      stageCount: Number(summary.stageCount) || stages.length,
      gateCount: Number(summary.gateCount) || 0,
      requiredGateCount: Number(summary.requiredGateCount) || 0,
      judgeGateCount: Number(summary.judgeGateCount) || 0,
      autoJudgeGateCount: Number(summary.autoJudgeGateCount) || 0,
      documentCount: Number(summary.documentCount) || documents.length,
      requiredDocumentCount: Number(summary.requiredDocumentCount) || documents.filter((doc) => doc.required).length,
      materialCount: Number(summary.materialCount) || 0,
      materialCoveredStageCount: Number(summary.materialCoveredStageCount) || 0,
      judgeGates: arr(entry.gates)
        .filter((gate) => gate.type === "judge")
        .map((gate) => ({ id: gate.id, stage: gate.stage, title: gate.title, auto: gate.judge?.auto === true })),
      documents,
      documentsByStage,
      stageDocuments,
      readiness: {
        ok: Boolean(entry.readiness?.ok),
        failedChecks: arr(entry.readiness?.failedChecks),
      },
    };
  });
  return {
    schema: "tide-development-mode-compare/1",
    count: modes.length,
    allReady: modes.every((mode) => mode.readiness.ok),
    modes,
  };
}

export default { explainDevMode, compareDevModeExplanations };