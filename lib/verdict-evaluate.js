// lib/verdict-evaluate.js —— career us-a-verdict-evaluate：
// agent 按冻结判据求值裁决（非执行者视角）（纯函数，零 IO；CLI 在 scripts/verdict-evaluate.mjs）
//
// 故事：作为招聘助理（代可核招聘方）执行，对一份已完成承诺按判据逐条求值，产出三态裁决，
// 以便裁决不靠自评，执行者与裁决者分离。
//   - acc-a-verdict-1：承诺到期或候选方声明完成 → 求值 → 每条判据产出 pass/fail/undecidable
//     与证据引用；执行者自评不计入；无法判定带缺失清单。
//   - acc-a-verdict-2：所需数据读不到 → 该项 undecidable（不是 fail 不是 pass），
//     缺失清单点名缺什么。
//
// 口径：
//   · 冻结判据：只用承诺登记时冻结的判据（commitment.criteria / commitment.criteriaVersion），
//     不用账本里后来升版的新判据（判据 v2 不改写老承诺的求值口径）。
//   · 三态：每条判据 pass / fail / undecidable；整体：全部 pass → pass；任一 fail → fail；
//     否则 undecidable（绝不把 undecidable 当 pass 或 fail）。
//   · 证据：每条判据必须挂可复跑证据引用（ref / command / path / verdictId）；无引用不算数。
//   · 执行者自评不计入：证据来源指向执行者（by === executor / source=self-assessment /
//     kind=self-report / selfAssessment=true）一律剔除到 excludedEvidence；剔除后没有
//     独立证据的判据 → undecidable + missing 点名缺独立证据。
//   · 非执行者视角：必须给 executor 与 verdictBy，且 verdictBy 不得等于 executor
//     （EVALUATOR_IS_EXECUTOR）。
//   · 触发：承诺到期（now >= deadline，trigger=deadline）或候选方声明完成
//     （trigger=declared-done + declaredBy）；都未满足 → EVALUATE_NOT_TRIGGERED。
//   · 所需数据读不到（observation.dataUnreadable=true，由 CLI 读 dataFile 失败标上）：
//     该判据一律 undecidable，missing 点名缺什么（criterion:<名>:data-unreadable(<路径>): <错误>）；
//     即使 observation 自述 outcome=pass 也不采信。
//   · 裁决入账：evaluateAndRegister 复用 lib/commitment-ledger.js 的 registerVerdict，
//     登记 v-* 内容寻址裁决（state / criterionVersions 冻结快照 / evidence / missing /
//     verdictBy / expiresAt / decidedAt），判据升版或到期后由 stale-scan 标陈旧。
import {
  CommitmentLedgerError,
  normalizeLedger,
  registerVerdict,
} from "./commitment-ledger.js";

export const SCHEMA = "verdict-evaluate/v1";
export const ITEM_SCHEMA = "verdict-evaluate-item/v1";
export const TRIGGERS = Object.freeze(["deadline", "declared-done"]);
export const CRITERION_STATES = Object.freeze(["pass", "fail", "undecidable"]);
export const SELF_ASSESSMENT_REASONS = Object.freeze([
  "executor-self-assessment",
  "self-assessment-source",
  "missing-ref",
  "invalid-evidence",
]);

export class VerdictEvaluateError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "VerdictEvaluateError";
    this.code = code;
    Object.assign(this, details);
  }
}

