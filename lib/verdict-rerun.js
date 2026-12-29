// lib/verdict-rerun.js —— career us-h-arbiter-rerun-verdict：仲裁者按判据复跑裁决
//
// 故事：第三方 / 仲裁者（人）按历史裁决钉住的判据版本复跑任何一条历史裁决。
//   - acc-h-arbiter-1：带判据版本与证据的历史裁决 → 发起复跑 → 按该裁决钉住的
//     判据版本（frozen）重新求值并产出新裁决入账（rerunOf 关联旧裁决，读面旧裁决
//     reruns 列出复跑者），复跑证据（rerunEvidence）自包含且第三方可独立执行。
//   - acc-h-arbiter-2：判据在派发后被改动（违规）→ 核对（checkCriteriaIntegrity）
//     指出判据版本不一致（CRITERIA_VERSION_MISMATCH）；复跑拒绝以新判据（current）
//     裁决老承诺，只能按历史冻结版本复跑。
//
// 口径：
//   - 历史判据按裁决快照 criterionVersions 从登记账取出当时版本的判据定义（只追加账本
//     里旧版本仍在）；当前版本可能与快照不同（被升版），复跑报告 criteriaCheck 如实
//     指出不一致，但求值只用快照版本，绝不悄悄用新判据。
//   - 求值口径复用 lib/verdict-evaluate.js 的 evaluateCriterion（三态、证据引用、
//     执行者自评不计入、数据不可读/缺观测 → undecidable 与缺失清单），本模块只补充
//     复跑视角的输入适配（观测 map / 探针 / 声明人身份）与冻结判据解析。
//   - 裁决者与执行者分离；执行者（或声明人）自评不计入证据。
//   - 复跑产出 verdictPayload 交 registerVerdict 入账（rerunOf 指回旧裁决）。
//   - 本模块不读不写文件；CLI 见 scripts/verdict-rerun.mjs。
import {
  CommitmentLedgerError,
  currentCriteriaVersionMap,
  normalizeLedger,
  registerVerdict,
} from "./commitment-ledger.js";
import { evaluateCriterion } from "./verdict-evaluate.js";

export const SCHEMA = "verdict-rerun/v1";
export const CHECK_SCHEMA = "verdict-rerun-check/v1";
export const EVIDENCE_SCHEMA = "verdict-rerun-evidence/v1";
export const CRITERIA_SOURCES = Object.freeze(["frozen", "current"]);

export class VerdictRerunError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "VerdictRerunError";
    this.code = code;
    Object.assign(this, details);
  }
}

function fail(code, message, details = {}) {
  throw new VerdictRerunError(code, message, details);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyText(value, field) {
  if (typeof value !== "string" || value.trim() === "") {
    fail("INVALID_FIELD", `${field} 不能为空`);
  }
  return value.trim();
}

function optionalText(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.trim() === "") return undefined;
  return value.trim();
}

function timeMs(value, field) {
  const ms = typeof value === "number" ? value : Date.parse(String(value));
  if (!Number.isFinite(ms)) fail("INVALID_TIME", `${field} 不是合法时间：${String(value)}`);
  return ms;
}

function isoOf(input, field = "time") {
  return new Date(timeMs(input, field)).toISOString();
}

function sameIdentity(a, b) {
  return String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();
}

function sortedVersionMap(raw) {
  const out = {};
  if (!isPlainObject(raw)) return out;
  for (const key of Object.keys(raw).sort()) {
    const version = Number(raw[key]);
    if (Number.isInteger(version) && version > 0) out[key] = version;
  }
  return out;
}

function pickCriterionDef(rec) {
  const out = { criterion: rec.criterion, version: rec.version, kind: rec.kind };
  if (rec.statement !== undefined) out.statement = rec.statement;
  if (rec.counterCase !== undefined) out.counterCase = rec.counterCase;
  return out;
}

function findVerdict(ledger, verdictId) {
  const verdict = ledger.verdicts.find((v) => v && v.id === verdictId);
  if (!verdict) fail("VERDICT_NOT_FOUND", `裁决不存在：${verdictId}`);
  return verdict;
}

