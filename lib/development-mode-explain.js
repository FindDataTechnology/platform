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

  return {
    schema: "tide-development-mode-explain/1",
    id: text(mode?.id),
    name: text(mode?.name) || text(mode?.id),
    version: text(mode?.version) || "1",
    description: text(mode?.description),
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
    const unscoped = documents.filter((doc) => !doc.stage || !Object.prototype.hasOwnProperty.call(documentsByStage, doc.stage));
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