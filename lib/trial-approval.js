// lib/trial-approval.js —— career us-h-seeker-approve-trial：求职者拍板试作边界（三件套）
// （纯函数，零 IO；CLI 在 scripts/trial-approval.mjs）
//
// 故事：作为可竞承诺求职者（有可验证能力），对方发起试作时，由我确认范围、付费与否、
// 知情同意三件套后再开工，以便试作不会滑向白工、也不会被「先做整个系统我看看」拖进无偿范围。
//   - acc-h-trial-1：对方发起/要求一次试作 → 试作开始前，三件套必须齐备才开工：
//       ① 范围限定：交付物（deliverables）+ 停止点（stopPoint）写明
//       ② 付费与否：paid 显式写出（false 也算显式）
//       ③ 知情同意：产物归属（ownership）+ 用途（usage）经双方确认
//          （consent.confirmedBy 必须同时含 seeker 与 counterparty）+ 确认时间
//     且必须由求职者本人显式拍板（seekerApproval.approved=true + 时间）；
//     缺任一不开工并回报缺项（status=refused / code=TRIAL_BOUNDARY_INCOMPLETE / missing[]）。
//   - acc-h-trial-2：对方要求扩大试作范围 → 未经重新确认的追加一律拒绝
//       （status=rejected / code=SCOPE_EXPANSION_REQUIRES_NEW_BOUNDARY / rejectedAdditions[]）；
//     必须先重立三件套（reestablished，全量新条款）并经求职者再次拍板，
//     新边界 supersedes 旧边界（approval.revision+1）后才允许继续；
//     旧边界本身不被悄悄扩大（当前边界记录保持不变）。
//
// 边界本体复用 lib/trial-produce.js 的 confirmTrialBoundary（单一事实源）：批准的边界仍是
// `tb-*` 内容寻址记录，可直接交给 scripts/trial-produce.mjs produce 在边界内交付。
import { createHash } from "node:crypto";
import { checkTrialRequest, confirmTrialBoundary } from "./trial-produce.js";

export const SCHEMA = "trial-approval/v1";
export const APPROVAL_ID_PREFIX = "ta";

export class TrialApprovalError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "TrialApprovalError";
    this.code = code;
    Object.assign(this, details);
  }
}