function resolveObservation(input, criterion, opts, context) {
  const observations = isPlainObject(input.observations) ? input.observations : null;
  if (observations) {
    if (Object.hasOwn(observations, criterion.criterion)) return observations[criterion.criterion];
    if (Object.hasOwn(observations, criterion.kind) && typeof observations[criterion.kind] === "object") {
      return observations[criterion.kind];
    }
  }
  if (typeof opts?.resolveObservation === "function") {
    try {
      return opts.resolveObservation(criterion, context);
    } catch (err) {
      return {
        unavailable: true,
        source: criterion.criterion,
        reason: String(err?.message ?? err),
      };
    }
  }
  return undefined;
}

// ── 复跑视角的观测适配（最终求值仍交给 verdict-evaluate.evaluateCriterion） ──────

const SELF_ASSESSMENT_SOURCES = Object.freeze([
  "executor",
  "executor-self-assessment",
  "self-assessment",
  "self-assessment-source",
  "self_assessment",
  "self-report",
  "self_report",
  "self",
  "candidate-self-assessment",
  "candidate-self-report",
]);

function isSelfAssessmentLike(item, identities) {
  if (!isPlainObject(item)) return false;
  if (item.selfAssessment === true || item.self_assessment === true) return true;
  if (item.independent === false) return true;
  const source = String(item.source ?? item.origin ?? item.kind ?? item.type ?? "").trim().toLowerCase();
  if (source) {
    if (SELF_ASSESSMENT_SOURCES.includes(source)) return true;
    if (source.startsWith("executor-") || source.startsWith("executor:") || source.startsWith("executor/")) return true;
    if (source.includes("self-assessment") || source.includes("self_assessment") || source.includes("self-report") || source.includes("self_report")) {
      return true;
    }
    if (source.startsWith("candidate-self")) return true;
  }
  const actorFields = [
    item.by,
    item.providedBy,
    item.provided_by,
    item.actor,
    item.author,
    item.submittedBy,
    item.submitted_by,
    item.evaluator,
  ];
  for (const raw of actorFields) {
    const actor = optionalText(raw);
    if (!actor) continue;
    const lower = actor.toLowerCase();
    if (lower === "executor" || lower.startsWith("executor:") || lower.startsWith("executor/")) return true;
    for (const identity of identities) {
      if (identity && sameIdentity(actor, identity)) return true;
    }
  }
  return false;
}

function markSelfAssessment(item) {
  if (isPlainObject(item)) return { ...item, selfAssessment: true };
  if (typeof item === "string") return { ref: item, selfAssessment: true };
  return item;
}

/** 把复跑观测适配到 verdict-evaluate 的形状（不改调用方对象）。 */
function prepareObservation(observation, identities) {
  if (!isPlainObject(observation)) return observation;
  const unavailable =
    observation.unavailable === true ||
    observation.unreadable === true ||
    observation.readable === false ||
    observation.status === "unavailable" ||
    observation.status === "unreadable";
  if (unavailable) {
    const where = optionalText(observation.dataPath ?? observation.path ?? observation.source) ?? "unknown";
    const reason = optionalText(observation.reason) ?? optionalText(observation.error) ?? "unreadable";
    return { ...observation, dataUnreadable: true, dataPath: where, error: reason };
  }
  const obsSelf = isSelfAssessmentLike(observation, identities);
  if (observation.evidence === undefined || observation.evidence === null) {
    return observation;
  }
  const list = Array.isArray(observation.evidence) ? observation.evidence : [observation.evidence];
  if (!obsSelf && !list.some((item) => isSelfAssessmentLike(item, identities))) {
    return observation;
  }
  return {
    ...observation,
    evidence: list.map((item) => (obsSelf || isSelfAssessmentLike(item, identities) ? markSelfAssessment(item) : item)),
  };
}