function fail(code, message, details = {}) {
  throw new VerdictEvaluateError(code, message, details);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function trimmed(value) {
  return typeof value === "string" ? value.trim() : "";
}

function toIso(value, field, code = "INVALID_FIELD") {
  if (value instanceof Date) {
    const ms = value.getTime();
    if (!Number.isFinite(ms)) fail(code, `${field} 不是合法时间`);
    return new Date(ms).toISOString();
  }
  const ms = typeof value === "number" ? value : Date.parse(String(value));
  if (!Number.isFinite(ms)) fail(code, `${field} 不是合法时间：${String(value)}`);
  return new Date(ms).toISOString();
}

export function normalizeTrigger(raw) {
  const text = trimmed(raw).toLowerCase();
  if (text === "") return undefined;
  if (text === "deadline" || text === "deadline-reached" || text === "deadline_reached" || text === "expired") {
    return "deadline";
  }
  if (
    text === "declared-done" ||
    text === "declared_done" ||
    text === "candidate-declared-done" ||
    text === "candidate_declared_done" ||
    text === "declared-complete" ||
    text === "declared_complete"
  ) {
    return "declared-done";
  }
  fail("INVALID_TRIGGER", `trigger 必须是 ${TRIGGERS.join("|")}：${String(raw)}`);
}

const PASS_WORDS = new Set(["pass", "passed", "met", "ok", "success", "succeeded", "true", "yes"]);
const FAIL_WORDS = new Set([
  "fail",
  "failed",
  "not-met",
  "not_met",
  "unmet",
  "missed",
  "not-passed",
  "not_passed",
  "false",
  "no",
]);
const UNDECIDABLE_WORDS = new Set([
  "undecidable",
  "unknown",
  "unreadable",
  "inconclusive",
  "pending",
]);

export function normalizeOutcome(raw) {
  if (raw === undefined || raw === null) return "missing";
  if (typeof raw === "boolean") return raw ? "pass" : "fail";
  if (typeof raw !== "string") return "invalid";
  const text = raw.trim().toLowerCase();
  if (text === "") return "missing";
  if (PASS_WORDS.has(text)) return "pass";
  if (FAIL_WORDS.has(text)) return "fail";
  if (UNDECIDABLE_WORDS.has(text)) return "undecidable";
  return "invalid";
}

/** 证据条目归一：可复跑引用 = ref | command | path | verdictId；无引用 → 无效证据。 */
export function normalizeEvidenceItem(raw) {
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text) return { valid: false, reason: "invalid-evidence", raw };
    return { valid: true, item: { ref: text } };
  }
  if (!isPlainObject(raw)) return { valid: false, reason: "invalid-evidence", raw };
  const item = { ...raw };
  const ref = trimmed(item.ref);
  if (ref) {
    item.ref = ref;
  } else {
    const command = trimmed(item.command);
    const filePath = trimmed(item.path);
    const verdictId = trimmed(item.verdictId ?? item.verdict_id);
    if (command) item.ref = `command:${command}`;
    else if (filePath) item.ref = `path:${filePath}`;
    else if (verdictId) item.ref = `verdict:${verdictId}`;
  }
  if (!trimmed(item.ref)) return { valid: false, reason: "missing-ref", raw: item };
  return { valid: true, item };
}

/** 执行者自评判定：来源直指执行者本人或显式自评标注。 */
export function isSelfAssessment(evidence, executor) {
  if (!isPlainObject(evidence)) return false;
  if (evidence.selfAssessment === true || evidence.self_assessment === true) return true;
  const source = String(evidence.source ?? "").trim().toLowerCase();
  const kind = String(evidence.kind ?? evidence.type ?? "").trim().toLowerCase();
  const by = trimmed(evidence.by ?? evidence.author ?? evidence.evaluator ?? "");
  if (["self-assessment", "self_assessment", "self-report", "self_report", "self"].includes(source)) {
    return true;
  }
  if (["self-assessment", "self_assessment", "self-report", "self_report"].includes(kind)) {
    return true;
  }
  if (executor && by && by.toLowerCase() === executor.trim().toLowerCase()) return true;
  return false;
}

function normalizeStringList(raw, field) {
  if (raw === undefined || raw === null) return [];
  if (typeof raw === "string") {
    const text = raw.trim();
    return text ? [text] : [];
  }
  if (!Array.isArray(raw)) fail("INVALID_FIELD", `${field} 必须是字符串或字符串数组`);
  const out = [];
  raw.forEach((item, i) => {
    const text = typeof item === "string" ? item.trim() : String(item ?? "").trim();
    if (!text) fail("INVALID_FIELD", `${field}[${i}] 不能为空`);
    out.push(text);
  });
  return out;
}

