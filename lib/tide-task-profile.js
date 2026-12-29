// Task profile extraction and normalization (tide-task-profile/1).
//
// The LLM/router may supply a profile; when absent we deterministically infer a
// conservative profile from the run record. A profile never contains opaque
// prompt text — only bounded features used for benchmark stratification and
// mode fit.

export const TIDE_TASK_PROFILE_SCHEMA = "tide-task-profile/1";

export const TASK_ARTIFACT_TYPES = Object.freeze(["code", "spec", "design", "documentation", "research", "mixed", "unknown"]);
export const TASK_CLASSES = Object.freeze(["spec-contract", "implementation", "exploration", "documentation", "research", "large-cross-cutting", "maintenance", "unknown"]);

export const TASK_FEATURES = Object.freeze([
  "clarity",
  "acceptanceTestability",
  "scopeSize",
  "coupling",
  "risk",
  "explorationNeed",
  "specReviewNeed",
  "parallelismPotential",
  "conflictRisk",
]);

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function clamp(value, min = 1, max = 5) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.round(n)));
}


export function normalizeTaskProfile(input = {}) {
  const src = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const features = {};
  for (const field of TASK_FEATURES) features[field] = clamp(src[field] ?? src.features?.[field] ?? src[field] ?? 3);
  const artifactTypeRaw = text(src.artifactType ?? src.artifact_type).toLowerCase();
  const artifactType = TASK_ARTIFACT_TYPES.includes(artifactTypeRaw) ? artifactTypeRaw : "unknown";
  const taskClassRaw = text(src.taskClass ?? src.task_class).toLowerCase();
  const taskClass = TASK_CLASSES.includes(taskClassRaw) ? taskClassRaw : deriveTaskClass({ artifactType, features });
  const source = text(src.source) || "inferred";
  return {
    schema: TIDE_TASK_PROFILE_SCHEMA,
    taskClass,
    artifactType,
    ...features,
    source,
    ...(Array.isArray(src.evidence) ? { evidence: src.evidence.slice(0, 20).map((e) => text(e)).filter(Boolean) } : {}),
  };
}

function deriveTaskClass({ artifactType, features }) {
  if (features.explorationNeed >= 4) return "exploration";
  if (artifactType === "research") return "research";
  if (artifactType === "spec" || features.specReviewNeed >= 4) return "spec-contract";
  if (artifactType === "documentation") return "documentation";
  if (features.scopeSize >= 4 || features.coupling >= 4) return "large-cross-cutting";
  if (features.risk <= 2 && features.scopeSize <= 2 && features.acceptanceTestability >= 4) return "maintenance";
  return "implementation";
}

function keywordScore(haystack, patterns, base = 3) {
  let score = base;
  for (const [re, delta] of patterns) if (re.test(haystack)) score += delta;
  return clamp(score);
}

export function inferTaskProfile({ record = {}, goal = "" } = {}) {
  if (record?.taskProfile && typeof record.taskProfile === "object") return normalizeTaskProfile(record.taskProfile);
  const packets = Array.isArray(record?.packets) ? record.packets : [];
  const titles = packets.map((p) => `${p?.title ?? ""} ${p?.blueprint ?? ""} ${p?.storyId ?? ""}`).join("\n");
  const haystack = `${text(goal)} ${text(record?.filters?.goal)} ${text(record?.goal)} ${text(record?.modeLabel)} ${titles}`.toLowerCase();
  const packetCount = Math.max(1, packets.length);
  const artifactType = /benchmark|evaluation|research|调研|评测|研究/.test(haystack)
    ? "research"
    : /contract|schema|spec|contract|接口|契约|规格|协议/.test(haystack)
      ? "spec"
      : /design|architecture|设计|架构|方案/.test(haystack)
        ? "design"
        : /document|readme|guide|文档|指南|说明/.test(haystack)
          ? "documentation"
          : packetCount > 2 && /&|\+|以及|和/.test(titles)
            ? "mixed"
            : "code";
  const features = {
    clarity: keywordScore(haystack, [[/模糊|探索|open-ended|explore|不确定/, -1], [/明确|spec|规格|contract|要求/, 1]], 3),
    acceptanceTestability: keywordScore(haystack, [[/test|verify|check|acceptance|验收|测试|校验/, 1], [/subjective|审美|taste|主观/, -1]], 3),
    scopeSize: clamp(packetCount >= 6 ? 4 : packetCount >= 3 ? 3 : packetCount === 2 ? 2 : 1 + (/large|跨模块|cross|全量|重构/.test(haystack) ? 1 : 0)),
    coupling: keywordScore(haystack, [[/shared|共享|cross|跨模块|platform|平台|contract|契约/, 1], [/isolated|isolated|单文件|独立/, -1]], 3),
    risk: keywordScore(haystack, [[/security|auth|rbac|payment|migration|数据|生产|release|发布/, 1], [/docs|文档|readme|low risk|低风险/, -1]], 3),
    explorationNeed: keywordScore(haystack, [[/explore|research|analy|调研|探索|研究|方案设计|prototype|实验/, 1], [/implement|修复|bug|fix|已知|确定/, -1]], 2),
    specReviewNeed: keywordScore(haystack, [[/spec|contract|schema|接口|契约|规格|architecture|架构|design/, 1]], 2),
    parallelismPotential: clamp(packetCount >= 6 ? 5 : packetCount >= 3 ? 4 : packetCount === 2 ? 3 : (/parallel|并行|分批|batch/.test(haystack) ? 3 : 2)),
    conflictRisk: keywordScore(haystack, [[/shared|共享|blueprint|蓝图|doc|文档|many files|cross/, 1], [/isolated|single file|单一/, -1]], 3),
  };
  return normalizeTaskProfile({ artifactType, features, source: "inferred", taskClass: deriveTaskClass({ artifactType, features }) });
}

export function profileFromRecord(record) {
  return inferTaskProfile({ record });
}

export function profileFeatureVector(profile) {
  const norm = normalizeTaskProfile(profile);
  return TASK_FEATURES.map((field) => norm[field]);
}