function evaluateFrozenCriterion(criterion, observation, ctx) {
  const identities = [ctx.executor, ctx.claimant].filter(Boolean);
  const obsSelf = isPlainObject(observation) && isSelfAssessmentLike(observation, identities);
  const prepared = prepareObservation(observation, identities);
  const result = evaluateCriterion(criterion, prepared, { executor: ctx.executor ?? ctx.claimant ?? "" });
  if (!obsSelf) return result;

  const excludedEvidence = Array.isArray(result.excludedEvidence) ? [...result.excludedEvidence] : [];
  if (!excludedEvidence.some((e) => e.reason === "executor-self-assessment")) {
    excludedEvidence.push({ ...observation, reason: "executor-self-assessment" });
  }
  const missing = (result.missing ?? []).map((item) =>
    item === `criterion:${criterion.criterion}:evidence-missing`
      ? `criterion:${criterion.criterion}:independent-evidence`
      : item,
  );
  return {
    ...result,
    state: result.evidence.length > 0 ? result.state : "undecidable",
    evidence: result.evidence ?? [],
    excludedEvidence,
    missing: result.state === "undecidable" ? missing : result.missing ?? [],
  };
}

/**
 * 核对一条裁决钉住的判据版本与承诺当前判据版本是否一致。
 * 判据在派发后被改动（升版/新增/移除）→ consistent:false、code CRITERIA_VERSION_MISMATCH，
 * 逐条列出不一致项，并明确拒绝以新判据裁决老承诺。
 */
export function checkCriteriaIntegrity(ledgerInput, verdictIdInput) {
  const ledger = normalizeLedger(ledgerInput);
  const verdictId = nonEmptyText(verdictIdInput, "verdictId");
  const verdict = findVerdict(ledger, verdictId);
  const frozen = sortedVersionMap(verdict.criterionVersions);
  const current = currentCriteriaVersionMap(ledger, verdict.commitmentId);
  const names = [...new Set([...Object.keys(frozen), ...Object.keys(current)])].sort();
  const mismatches = [];
  for (const name of names) {
    const f = frozen[name];
    const c = current[name];
    if (f === undefined) {
      mismatches.push({ criterion: name, frozen: null, current: c, kind: "added" });
    } else if (c === undefined) {
      mismatches.push({ criterion: name, frozen: f, current: null, kind: "removed" });
    } else if (Number(f) !== Number(c)) {
      mismatches.push({
        criterion: name,
        frozen: f,
        current: c,
        kind: Number(c) > Number(f) ? "bumped" : "diverged",
      });
    }
  }
  const missingDefinitions = [];
  for (const name of Object.keys(frozen)) {
    const exists = ledger.criteria.some(
      (cr) =>
        cr &&
        cr.commitmentId === verdict.commitmentId &&
        cr.criterion === name &&
        cr.version === frozen[name],
    );
    if (!exists) missingDefinitions.push({ criterion: name, version: frozen[name] });
  }
  const consistent = mismatches.length === 0 && missingDefinitions.length === 0;
  let message;
  if (consistent) {
    message = `判据版本一致：裁决 ${verdictId} 钉住 ${JSON.stringify(frozen)}`;
  } else {
    const parts = mismatches.map((m) =>
      m.frozen === null
        ? `${m.criterion}: 裁决未钉住，当前 v${m.current}`
        : m.current === null
          ? `${m.criterion}: 裁决钉住 v${m.frozen}，当前已移除`
          : `${m.criterion}: 裁决钉住 v${m.frozen}，当前 v${m.current}`,
    );
    for (const m of missingDefinitions) {
      parts.push(`${m.criterion}@v${m.version}: 账本缺该版本判据定义`);
    }
    message = `判据版本不一致：${parts.join("；")}；拒绝以新判据裁决老承诺`;
  }
  return {
    schema: CHECK_SCHEMA,
    ok: consistent,
    verdictId,
    commitmentId: verdict.commitmentId,
    consistent,
    refused: !consistent,
    code: consistent ? null : "CRITERIA_VERSION_MISMATCH",
    frozenCriterionVersions: frozen,
    currentCriterionVersions: current,
    mismatches,
    missingDefinitions,
    message,
  };
}