/** 冻结判据归一：commitment.criteria 定义优先，缺省按 commitment.criteriaVersion 映射补齐版本。 */
export function normalizeFrozenCriteria(raw, versionMap = {}) {
  if (!Array.isArray(raw) || raw.length === 0) {
    fail("CRITERIA_NOT_FOUND", "承诺缺少冻结判据（criteria 不能为空）");
  }
  const out = [];
  const seen = new Set();
  raw.forEach((c, i) => {
    if (!isPlainObject(c)) fail("INVALID_FIELD", `criteria[${i}] 必须是对象`);
    const criterion = trimmed(c.criterion ?? c.name);
    if (!criterion) fail("INVALID_FIELD", `criteria[${i}].criterion 不能为空`);
    if (seen.has(criterion)) fail("DUPLICATE_CRITERION", `冻结判据重名：${criterion}`);
    seen.add(criterion);
    let version = c.version;
    if (version === undefined || version === null) {
      version = isPlainObject(versionMap) ? versionMap[criterion] : undefined;
    }
    if (version === undefined || version === null) version = 1;
    const versionNum = Number(version);
    if (!Number.isInteger(versionNum) || versionNum < 1) {
      fail("INVALID_FIELD", `criteria[${i}].version 必须是正整数：${String(c.version)}`);
    }
    const def = {
      criterion,
      version: versionNum,
      kind: trimmed(c.kind) || "unspecified",
    };
    const statement = trimmed(c.statement);
    if (statement) def.statement = statement;
    const counterCase = trimmed(c.counterCase ?? c.counter_case);
    if (counterCase) def.counterCase = counterCase;
    out.push(def);
  });
  return out;
}

/** 从账本取承诺的冻结判据：优先承诺记录自带的 criteria，否则按 criteriaVersion 取账本判据。 */
export function frozenCriteriaOf(ledger, commitment) {
  if (!isPlainObject(commitment)) fail("INVALID_FIELD", "缺少承诺对象");
  const versionMap = isPlainObject(commitment.criteriaVersion) ? commitment.criteriaVersion : {};
  if (Array.isArray(commitment.criteria) && commitment.criteria.length > 0) {
    return normalizeFrozenCriteria(commitment.criteria, versionMap);
  }
  const names = Object.keys(versionMap);
  if (ledger && Array.isArray(ledger.criteria) && names.length > 0) {
    const picked = [];
    for (const name of names) {
      const want = Number(versionMap[name]);
      const rec = ledger.criteria.find(
        (c) => c && c.commitmentId === commitment.id && c.criterion === name && Number(c.version) === want,
      );
      if (!rec) fail("CRITERIA_NOT_FOUND", `承诺 ${commitment.id} 缺少冻结判据 ${name}@${want}`);
      picked.push(rec);
    }
    return normalizeFrozenCriteria(picked, versionMap);
  }
  fail("CRITERIA_NOT_FOUND", `承诺 ${commitment?.id ?? ""} 缺少冻结判据（criteria / criteriaVersion）`);
}

function missingItemFor(criterion, detail) {
  return `criterion:${criterion}:${detail}`;
}

/** 逐条判据求值（纯函数）。observation 缺省视为观测缺失 → undecidable。 */
export function evaluateCriterion(def, observation, { executor }) {
  const name = def.criterion;
  const base = {
    schema: ITEM_SCHEMA,
    criterion: name,
    version: def.version,
    kind: def.kind,
    state: "undecidable",
    evidence: [],
    excludedEvidence: [],
    missing: [],
  };

  if (!isPlainObject(observation)) {
    return { ...base, missing: [missingItemFor(name, "observation-missing")] };
  }

  // 所需数据读不到 → 一律 undecidable（不是 fail 不是 pass），缺失清单点名缺什么。
  if (observation.dataUnreadable === true) {
    const where = trimmed(observation.dataPath ?? observation.path) || "unknown";
    const error = trimmed(observation.error) || "read-failed";
    return {
      ...base,
      missing: [missingItemFor(name, `data-unreadable(${where}): ${error}`)],
    };
  }

  const rawEvidence = Array.isArray(observation.evidence)
    ? observation.evidence
    : observation.evidence === undefined || observation.evidence === null
      ? []
      : [observation.evidence];
  const adopted = [];
  const excluded = [];
  for (const raw of rawEvidence) {
    const norm = normalizeEvidenceItem(raw);
    if (!norm.valid) {
      excluded.push({
        raw: norm.raw ?? raw,
        reason: norm.reason === "missing-ref" ? "missing-ref" : "invalid-evidence",
      });
      continue;
    }
    if (isSelfAssessment(norm.item, executor)) {
      excluded.push({ ...norm.item, reason: "executor-self-assessment" });
      continue;
    }
    adopted.push(norm.item);
  }

  const missing = [];
  for (const item of normalizeStringList(observation.missing, "observations[].missing")) {
    missing.push(missingItemFor(name, item));
  }

  if (missing.length > 0) {
    return { ...base, evidence: adopted, excludedEvidence: excluded, missing };
  }

  // 执行者自评不计入：剔除后没有独立可复跑证据 → 不能 pass/fail，只能 undecidable。
  if (adopted.length === 0) {
    const hasSelfAssessment = excluded.some((x) => x.reason === "executor-self-assessment");
    const detail = hasSelfAssessment ? "independent-evidence" : "evidence-missing";
    return {
      ...base,
      excludedEvidence: excluded,
      missing: [missingItemFor(name, detail)],
    };
  }

  const outcome = normalizeOutcome(observation.outcome ?? observation.result ?? observation.state);
  if (outcome === "pass") {
    return { ...base, state: "pass", evidence: adopted, excludedEvidence: excluded };
  }
  if (outcome === "fail") {
    return { ...base, state: "fail", evidence: adopted, excludedEvidence: excluded };
  }
  if (outcome === "undecidable") {
    return {
      ...base,
      evidence: adopted,
      excludedEvidence: excluded,
      missing: [missingItemFor(name, "outcome-undecidable")],
    };
  }
  if (outcome === "missing") {
    return {
      ...base,
      evidence: adopted,
      excludedEvidence: excluded,
      missing: [missingItemFor(name, "outcome-missing")],
    };
  }
  return {
    ...base,
    evidence: adopted,
    excludedEvidence: excluded,
    missing: [
      missingItemFor(
        name,
        `outcome-invalid(${String(observation.outcome ?? observation.result ?? observation.state)})`,
      ),
    ],
  };
}