function fail(code, message, details = {}) {
  throw new TrialApprovalError(code, message, details);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function trimmed(value) {
  return typeof value === "string" ? value.trim() : "";
}

function sha256Hex(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function contentId(prefix, content) {
  return `${prefix}-${sha256Hex(JSON.stringify(content)).slice(0, 12)}`;
}

function toIsoTime(value, field) {
  const ms = typeof value === "number" ? value : Date.parse(String(value));
  if (!Number.isFinite(ms)) fail("INVALID_FIELD", `${field} 不是合法时间：${String(value)}`);
  return new Date(ms).toISOString();
}

function buildApproval(boundary, { seeker, counterparty, approvedBy, approvedAt, revision = 1, supersedes = null }) {
  const core = {
    boundaryId: boundary.id,
    commitmentId: boundary.commitmentId,
    criteriaVersion: boundary.criteriaVersion,
    seeker,
    counterparty,
    approvedBy,
    approvedAt,
    revision,
    supersedes,
  };
  return {
    schema: SCHEMA,
    id: contentId(APPROVAL_ID_PREFIX, core),
    ...core,
    checks: { scope: true, paid: true, consent: true },
    startAllowed: true,
  };
}

/**
 * 求职者侧审核对方发起的试作提案：三件套齐备 + 双方确认 + 求职者显式拍板 → 批准边界；
 * 缺任一 → refused 并 missing 点名缺项（不开工）；求职者明确拒绝 → declined。
 *
 * 输入：{ commitmentId, criteriaVersion, counterparty, seeker, deliverables, stopPoint,
 *        paid, consent: { ownership, usage, confirmedBy, confirmedAt },
 *        seekerApproval: { approved: true, at, by? } }
 */
export function reviewTrialProposal(input = {}, opts = {}) {
  if (!isPlainObject(input)) fail("INVALID_FIELD", "试作提案必须是对象");

  const rawApproval = input.seekerApproval;
  if (isPlainObject(rawApproval) && rawApproval.approved === false) {
    return {
      ok: false,
      status: "declined",
      code: "SEEKER_DECLINED",
      startAllowed: false,
      schema: SCHEMA,
      missing: [],
      boundary: null,
      approval: null,
      report: "求职者已拍板拒绝此次试作，不开工。",
    };
  }

  const seeker = trimmed(input.seeker);
  const counterparty = trimmed(input.counterparty);
  const missing = [];
  if (!seeker) missing.push("seeker");
  if (!counterparty) missing.push("counterparty");

  // ① 范围（交付物+停止点）② 付费与否显式 ③ 知情同意基础字段：复用试作内核同一口径
  const conf = confirmTrialBoundary(input);
  if (!conf.ok) missing.push(...conf.missing);

  // ③ 知情同意：产物归属与用途经「双方」确认——confirmedBy 必须同时含 seeker 与 counterparty
  if (seeker && counterparty && conf.ok) {
    const confirmedBy = Array.isArray(input.consent?.confirmedBy)
      ? input.consent.confirmedBy.map((x) => trimmed(x)).filter(Boolean)
      : [];
    if (!confirmedBy.includes(seeker) || !confirmedBy.includes(counterparty)) {
      missing.push("consent.confirmedBy");
    }
  }

  // 求职者显式拍板（三件套由我确认后再开工）
  let approvedAt = null;
  let approvedBy = seeker;
  if (!isPlainObject(rawApproval) || rawApproval.approved !== true) {
    missing.push("seekerApproval");
  } else {
    if (rawApproval.at !== undefined && rawApproval.at !== null) {
      approvedAt = toIsoTime(rawApproval.at, "seekerApproval.at");
    } else if (opts.now !== undefined && opts.now !== null) {
      approvedAt = toIsoTime(opts.now, "now");
    } else {
      missing.push("seekerApproval.at");
    }
    const by = trimmed(rawApproval.by);
    if (by) {
      if (seeker && by !== seeker) {
        fail("INVALID_FIELD", `seekerApproval.by 必须是求职者本人（${seeker}）：${by}`);
      }
      approvedBy = by;
    }
  }

  const uniqueMissing = [...new Set(missing)];
  if (uniqueMissing.length > 0) {
    return {
      ok: false,
      status: "refused",
      code: "TRIAL_BOUNDARY_INCOMPLETE",
      startAllowed: false,
      schema: SCHEMA,
      missing: uniqueMissing,
      boundary: null,
      approval: null,
      report: `试作三件套不齐（或缺双方确认/求职者拍板），不开工；缺项：${uniqueMissing.join("、")}`,
    };
  }

  const boundary = conf.boundary;
  const approval = buildApproval(boundary, {
    seeker,
    counterparty,
    approvedBy,
    approvedAt,
    revision: 1,
    supersedes: null,
  });
  return {
    ok: true,
    status: "approved",
    code: null,
    startAllowed: true,
    schema: SCHEMA,
    missing: [],
    boundary,
    approval,
    report: `试作三件套齐备且经双方确认，求职者 ${seeker} 已拍板（${approvedAt}），可开工；边界 ${boundary.id}。`,
  };
}

/**
 * 对方追加试作范围时的审核：未经重立三件套 + 求职者再次拍板，一律拒绝。
 *
 * 输入：current（已批准的边界或 review/expand 结果记录），
 *       expansion = { additions?: [], request?: { deliverables?, additions?, continueBeyondStopPoint?,
 *                   beyondStopPoint?, stopPoint? }, reestablished?: <全量新三件套提案含 seeker/counterparty/seekerApproval> }
 * 只有 `reestablished` 完整通过 reviewTrialProposal（三件套齐备 + 双方确认 + 求职者拍板）且
 * 确实形成新边界（id 变化、不丢弃已确认交付物）时，才输出 approved/reapproved 的新边界。
 */
export function reviewScopeExpansion(currentInput, expansionInput = {}, opts = {}) {
  if (!isPlainObject(expansionInput)) fail("INVALID_FIELD", "范围追加输入必须是对象");
  const current = isPlainObject(currentInput?.boundary) ? currentInput.boundary : currentInput;
  const currentConf = confirmTrialBoundary(current);
  if (!currentConf.ok) {
    return {
      ok: false,
      status: "refused",
      code: "CURRENT_BOUNDARY_INVALID",
      allowed: false,
      continueAllowed: false,
      startAllowed: false,
      schema: SCHEMA,
      missing: currentConf.missing,
      rejectedAdditions: [],
      previousBoundaryId: null,
      boundary: null,
      approval: null,
      report: `当前试作边界无效（缺项：${currentConf.missing.join("、")}），不能继续。`,
    };
  }
  const boundary = currentConf.boundary;
  const previousRevision = Number.isInteger(currentInput?.approval?.revision) ? currentInput.approval.revision : 1;

  const requestedChanges = [];
  const seen = new Set();
  const addChange = (item, reason) => {
    const key = `${item}::${reason}`;
    if (seen.has(key)) return;
    seen.add(key);
    requestedChanges.push({ item, reason });
  };

  if (expansionInput.additions !== undefined && expansionInput.additions !== null) {
    if (!Array.isArray(expansionInput.additions)) {
      fail("INVALID_FIELD", "expansion.additions 必须是数组");
    }
    for (const raw of expansionInput.additions) {
      const item = typeof raw === "string" ? raw.trim() : JSON.stringify(raw);
      if (!item) fail("INVALID_FIELD", "expansion.additions 不能含空项");
      addChange(item, "addition_requires_new_boundary");
    }
  }

  let req = {};
  if (expansionInput.request !== undefined && expansionInput.request !== null) {
    if (!isPlainObject(expansionInput.request)) fail("INVALID_FIELD", "expansion.request 必须是对象");
    req = expansionInput.request;
    const scope = checkTrialRequest(boundary, req);
    for (const oob of scope.outOfBoundary) addChange(oob.item, oob.reason);
  }

  const hasReestablished = expansionInput.reestablished !== undefined && expansionInput.reestablished !== null;
  if (requestedChanges.length === 0 && !hasReestablished) {
    fail("INVALID_FIELD", "范围追加必须有 additions/request 或重立的三件套（reestablished）");
  }

  const rejectedBase = (details = {}) => ({
    ok: false,
    status: "rejected",
    code: "SCOPE_EXPANSION_REQUIRES_NEW_BOUNDARY",
    allowed: false,
    continueAllowed: false,
    startAllowed: false,
    schema: SCHEMA,
    missing: [],
    rejectedAdditions: requestedChanges,
    previousBoundaryId: boundary.id,
    boundary: null,
    approval: null,
    ...details,
  });

  if (!hasReestablished) {
    return rejectedBase({
      report: `追加范围未经重新确认，一律拒绝：${requestedChanges
        .map((x) => `${x.item}（${x.reason}）`)
        .join("、")}；请先重立三件套（交付物与停止点 / 付费与否 / 知情同意双方确认）并经求职者拍板后再继续。`,
    });
  }

  const re = reviewTrialProposal(expansionInput.reestablished, opts);
  if (re.status === "declined") {
    return {
      ok: false,
      status: "declined",
      code: "SEEKER_DECLINED",
      allowed: false,
      continueAllowed: false,
      startAllowed: false,
      schema: SCHEMA,
      missing: [],
      rejectedAdditions: requestedChanges,
      previousBoundaryId: boundary.id,
      boundary: null,
      approval: null,
      report: "求职者拒绝重立三件套；追加范围一律不执行。",
    };
  }
  if (!re.ok) {
    return rejectedBase({
      missing: re.missing,
      detailCode: re.code,
      report: `重立的三件套不齐，追加一律拒绝（缺项：${re.missing.join("、")}）；补齐三件套并经求职者拍板后再继续。`,
    });
  }

  const nextBoundary = re.boundary;
  if (nextBoundary.id === boundary.id) {
    return rejectedBase({
      missing: ["reestablished"],
      report: "重立的三件套与当前边界完全相同，未覆盖追加范围；追加一律拒绝。",
    });
  }
  const nextIds = new Set(nextBoundary.deliverables.map((d) => d.id));
  const dropped = boundary.deliverables.map((d) => d.id).filter((id) => !nextIds.has(id));
  if (dropped.length > 0) {
    return rejectedBase({
      missing: ["deliverables"],
      droppedDeliverables: dropped,
      report: `重立的三件套丢弃了已确认交付物 ${dropped.join("、")}，不视为扩大范围；拒绝继续。`,
    });
  }

  const revision = previousRevision + 1;
  const approval = buildApproval(nextBoundary, {
    seeker: re.approval.seeker,
    counterparty: re.approval.counterparty,
    approvedBy: re.approval.approvedBy,
    approvedAt: re.approval.approvedAt,
    revision,
    supersedes: boundary.id,
  });
  return {
    ok: true,
    status: "approved",
    code: null,
    reapproved: true,
    allowed: true,
    continueAllowed: true,
    startAllowed: true,
    schema: SCHEMA,
    missing: [],
    acceptedAdditions: requestedChanges,
    previousBoundaryId: boundary.id,
    boundary: nextBoundary,
    approval,
    report: `已重立三件套并经求职者拍板（修订 ${approval.revision}，取代 ${boundary.id}）；追加范围获批，可继续；新边界 ${nextBoundary.id}。`,
  };
}

/**
 * 试作开始前的门禁：只有三件套齐备且附求职者拍板记录（approval 与边界一致、双方均在
 * consent.confirmedBy 中）才允许开工；否则 refused 并回报缺项/原因。
 */
export function gateTrialStart(record) {
  if (!isPlainObject(record)) fail("INVALID_FIELD", "开工门禁输入必须是对象");

  if (record.ok === false && record.boundary === null) {
    return {
      ok: false,
      status: "refused",
      code: record.code ?? "TRIAL_BOUNDARY_INCOMPLETE",
      startAllowed: false,
      schema: SCHEMA,
      missing: Array.isArray(record.missing) ? [...record.missing] : ["seekerApproval"],
      boundary: null,
      approval: null,
      report: record.report ?? "试作三件套不齐，不开工。",
    };
  }

  const boundaryInput = record.boundary ?? record;
  const conf = confirmTrialBoundary(boundaryInput);
  if (!conf.confirmed) {
    return {
      ok: false,
      status: "refused",
      code: "TRIAL_BOUNDARY_INCOMPLETE",
      startAllowed: false,
      schema: SCHEMA,
      missing: conf.missing,
      boundary: null,
      approval: null,
      report: `试作三件套不齐，不开工；缺项：${conf.missing.join("、")}`,
    };
  }

  const approval = isPlainObject(record.approval) ? record.approval : null;
  if (!approval || record.status !== "approved" || record.startAllowed !== true) {
    return {
      ok: false,
      status: "refused",
      code: "SEEKER_APPROVAL_REQUIRED",
      startAllowed: false,
      schema: SCHEMA,
      missing: ["seekerApproval"],
      boundary: null,
      approval: null,
      report: "试作尚未经求职者拍板确认三件套，不开工；缺项：seekerApproval",
    };
  }
  if (approval.boundaryId !== conf.boundary.id) {
    return {
      ok: false,
      status: "refused",
      code: "APPROVAL_BOUNDARY_MISMATCH",
      startAllowed: false,
      schema: SCHEMA,
      missing: ["approval.boundaryId"],
      boundary: null,
      approval: null,
      report: "求职者拍板记录与试作边界不一致，不开工。",
    };
  }
  const confirmedBy = Array.isArray(conf.boundary.consent?.confirmedBy) ? conf.boundary.consent.confirmedBy : [];
  if (!confirmedBy.includes(approval.seeker) || !confirmedBy.includes(approval.counterparty)) {
    return {
      ok: false,
      status: "refused",
      code: "TRIAL_BOUNDARY_INCOMPLETE",
      startAllowed: false,
      schema: SCHEMA,
      missing: ["consent.confirmedBy"],
      boundary: null,
      approval: null,
      report: "产物归属与用途未经双方确认（consent.confirmedBy 缺当事方），不开工；缺项：consent.confirmedBy",
    };
  }
  return {
    ok: true,
    status: "approved",
    code: null,
    startAllowed: true,
    schema: SCHEMA,
    missing: [],
    boundary: conf.boundary,
    approval,
    report: `试作三件套齐备且经双方确认（求职者 ${approval.seeker} 已拍板），可开工；边界 ${conf.boundary.id}。`,
  };
}