/**
 * 取一条历史裁决当时钉住的判据定义（按 criterionVersions 逐项从账本取对应版本）。
 * 返回 `{ verdict, commitment, criteria }`，criteria 按键排序、含当时版本的判据全文。
 */
export function resolveFrozenCriteria(ledgerInput, verdictIdInput) {
  const ledger = normalizeLedger(ledgerInput);
  const verdictId = nonEmptyText(verdictIdInput, "verdictId");
  const verdict = findVerdict(ledger, verdictId);
  const commitment = ledger.commitments.find((c) => c && c.id === verdict.commitmentId);
  if (!commitment) fail("COMMITMENT_NOT_FOUND", `承诺不存在：${verdict.commitmentId}`);
  const frozen = sortedVersionMap(verdict.criterionVersions);
  const names = Object.keys(frozen);
  if (names.length === 0) fail("NO_CRITERIA", `裁决没有钉住判据版本：${verdictId}`);
  const criteria = names.map((name) => {
    const version = frozen[name];
    const rec = ledger.criteria.find(
      (cr) =>
        cr &&
        cr.commitmentId === verdict.commitmentId &&
        cr.criterion === name &&
        cr.version === version,
    );
    if (!rec) {
      fail(
        "CRITERION_NOT_FOUND",
        `判据（承诺 ${verdict.commitmentId}）不存在该版本：${name}@${version}（裁决 ${verdictId} 钉住的历史判据必须可追溯）`,
      );
    }
    const out = { id: rec.id, criterion: rec.criterion, version: rec.version, kind: rec.kind };
    if (rec.statement !== undefined) out.statement = rec.statement;
    if (rec.counterCase !== undefined) out.counterCase = rec.counterCase;
    return out;
  });
  return { verdict, commitment, criteria };
}

function normalizeCriteriaSource(input) {
  const raw = input.criteriaSource ?? input.criteria_source ?? input.criteria;
  if (raw === undefined || raw === null || raw === "") return "frozen";
  if (typeof raw !== "string") fail("INVALID_FIELD", "criteriaSource 必须是 frozen|current");
  const source = raw.trim().toLowerCase();
  if (!CRITERIA_SOURCES.includes(source)) {
    fail("INVALID_FIELD", `criteriaSource 必须是 ${CRITERIA_SOURCES.join("|")}：${raw}`);
  }
  return source;
}

function assertRequestedVersionsMatchSnapshot(input, frozen, verdictId) {
  const raw = input.criterionVersions ?? input.criterion_versions;
  if (raw === undefined || raw === null) return;
  if (!isPlainObject(raw)) fail("INVALID_FIELD", "criterionVersions 必须是对象");
  const requested = {};
  for (const key of Object.keys(raw).sort()) {
    const version = Number(raw[key]);
    if (!Number.isInteger(version) || version < 1) {
      fail("INVALID_FIELD", `criterionVersions.${key} 必须是正整数`);
    }
    requested[key] = version;
  }
  if (JSON.stringify(requested) !== JSON.stringify(frozen)) {
    fail(
      "CRITERIA_VERSION_MISMATCH",
      `判据版本不一致：传入 ${JSON.stringify(requested)} 与裁决 ${verdictId} 钉住 ${JSON.stringify(frozen)} 不同；拒绝以新判据裁决老承诺`,
      { mismatches: [{ kind: "requested_vs_snapshot", requested, frozen }] },
    );
  }
}

function buildRerunEvidence({
  verdictId,
  commitmentId,
  criterionVersions,
  frozenCriteria,
  observations,
  probesPath,
}) {
  const bundle = {
    schema: EVIDENCE_SCHEMA,
    verdictId,
    commitmentId,
    criterionVersions,
    criteria: frozenCriteria.map(pickCriterionDef),
  };
  if (observations !== undefined) bundle.observations = JSON.parse(JSON.stringify(observations));
  if (probesPath !== undefined) bundle.probes = probesPath;
  return bundle;
}