/**
 * 对一份承诺按冻结判据逐条求值，产出三态裁决（纯函数，不改账本）。
 * 输入：{ commitment, criteria?, observations, trigger?, declaredBy?, verdictBy, executor, now?, expiresAt? }
 */
export function evaluateCommitment(input = {}) {
  if (!isPlainObject(input)) fail("INVALID_FIELD", "求值输入必须是对象");
  const commitment = input.commitment;
  if (!isPlainObject(commitment)) fail("INVALID_FIELD", "缺少 commitment（承诺对象）");
  const commitmentId = trimmed(commitment.id);
  if (!commitmentId) fail("INVALID_FIELD", "commitment.id 不能为空");

  const verdictBy = trimmed(input.verdictBy ?? input.verdict_by);
  if (!verdictBy) fail("INVALID_FIELD", "verdictBy 不能为空（裁决者标识必填）");
  const executor = trimmed(input.executor);
  if (!executor) fail("INVALID_FIELD", "executor 不能为空（执行者标识必填）");
  if (verdictBy.toLowerCase() === executor.toLowerCase()) {
    fail(
      "EVALUATOR_IS_EXECUTOR",
      `裁决者不得是执行者本人（verdictBy=${verdictBy} 与 executor=${executor} 相同）：裁决不能靠自评`,
    );
  }

  const nowValue = input.now === undefined || input.now === null ? new Date() : input.now;
  const nowIso = toIso(nowValue, "now", "INVALID_NOW");
  const nowMs = Date.parse(nowIso);
  const deadlineIso = toIso(commitment.deadline, "commitment.deadline");
  const deadlineMs = Date.parse(deadlineIso);
  const declaredBy = trimmed(input.declaredBy ?? input.declared_by);

  let trigger = normalizeTrigger(input.trigger);
  if (trigger === undefined) {
    if (nowMs >= deadlineMs) trigger = "deadline";
    else if (declaredBy) trigger = "declared-done";
    else {
      fail(
        "EVALUATE_NOT_TRIGGERED",
        `承诺尚未到期（deadline=${deadlineIso}，now=${nowIso}）且候选方未声明完成，不能触发求值`,
      );
    }
  }
  if (trigger === "deadline") {
    if (!(nowMs >= deadlineMs)) {
      fail(
        "EVALUATE_NOT_TRIGGERED",
        `承诺尚未到期（deadline=${deadlineIso}，now=${nowIso}）且候选方未声明完成，不能触发求值`,
      );
    }
  } else if (trigger === "declared-done") {
    if (!declaredBy) {
      fail("DECLARED_BY_REQUIRED", "trigger=declared-done 需要 declaredBy（候选方声明完成的主体）");
    }
  }

  const criteriaDefs = Array.isArray(input.criteria) && input.criteria.length > 0
    ? normalizeFrozenCriteria(input.criteria, commitment.criteriaVersion)
    : frozenCriteriaOf(null, commitment);

  const observationsRaw = input.observations === undefined || input.observations === null
    ? []
    : input.observations;
  if (!Array.isArray(observationsRaw)) fail("INVALID_FIELD", "observations 必须是数组");
  const observations = new Map();
  observationsRaw.forEach((obs, i) => {
    if (!isPlainObject(obs)) fail("INVALID_FIELD", `observations[${i}] 必须是对象`);
    const name = trimmed(obs.criterion ?? obs.name);
    if (!name) fail("INVALID_FIELD", `observations[${i}].criterion 不能为空`);
    if (observations.has(name)) fail("DUPLICATE_OBSERVATION", `判据 ${name} 的观测重复出现`);
    observations.set(name, obs);
  });

  const criteria = criteriaDefs.map((def) => evaluateCriterion(def, observations.get(def.criterion), { executor }));
  const criterionVersions = {};
  for (const def of [...criteriaDefs].sort((a, b) => a.criterion.localeCompare(b.criterion))) {
    criterionVersions[def.criterion] = def.version;
  }

  let state;
  if (criteria.every((c) => c.state === "pass")) state = "pass";
  else if (criteria.some((c) => c.state === "fail")) state = "fail";
  else state = "undecidable";

  const evidence = [];
  for (const c of criteria) {
    for (const ev of c.evidence) {
      evidence.push({
        criterion: c.criterion,
        criterionVersion: c.version,
        state: c.state,
        ...ev,
      });
    }
  }
  const excludedEvidence = [];
  for (const c of criteria) {
    for (const ev of c.excludedEvidence) {
      excludedEvidence.push({ criterion: c.criterion, ...ev });
    }
  }
  const missing = criteria.flatMap((c) => c.missing);

  const expiresAt =
    input.expiresAt === undefined || input.expiresAt === null
      ? new Date(nowMs + 30 * 24 * 60 * 60 * 1000).toISOString()
      : toIso(input.expiresAt, "expiresAt");

  return {
    schema: SCHEMA,
    ok: true,
    commitmentId,
    trigger,
    ...(declaredBy ? { declaredBy } : {}),
    verdictBy,
    executor,
    evaluatedAt: nowIso,
    expiresAt,
    state,
    criterionVersions,
    criteria,
    evidence,
    missing,
    excludedEvidence,
  };
}