function normalizeUpstream(input, verdict) {
  const raw = input.upstreamVersions ?? input.upstream_versions;
  if (raw === undefined || raw === null) {
    if (isPlainObject(verdict.upstreamVersions)) return { ...verdict.upstreamVersions };
    return undefined;
  }
  if (!isPlainObject(raw)) fail("INVALID_FIELD", "upstreamVersions 必须是对象");
  const normalized = {};
  for (const key of Object.keys(raw).sort()) {
    const value = raw[key];
    if (value === undefined || value === null || String(value).trim() === "") continue;
    normalized[key] = String(value).trim();
  }
  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

/**
 * 按历史裁决钉住的判据版本复跑求值（纯计算，不落盘）。返回复跑报告与 verdictPayload
 * （带 rerunOf 指回旧裁决，交 registerVerdict 入账）。
 */
export function rerunVerdict(ledgerInput, input = {}, opts = {}) {
  if (!isPlainObject(input)) fail("INVALID_FIELD", "复跑输入必须是对象");
  const ledger = normalizeLedger(ledgerInput);
  const verdictId = nonEmptyText(
    input.verdictId ?? input.verdict_id ?? input.verdict,
    "verdictId",
  );
  const verdict = findVerdict(ledger, verdictId);
  const commitment = ledger.commitments.find((c) => c && c.id === verdict.commitmentId);
  if (!commitment) fail("COMMITMENT_NOT_FOUND", `承诺不存在：${verdict.commitmentId}`);

  if (
    input.observations !== undefined &&
    input.observations !== null &&
    !isPlainObject(input.observations)
  ) {
    fail("INVALID_FIELD", "observations 必须是对象（判据名 → 观测）");
  }

  const verdictBy = nonEmptyText(input.verdictBy ?? input.verdict_by, "verdictBy");
  const nowMs =
    opts.now !== undefined
      ? timeMs(opts.now, "now")
      : input.now !== undefined && input.now !== null
        ? timeMs(input.now, "now")
        : Date.now();
  const decidedAt = isoOf(input.decidedAt ?? input.decided_at ?? nowMs, "decidedAt");
  const criteriaSource = normalizeCriteriaSource(input);
  const criteriaCheck = checkCriteriaIntegrity(ledger, verdictId);
  const snapshot = sortedVersionMap(verdict.criterionVersions);

  assertRequestedVersionsMatchSnapshot(input, snapshot, verdictId);

  if (criteriaSource === "current" && !criteriaCheck.consistent) {
    fail(
      "CRITERIA_VERSION_MISMATCH",
      `判据版本不一致：${criteriaCheck.message}（拒绝以新判据裁决老承诺 ${verdict.commitmentId}，请按裁决钉住的冻结版本复跑）`,
      {
        verdictId,
        commitmentId: verdict.commitmentId,
        frozenCriterionVersions: criteriaCheck.frozenCriterionVersions,
        currentCriterionVersions: criteriaCheck.currentCriterionVersions,
        mismatches: criteriaCheck.mismatches,
      },
    );
  }

  const { criteria: frozenCriteria } = resolveFrozenCriteria(ledger, verdictId);
  const criteria = [...frozenCriteria].sort((a, b) => a.criterion.localeCompare(b.criterion));

  const executor = optionalText(
    input.executor ?? input.executorId ?? input.executor_id ?? input.claim?.by,
  );
  const claimant = optionalText(input.claim?.by);
  if (executor && sameIdentity(verdictBy, executor)) {
    fail(
      "SELF_VERDICT_FORBIDDEN",
      `执行者与裁决者必须是不同主体：verdictBy=${verdictBy} executor=${executor}`,
    );
  }
  if (claimant && sameIdentity(verdictBy, claimant)) {
    fail(
      "SELF_VERDICT_FORBIDDEN",
      `完成声明人不能给自己裁决：verdictBy=${verdictBy} claimant=${claimant}`,
    );
  }

  const context = { commitmentId: verdict.commitmentId, now: decidedAt, verdictBy, executor, claimant };
  const criteriaReports = criteria.map((criterion) => {
    const observation = resolveObservation(input, criterion, opts, {
      ...context,
      criterion: criterion.criterion,
    });
    const result = evaluateFrozenCriterion(criterion, observation, { ...context });
    return {
      schema: result.schema,
      criterion: result.criterion,
      version: result.version,
      kind: result.kind,
      state: result.state,
      evidence: Array.isArray(result.evidence) ? result.evidence : [],
      excludedEvidence: Array.isArray(result.excludedEvidence) ? result.excludedEvidence : [],
      excludedSelfAssessments: (result.excludedEvidence ?? [])
        .filter((item) => item.reason === "executor-self-assessment")
        .map((item) => {
          const { reason, ...rest } = item;
          return rest;
        }),
      missing: Array.isArray(result.missing) ? result.missing : [],
    };
  });

  const states = criteriaReports.map((r) => r.state);
  const state = states.includes("fail")
    ? "fail"
    : states.includes("undecidable")
      ? "undecidable"
      : "pass";

  const evidence = [];
  const missing = [];
  const excludedSelfAssessments = [];
  for (const r of criteriaReports) {
    for (const item of r.evidence) {
      evidence.push({ ...item, criterion: r.criterion, criterionVersion: r.version, state: r.state });
    }
    for (const item of r.missing) missing.push(item);
    for (const item of r.excludedSelfAssessments) {
      excludedSelfAssessments.push({ criterion: r.criterion, version: r.version, item });
    }
  }

  const expiresAt = isoOf(
    input.expiresAt ?? input.expires_at ?? verdict.expiresAt ?? commitment.deadline,
    "expiresAt",
  );

  const verdictPayload = {
    commitmentId: verdict.commitmentId,
    state,
    verdictBy,
    criterionVersions: snapshot,
    evidence,
    missing,
    decidedAt,
    expiresAt,
    rerunOf: verdictId,
  };

  const upstreamVersions = normalizeUpstream(input, verdict);
  if (upstreamVersions !== undefined) verdictPayload.upstreamVersions = upstreamVersions;

  const explicitId = input.id === undefined || input.id === null ? null : nonEmptyText(input.id, "id");
  if (explicitId) verdictPayload.id = explicitId;

  const observationsProvided = input.observations !== undefined && input.observations !== null;
  const probesPath = optionalText(input.probesPath ?? input.probes_path ?? opts.probesPath);
  const rerunEvidence = buildRerunEvidence({
    verdictId,
    commitmentId: verdict.commitmentId,
    criterionVersions: snapshot,
    frozenCriteria: criteria,
    observations: observationsProvided ? input.observations : undefined,
    probesPath,
  });

  return {
    schema: SCHEMA,
    ok: true,
    command: "rerun",
    verdictId,
    rerunOf: verdictId,
    commitmentId: verdict.commitmentId,
    verdictBy,
    executor: executor ?? null,
    state,
    criteriaSource,
    criteriaCheck,
    criterionVersions: snapshot,
    frozenCriteria: criteria.map((c) => ({ ...c })),
    criteria: criteriaReports,
    evidence,
    missing,
    excludedSelfAssessments,
    decidedAt,
    expiresAt,
    rerunEvidence,
    verdictPayload,
  };
}

/**
 * 复跑并登记新裁决入账（rerunOf 关联旧裁决）。同内容重复复跑幂等返回原复核裁决。
 */
export function rerunAndRegister(ledgerInput, input = {}, opts = {}) {
  const ledger = normalizeLedger(ledgerInput);
  const report = rerunVerdict(ledger, input, opts);
  let registered;
  try {
    registered = registerVerdict(ledger, report.verdictPayload, { now: report.decidedAt });
  } catch (err) {
    if (err instanceof CommitmentLedgerError) fail(err.code, err.message);
    throw err;
  }
  return { report, ledger: registered.ledger, record: registered.record, added: registered.added };
}