/**
 * 求值并登记进承诺登记账（复用 commitment-ledger 的 registerVerdict）。
 * 返回 { ledger, record, added, evaluation, verdictInput }；不改入参账本、不写文件。
 */
export function evaluateAndRegister(ledgerInput, input = {}, opts = {}) {
  const ledger = normalizeLedger(ledgerInput);
  if (!isPlainObject(input)) fail("INVALID_FIELD", "求值输入必须是对象");
  const commitmentId = trimmed(input.commitmentId ?? input.commitment_id ?? input.commitment?.id);
  if (!commitmentId) fail("INVALID_FIELD", "缺少 commitmentId");
  const commitment = ledger.commitments.find((c) => c && c.id === commitmentId);
  if (!commitment) fail("COMMITMENT_NOT_FOUND", `承诺不存在：${commitmentId}`);

  let evaluation;
  try {
    const criteria = frozenCriteriaOf(ledger, commitment);
    evaluation = evaluateCommitment({ ...input, commitment, criteria });
  } catch (err) {
    if (err instanceof CommitmentLedgerError && !(err instanceof VerdictEvaluateError)) {
      fail(err.code ?? "LEDGER_ERROR", err.message);
    }
    throw err;
  }
  const verdictInput = {
    commitmentId,
    state: evaluation.state,
    criterionVersions: evaluation.criterionVersions,
    evidence: evaluation.evidence,
    missing: evaluation.missing,
    verdictBy: evaluation.verdictBy,
    expiresAt: evaluation.expiresAt,
    decidedAt: evaluation.evaluatedAt,
  };
  const res = registerVerdict(ledger, verdictInput, { now: opts.now ?? evaluation.evaluatedAt });
  return { ledger: res.ledger, record: res.record, added: res.added, evaluation, verdictInput };
}