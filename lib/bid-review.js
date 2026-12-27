// lib/bid-review.js —— career us-h-recruiter-decide-bid：招聘方审议价书与试作并结构化拍板
//
// 故事：可核招聘方（要可裁决的录用依据）把候选方的竞价、试作结果与证据摆在一张卡上，
// 用结构化卡片拍板，拍板留痕、可复跑，口头「行吧」不算数。
//   - acc-h-bid-1：候选方提交竞价（含试作结果）→ 招聘方审批 → 卡片展示
//     承诺 id + 判据版本 + 可复跑证据 + 在险额与期限；以三形（接受/拒绝/需补充）作答。
//   - acc-h-bid-2：候选方引用历史履约记录 → 招聘方审阅 → 过期裁决标陈旧且不可作为接受依据
//     （引用的陈旧裁决/过期履约记录标 stale + staleReasons，不能计入可复跑证据，接受被拒）。
//
// 口径：
//   - 承诺 id / 判据版本 / 在险额 / 期限来自承诺登记账（commitment-ledger/v1）；
//     卡片上的判据版本是承诺当前冻结的 criterion → version 映射（键排序）。
//   - 试作结果沿用试作交付形态（status=delivered + deliverables[].evidence[]）；
//     缺试作 / 未交付 / 试作与竞价承诺不一致 → 卡片记阻断项，不能接受。
//   - 可复跑证据 = 命令（command）| 路径（path）| 裁决 id（verdictId，账本可查）。
//     自述（只有 ref/note）不计入；引用账本里已陈旧/过期的裁决不计入并标「需重新举证」。
//   - 陈旧判定与 commitment-ledger 同口径：审阅时先在内存账本上做一次陈旧扫描
//     （不写回原账本）：到期（now >= expiresAt）、判据升版/新增/移除、既有 stale 标记
//     都会让裁决标 stale 并带 staleReasons；履约记录（fr-*）同样识别 stale / 到期 /
//     判据版本变化。
//   - 三形作答：accept（接受）| reject（拒绝）| need_more_info（需补充）——其余文本
//     （如「行吧」「ok」）一律 INVALID_DECISION 拒绝，不落账。
//   - 接受被阻断：卡片存在阻断项（含任一陈旧引用）时 accept 一律拒绝
//     （STALE_ACCEPTANCE_BLOCKED / ACCEPT_BLOCKED），只能 reject 或 need_more_info。
//   - 拍板留痕 append-only：拍板记录内容寻址 id（bd-<sha12>），同内容重复提交幂等返回
//     原记录（added:false），记录里带 cardId / 承诺 id / 判据版本 / 在险额 / 期限 /
//     证据 / 陈旧引用 / 决定人 / 时间，可复跑（同一输入+同一 now 生成同 id 卡片）。
//
// 本模块纯函数、零 IO；落盘与 CLI 见 scripts/bid-review.mjs。
import { createHash } from "node:crypto";

import {
  CommitmentLedgerError,
  currentCriteriaVersionMap,
  normalizeLedger,
  readView,
  scanStale,
} from "./commitment-ledger.js";

export const CARD_SCHEMA = "bid-review-card/v1";
export const STORE_SCHEMA = "bid-decisions/v1";
export const DECISION_FORMS = Object.freeze(["accept", "reject", "need_more_info"]);
export const DECISION_LABELS = Object.freeze({
  accept: "接受",
  reject: "拒绝",
  need_more_info: "需补充",
});

export class BidReviewError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "BidReviewError";
    this.code = code;
    Object.assign(this, details);
  }
}

function fail(code, message, details = {}) {
  throw new BidReviewError(code, message, details);
}

/** 确定性的 JSON 值：对象键排序、忽略 undefined 与 `id`（内容寻址不算 id）。 */
function canonicalValue(value) {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalValue).join(",")}]`;
  const keys = Object.keys(value)
    .filter((k) => k !== "id" && value[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalValue(value[k])}`).join(",")}}`;
}

function sha256Hex(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function contentId(prefix, content) {
  return `${prefix}-${sha256Hex(canonicalValue(content)).slice(0, 12)}`;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyText(value, field) {
  if (typeof value !== "string" || value.trim() === "") fail("INVALID_FIELD", `${field} 不能为空`);
  return value.trim();
}

function optionalText(value, field) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.trim() === "") {
    fail("INVALID_FIELD", `${field} 必须是非空字符串`);
  }
  return value.trim();
}

function isoTime(value, field, { fallback } = {}) {
  const raw = value === undefined || value === null ? fallback : value;
  if (raw === undefined || raw === null) fail("INVALID_FIELD", `${field} 不能为空`);
  const ms = typeof raw === "number" ? raw : Date.parse(String(raw));
  if (!Number.isFinite(ms)) fail("INVALID_FIELD", `${field} 不是合法时间：${String(raw)}`);
  return new Date(ms).toISOString();
}

function nowIso(opts = {}) {
  return isoTime(opts.now, "now", { fallback: new Date().toISOString() });
}

function sortedVersionMap(raw, field) {
  if (!isPlainObject(raw)) fail("INVALID_FIELD", `${field} 必须是 { 判据名: 版本号 } 对象`);
  const out = {};
  for (const key of Object.keys(raw).sort()) {
    const textKey = key.trim();
    if (!textKey) fail("INVALID_FIELD", `${field} 判据名不能为空`);
    const version = Number(raw[key]);
    if (!Number.isInteger(version) || version < 1) {
      fail("INVALID_FIELD", `${field}.${key} 必须是正整数：${String(raw[key])}`);
    }
    out[textKey] = version;
  }
  return out;
}

function versionTextOf(versionMap) {
  const keys = Object.keys(versionMap ?? {}).sort();
  return keys.length === 0 ? "-" : keys.map((k) => `${k}@v${versionMap[k]}`).join(", ");
}

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

// ── 履约记录 / 陈旧判定 ───────────────────────────────────────────────────

function normalizeFulfillmentRecords(raw) {
  if (raw === undefined || raw === null) return [];
  if (Array.isArray(raw)) return raw.filter((r) => isPlainObject(r));
  if (isPlainObject(raw)) {
    if (Array.isArray(raw.records)) return raw.records.filter((r) => isPlainObject(r));
    if (Array.isArray(raw.fulfillments)) return raw.fulfillments.filter((r) => isPlainObject(r));
  }
  fail("INVALID_FIELD", "fulfillments 必须是履约记录数组或 { records: [] } / 履约记录存储");
}

function criterionVersionReasons(snapshot, current, add) {
  for (const name of Object.keys(current).sort()) {
    const cur = current[name];
    const snap = snapshot[name];
    if (snap === undefined) {
      add(`criterion_added(${name}:${cur})`);
      continue;
    }
    const got = Number(snap);
    if (!Number.isInteger(got) || got < cur) {
      add(`criterion_bumped(${name}:${snapshot[name]}->${cur})`);
    } else if (got > cur) {
      add(`criterion_version_unknown(${name}:${got})`);
    }
  }
  for (const name of Object.keys(snapshot).sort()) {
    if (current[name] === undefined) add(`criterion_removed(${name})`);
  }
}

function fulfillmentStaleReasons(rec, ctx) {
  const reasons = [];
  const add = (reason) => {
    if (!reasons.includes(reason)) reasons.push(reason);
  };
  for (const existing of Array.isArray(rec.staleReasons) ? rec.staleReasons : []) {
    if (typeof existing === "string" && existing.trim()) add(existing.trim());
  }
  if (reasons.length === 0 && rec.stale === true) add("stale_flagged");
  if (rec.expiresAt !== undefined && rec.expiresAt !== null) {
    const expMs = Date.parse(String(rec.expiresAt));
    if (Number.isFinite(expMs) && ctx.nowMs >= expMs) add(`expired(${new Date(expMs).toISOString()})`);
  }
  if (isPlainObject(rec.criterionVersions)) {
    const current = ctx.currentVersionsFor(rec.commitmentId);
    if (current) {
      criterionVersionReasons(sortedVersionMap(rec.criterionVersions, "fulfillment.criterionVersions"), current, add);
    }
  }
  if (
    ctx.scalarCriteriaVersion !== null &&
    rec.commitmentId === ctx.commitmentId &&
    (typeof rec.criteriaVersion === "string" || typeof rec.criteriaVersion === "number")
  ) {
    const recVersion = String(rec.criteriaVersion).trim();
    if (recVersion && recVersion !== ctx.scalarCriteriaVersion) {
      add(`criterion_bumped(${recVersion}->${ctx.scalarCriteriaVersion})`);
    }
  }
  return reasons;
}

// ── 证据归一（可复跑：command | path | verdictId） ─────────────────────────

function normalizeEvidenceEntry(raw, where, ctx, source, defaultDeliverable) {
  let input = raw;
  if (typeof input === "string") {
    const s = input.trim();
    if (!s) fail("INVALID_FIELD", `${where} 不能为空`);
    if (/^cmd:/i.test(s)) input = { command: s.replace(/^cmd:\s*/i, "") };
    else if (/^command:/i.test(s)) input = { command: s.replace(/^command:\s*/i, "") };
    else if (/^file:/i.test(s)) input = { path: s.replace(/^file:\s*/i, "") };
    else if (/^path:/i.test(s)) input = { path: s.replace(/^path:\s*/i, "") };
    else if (/^v-[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s)) input = { verdictId: s };
    else input = { ref: s };
  }
  if (!isPlainObject(input)) fail("INVALID_FIELD", `${where} 必须是字符串或对象`);

  const out = { source };
  const criterion = optionalText(input.criterion, `${where}.criterion`);
  if (criterion !== undefined) out.criterion = criterion;
  const deliverable = optionalText(input.deliverable ?? input.deliverableId, `${where}.deliverable`);
  if (deliverable !== undefined) out.deliverable = deliverable;
  else if (defaultDeliverable !== undefined) out.deliverable = defaultDeliverable;

  const command = optionalText(input.command, `${where}.command`);
  if (command !== undefined) out.command = command;
  const pathText = optionalText(input.path, `${where}.path`);
  if (pathText !== undefined) out.path = pathText;
  if (input.exitCode !== undefined && input.exitCode !== null) {
    if (!Number.isInteger(input.exitCode)) fail("INVALID_FIELD", `${where}.exitCode 必须是整数`);
    out.exitCode = input.exitCode;
  }
  const sha = optionalText(input.sha256, `${where}.sha256`);
  if (sha !== undefined) out.sha256 = sha;
  const note = optionalText(input.note, `${where}.note`);
  if (note !== undefined) out.note = note;

  let verdictId = optionalText(input.verdictId ?? input.verdict_id, `${where}.verdictId`);
  if (verdictId === undefined && isPlainObject(input.verdict) && typeof input.verdict.id === "string") {
    verdictId = optionalText(input.verdict.id, `${where}.verdict.id`);
  } else if (verdictId === undefined && typeof input.verdict === "string" && /^v-/.test(input.verdict.trim())) {
    verdictId = input.verdict.trim();
  }
  const refText = optionalText(input.ref, `${where}.ref`);
  if (verdictId === undefined && refText !== undefined && /^v-[A-Za-z0-9][A-Za-z0-9._-]*$/.test(refText)) {
    verdictId = refText;
  }
  if (verdictId !== undefined) {
    if (!/^v-[A-Za-z0-9][A-Za-z0-9._-]*$/.test(verdictId)) {
      fail("INVALID_FIELD", `${where}.verdictId 非法：${verdictId}（形态 v-...）`);
    }
    out.verdictId = verdictId;
  } else if (refText !== undefined) {
    out.ref = refText;
  }

  const hasDirect = Boolean(command || pathText);
  if (verdictId !== undefined) {
    const verdict = ctx.verdictsById.get(verdictId);
    if (!verdict) {
      out.reproducible = hasDirect;
      out.resolved = false;
      out.standing = "unknown";
      out.stale = false;
      out.staleReasons = [];
      out.usableForAcceptance = hasDirect;
      ctx.blockers.push({
        code: "EVIDENCE_VERDICT_NOT_FOUND",
        message: `证据引用的裁决不在登记账：${verdictId}（不可作为可复跑证据）`,
        verdictId,
      });
    } else {
      const reasons = Array.isArray(verdict.staleReasons) ? [...verdict.staleReasons] : [];
      const stale = verdict.stale === true || reasons.length > 0;
      if (stale && reasons.length === 0) reasons.push("stale_flagged");
      out.reproducible = true;
      out.resolved = true;
      out.verdictState = verdict.state;
      out.verdictCommitmentId = verdict.commitmentId;
      out.stale = stale;
      out.staleReasons = reasons;
      out.standing = stale ? "stale" : "current";
      out.usableForAcceptance = !stale;
      if (stale) {
        out.requiresReevidence = true;
        ctx.staleCitations.push({
          source: "evidence",
          kind: "verdict",
          id: verdictId,
          staleReasons: reasons,
          requiresReevidence: true,
        });
        ctx.addStaleEvidenceBlocker();
      }
    }
  } else {
    out.reproducible = hasDirect;
    out.stale = false;
    out.staleReasons = [];
    out.standing = hasDirect ? "current" : "unusable";
    out.usableForAcceptance = hasDirect;
  }
  return out;
}

// ── 历史履约记录引用归一 ───────────────────────────────────────────────────

const VERDICT_ID_RE = /^v-[A-Za-z0-9][A-Za-z0-9._-]*$/;
const FULFILLMENT_ID_RE = /^fr-[A-Za-z0-9][A-Za-z0-9._-]*$/;

function normalizeHistoryEntry(raw, i, ctx) {
  const where = `history[${i}]`;
  let verdictId = null;
  let recordId = null;
  let inline = null;
  let refLabel = null;

  if (typeof raw === "string") {
    const s = raw.trim();
    if (!s) fail("INVALID_FIELD", `${where} 不能为空`);
    if (VERDICT_ID_RE.test(s)) verdictId = s;
    else if (FULFILLMENT_ID_RE.test(s)) recordId = s;
    else fail("INVALID_FIELD", `${where} 无法识别引用：${s}（应为 v-... 裁决 id 或 fr-... 履约记录 id）`);
  } else if (isPlainObject(raw)) {
    verdictId = optionalText(raw.verdictId ?? raw.verdict_id, `${where}.verdictId`) ?? null;
    if (verdictId === null && typeof raw.verdict === "string" && VERDICT_ID_RE.test(raw.verdict.trim())) {
      verdictId = raw.verdict.trim();
    }
    recordId =
      optionalText(
        raw.recordId ??
          raw.record_id ??
          raw.fulfillmentId ??
          raw.fulfillment_id ??
          (typeof raw.record === "string" ? raw.record : undefined),
        `${where}.recordId`,
      ) ?? null;
    const refText = optionalText(raw.ref, `${where}.ref`);
    if (refText !== undefined) {
      refLabel = refText;
      if (verdictId === null && VERDICT_ID_RE.test(refText)) verdictId = refText;
      else if (recordId === null && FULFILLMENT_ID_RE.test(refText)) recordId = refText;
    }
    if (verdictId === null && recordId === null) {
      const idText = typeof raw.id === "string" ? raw.id.trim() : "";
      if (VERDICT_ID_RE.test(idText)) verdictId = idText;
      else if (FULFILLMENT_ID_RE.test(idText)) recordId = idText;
      else inline = raw;
    }
  } else {
    fail("INVALID_FIELD", `${where} 必须是字符串或对象`);
  }

  if (verdictId !== null) {
    if (!VERDICT_ID_RE.test(verdictId)) {
      fail("INVALID_FIELD", `${where}.verdictId 非法：${verdictId}（形态 v-...）`);
    }
    const v = ctx.verdictsById.get(verdictId);
    if (!v) {
      ctx.blockers.push({
        code: "HISTORY_RECORD_NOT_FOUND",
        message: `引用的历史履约裁决不在登记账：${verdictId}`,
        verdictId,
      });
      return {
        ref: refLabel ?? verdictId,
        kind: "verdict",
        id: verdictId,
        resolved: false,
        stale: false,
        staleReasons: [],
        standing: "unknown",
        usableForAcceptance: false,
      };
    }
    const reasons = Array.isArray(v.staleReasons) ? [...v.staleReasons] : [];
    const stale = v.stale === true || reasons.length > 0;
    if (stale && reasons.length === 0) reasons.push("stale_flagged");
    if (stale) {
      ctx.staleCitations.push({
        source: "history",
        kind: "verdict",
        id: verdictId,
        staleReasons: reasons,
        requiresReevidence: true,
      });
      ctx.addStaleHistoryBlocker();
    }
    const item = {
      ref: refLabel ?? verdictId,
      kind: "verdict",
      id: verdictId,
      resolved: true,
      commitmentId: v.commitmentId,
      state: v.state,
      criterionVersions: v.criterionVersions ? { ...v.criterionVersions } : {},
      evidence: Array.isArray(v.evidence) ? [...v.evidence] : [],
      decidedAt: v.decidedAt,
      expiresAt: v.expiresAt,
      verdictBy: v.verdictBy,
      stale,
      staleReasons: reasons,
      standing: stale ? "stale" : "current",
      usableForAcceptance: !stale,
    };
    if (stale) item.requiresReevidence = true;
    if (v.rerunOf !== undefined) item.rerunOf = v.rerunOf;
    if (Array.isArray(v.reruns) && v.reruns.length > 0) item.reruns = [...v.reruns];
    return item;
  }

  if (recordId !== null) {
    if (!FULFILLMENT_ID_RE.test(recordId)) {
      fail("INVALID_FIELD", `${where}.recordId 非法：${recordId}（形态 fr-...）`);
    }
    const rec = ctx.recordsById.get(recordId);
    if (!rec) {
      ctx.blockers.push({
        code: "HISTORY_RECORD_NOT_FOUND",
        message: `引用的历史履约记录不在履约账：${recordId}`,
        recordId,
      });
      return {
        ref: refLabel ?? recordId,
        kind: "fulfillment",
        id: recordId,
        resolved: false,
        stale: false,
        staleReasons: [],
        standing: "unknown",
        usableForAcceptance: false,
      };
    }
    const reasons = fulfillmentStaleReasons(rec, ctx);
    const stale = rec.stale === true || reasons.length > 0;
    if (stale && reasons.length === 0) reasons.push("stale_flagged");
    if (stale) {
      ctx.staleCitations.push({
        source: "history",
        kind: "fulfillment",
        id: recordId,
        staleReasons: reasons,
        requiresReevidence: true,
      });
      ctx.addStaleHistoryBlocker();
    }
    const item = {
      ref: refLabel ?? recordId,
      kind: "fulfillment",
      id: recordId,
      resolved: true,
      commitmentId: rec.commitmentId,
      criteriaVersion: rec.criteriaVersion,
      date: rec.date,
      submittedTo: rec.submittedTo,
      expiresAt: rec.expiresAt,
      evidence: Array.isArray(rec.evidence) ? rec.evidence.map((e) => ({ ...e })) : [],
      stale,
      staleReasons: reasons,
      standing: stale ? "stale" : "current",
      usableForAcceptance: !stale,
    };
    if (stale) item.requiresReevidence = true;
    return item;
  }

  // 内联历史记录（没在账本里登记，按自带字段判陈旧）
  const reasons = [];
  const add = (reason) => {
    if (!reasons.includes(reason)) reasons.push(reason);
  };
  for (const existing of Array.isArray(inline.staleReasons) ? inline.staleReasons : []) {
    if (typeof existing === "string" && existing.trim()) add(existing.trim());
  }
  if (reasons.length === 0 && inline.stale === true) add("stale_flagged");
  if (inline.expiresAt !== undefined && inline.expiresAt !== null) {
    const expMs = Date.parse(String(inline.expiresAt));
    if (Number.isFinite(expMs) && ctx.nowMs >= expMs) add(`expired(${new Date(expMs).toISOString()})`);
  }
  if (isPlainObject(inline.criterionVersions)) {
    const current = ctx.currentVersionsFor(inline.commitmentId);
    if (current) {
      criterionVersionReasons(sortedVersionMap(inline.criterionVersions, `${where}.criterionVersions`), current, add);
    }
  }
  const stale = reasons.length > 0;
  const isVerdict = inline.state !== undefined || inline.verdictBy !== undefined || inline.criterionVersions !== undefined;
  const kind = isVerdict ? "verdict" : "fulfillment";
  const idText = typeof inline.id === "string" && inline.id.trim() ? inline.id.trim() : `inline-${i + 1}`;
  if (stale) {
    ctx.staleCitations.push({
      source: "history",
      kind,
      id: idText,
      staleReasons: reasons,
      requiresReevidence: true,
    });
    ctx.addStaleHistoryBlocker();
  }
  const item = {
    ref: refLabel ?? idText,
    kind,
    id: idText,
    resolved: true,
    stale,
    staleReasons: reasons,
    standing: stale ? "stale" : "current",
    usableForAcceptance: !stale,
  };
  if (typeof inline.commitmentId === "string") item.commitmentId = inline.commitmentId;
  if (typeof inline.state === "string") item.state = inline.state;
  if (inline.criterionVersions && isPlainObject(inline.criterionVersions)) {
    item.criterionVersions = { ...inline.criterionVersions };
  }
  if (inline.criteriaVersion !== undefined) item.criteriaVersion = inline.criteriaVersion;
  if (inline.expiresAt !== undefined) item.expiresAt = inline.expiresAt;
  if (inline.decidedAt !== undefined) item.decidedAt = inline.decidedAt;
  if (inline.date !== undefined) item.date = inline.date;
  if (stale) item.requiresReevidence = true;
  return item;
}

// ── 试作结果归一 ──────────────────────────────────────────────────────────

function normalizeTrial(rawTrial, ctx) {
  const empty = {
    present: false,
    delivered: false,
    status: "missing",
    deliverables: [],
    evidenceCount: 0,
    stale: false,
    staleReasons: [],
    standing: "missing",
  };
  if (rawTrial === undefined || rawTrial === null) return { trial: empty, evidence: [] };

  let trialRaw = rawTrial;
  let recordId = null;
  if (typeof trialRaw === "string") {
    const id = trialRaw.trim();
    if (!FULFILLMENT_ID_RE.test(id)) fail("INVALID_FIELD", `trial 引用非法：${id}（形态 fr-...）`);
    recordId = id;
    const rec = ctx.recordsById.get(id);
    if (!rec) {
      ctx.blockers.push({
        code: "TRIAL_RECORD_NOT_FOUND",
        message: `trial 引用的履约记录不在履约账：${id}`,
        recordId: id,
      });
      return { trial: empty, evidence: [] };
    }
    trialRaw = rec;
  } else if (isPlainObject(trialRaw)) {
    const rid = optionalText(
      trialRaw.recordId ?? trialRaw.record_id ?? trialRaw.fulfillmentId ?? (typeof trialRaw.record === "string" ? trialRaw.record : undefined),
      "trial.recordId",
    );
    if (rid !== undefined && !Array.isArray(trialRaw.deliverables)) {
      recordId = rid;
      const rec = ctx.recordsById.get(rid);
      if (rec) trialRaw = { ...rec, ...trialRaw, id: rec.id };
    }
  }
  if (!isPlainObject(trialRaw)) fail("INVALID_FIELD", "trial 必须是试作结果对象或履约记录 id");

  let status = typeof trialRaw.status === "string" ? trialRaw.status.trim() : "";
  if (!status) {
    if (trialRaw.ok === true) status = "delivered";
    else if (trialRaw.ok === false) status = "failed";
    else if (recordId !== null) status = "delivered";
    else status = "unknown";
  }
  const delivered = status === "delivered" && trialRaw.ok !== false;

  const deliverables = [];
  const evidence = [];
  const rawDeliverables = Array.isArray(trialRaw.deliverables) ? trialRaw.deliverables : null;
  if (rawDeliverables) {
    rawDeliverables.forEach((d, di) => {
      if (!isPlainObject(d)) fail("INVALID_FIELD", `trial.deliverables[${di}] 必须是对象`);
      const idText = optionalText(d.id ?? d.deliverable, `trial.deliverables[${di}].id`) ?? `d${di + 1}`;
      const title = optionalText(d.title, `trial.deliverables[${di}].title`);
      const list = Array.isArray(d.evidence) ? d.evidence : [];
      if (list.length === 0 && (typeof d.path === "string" || typeof d.command === "string")) {
        list.push({
          ...(typeof d.path === "string" ? { path: d.path } : {}),
          ...(typeof d.command === "string" ? { command: d.command } : {}),
          ...(d.exitCode !== undefined ? { exitCode: d.exitCode } : {}),
          ...(typeof d.sha256 === "string" ? { sha256: d.sha256 } : {}),
        });
      }
      list.forEach((ev, ei) => {
        evidence.push(normalizeEvidenceEntry(ev, `trial.deliverables[${di}].evidence[${ei}]`, ctx, "trial", idText));
      });
      const summary = { id: idText, evidenceCount: list.length };
      if (title !== undefined) summary.title = title;
      if (d.stoppedAt !== undefined) summary.stoppedAt = d.stoppedAt;
      if (typeof d.sha256 === "string") summary.sha256 = d.sha256;
      deliverables.push(summary);
    });
  } else if (Array.isArray(trialRaw.evidence)) {
    trialRaw.evidence.forEach((ev, ei) => {
      evidence.push(normalizeEvidenceEntry(ev, `trial.evidence[${ei}]`, ctx, "trial", undefined));
    });
    evidence.forEach((ev) => {
      const idText = ev.deliverable ?? "deliverable";
      if (!deliverables.some((d) => d.id === idText)) {
        deliverables.push({ id: idText, evidenceCount: 0 });
      }
    });
    for (const d of deliverables) {
      d.evidenceCount = evidence.filter((e) => (e.deliverable ?? "deliverable") === d.id).length;
    }
  }

  const reasons = fulfillmentStaleReasons(trialRaw, ctx);
  const stale = trialRaw.stale === true || reasons.length > 0;
  if (stale && reasons.length === 0) reasons.push("stale_flagged");
  if (stale) {
    for (const ev of evidence) {
      ev.stale = true;
      ev.staleReasons = [...reasons];
      ev.standing = "stale";
      ev.usableForAcceptance = false;
      ev.requiresReevidence = true;
    }
    const sid = typeof trialRaw.id === "string" && trialRaw.id.trim() ? trialRaw.id.trim() : (recordId ?? "trial");
    ctx.staleCitations.push({
      source: "trial",
      kind: "fulfillment",
      id: sid,
      staleReasons: reasons,
      requiresReevidence: true,
    });
    ctx.addBlocker("STALE_TRIAL_RESULT", `试作结果已陈旧（${reasons.join(", ")}），不可作为接受依据，需重新举证`);
  }

  const trial = {
    present: true,
    delivered,
    ok: delivered,
    status,
    evidenceCount: evidence.length,
    deliverables,
    stale,
    staleReasons: reasons,
    standing: stale ? "stale" : "current",
  };
  if (recordId !== null) trial.recordId = recordId;
  else if (typeof trialRaw.id === "string" && trialRaw.id.trim()) trial.recordId = trialRaw.id.trim();
  if (typeof trialRaw.boundaryId === "string") trial.boundaryId = trialRaw.boundaryId;
  if (typeof trialRaw.stopPoint === "string") trial.stopPoint = trialRaw.stopPoint;
  if (trialRaw.stoppedAt !== undefined) trial.stoppedAt = trialRaw.stoppedAt;
  if (trialRaw.producedAt !== undefined) trial.producedAt = trialRaw.producedAt;
  if (trialRaw.producedAt === undefined && trialRaw.date !== undefined) trial.producedAt = trialRaw.date;
  if (trialRaw.criteriaVersion !== undefined) trial.criteriaVersion = trialRaw.criteriaVersion;
  if (trialRaw.commitmentId !== undefined) trial.commitmentId = trialRaw.commitmentId;

  if (!delivered) {
    ctx.addBlocker(
      "TRIAL_NOT_DELIVERED",
      `试作结果未交付（status=${status}），不可作为接受依据`,
      { status },
    );
  }
  if (trial.commitmentId !== undefined && trial.commitmentId !== ctx.commitmentId) {
    ctx.addBlocker(
      "TRIAL_COMMITMENT_MISMATCH",
      `试作结果属承诺 ${String(trial.commitmentId)}，与竞价承诺 ${ctx.commitmentId} 不一致`,
      { trialCommitmentId: trial.commitmentId, commitmentId: ctx.commitmentId },
    );
  }
  if (!delivered) {
    return { trial, evidence: [] };
  }
  return { trial, evidence };
}

// ── 审阅卡 ────────────────────────────────────────────────────────────────

/**
 * 生成招聘方审阅卡（纯计算）。输入：
 *   { bid, ledger, fulfillments?, commitmentId?, reviewer? }，opts.now 固定审阅时间。
 * 卡片展示 承诺 id + 判据版本 + 可复跑证据 + 在险额与期限 + 竞价/试作/历史履约引用，
 * 并给出三形作答（accept / reject / need_more_info）。
 */
export function buildReviewCard(input = {}, opts = {}) {
  if (!isPlainObject(input)) fail("INVALID_FIELD", "审阅输入必须是对象");
  const bid = input.bid;
  if (!isPlainObject(bid)) fail("INVALID_FIELD", "缺少竞价书 bid（对象）");
  const commitmentId = nonEmptyText(
    bid.commitmentId ?? bid.commitment_id ?? input.commitmentId,
    "bid.commitmentId",
  );

  let ledger;
  try {
    ledger = normalizeLedger(input.ledger);
  } catch (err) {
    if (err instanceof CommitmentLedgerError) fail(err.code, err.message);
    throw err;
  }
  const now = nowIso(opts);
  const nowMs = Date.parse(now);

  // 审阅时在内存账本上做一次陈旧扫描（不写回原账本）：过期/判据升版/已有 stale 都标出来。
  const { ledger: effectiveLedger } = scanStale(ledger, { now });
  const commitmentRecord = effectiveLedger.commitments.find((c) => c && c.id === commitmentId);
  if (!commitmentRecord) fail("COMMITMENT_NOT_FOUND", `承诺不存在：${commitmentId}`);

  let view;
  try {
    view = readView(effectiveLedger, { commitmentId });
  } catch (err) {
    if (err instanceof CommitmentLedgerError) fail(err.code, err.message);
    throw err;
  }
  const commitmentView = view.commitments[0];
  const criteriaVersions = { ...currentCriteriaVersionMap(effectiveLedger, commitmentId) };

  const verdictsById = new Map();
  for (const v of view.verdicts) verdictsById.set(v.id, v);
  // 其他承诺的历史裁决也要能解析（跨承诺引用历史履约记录）。
  for (const v of effectiveLedger.verdicts) {
    if (!v || typeof v !== "object" || verdictsById.has(v.id)) continue;
    const reasons = Array.isArray(v.staleReasons) ? v.staleReasons : [];
    const stale = v.stale === true || reasons.length > 0;
    verdictsById.set(v.id, {
      id: v.id,
      commitmentId: v.commitmentId,
      state: v.state,
      criterionVersions: v.criterionVersions,
      evidence: v.evidence,
      verdictBy: v.verdictBy,
      decidedAt: v.decidedAt,
      expiresAt: v.expiresAt,
      rerunOf: v.rerunOf,
      stale,
      staleReasons: stale && reasons.length === 0 ? ["stale_flagged"] : reasons,
    });
  }
  const recordsById = new Map();
  for (const rec of normalizeFulfillmentRecords(input.fulfillments)) {
    if (typeof rec.id === "string" && rec.id.trim()) recordsById.set(rec.id.trim(), rec);
  }

  const blockers = [];
  const staleCitations = [];
  const bidScalarVersion =
    typeof bid.criteriaVersion === "string" || typeof bid.criteriaVersion === "number"
      ? String(bid.criteriaVersion).trim()
      : null;

  const ctx = {
    commitmentId,
    nowMs,
    verdictsById,
    recordsById,
    blockers,
    staleCitations,
    scalarCriteriaVersion: bidScalarVersion,
    currentVersionsFor(cid) {
      if (cid === commitmentId) return criteriaVersions;
      if (typeof cid === "string" && cid.trim()) {
        const map = currentCriteriaVersionMap(effectiveLedger, cid);
        return Object.keys(map).length > 0 ? map : null;
      }
      return null;
    },
    addBlocker(code, message, details = {}) {
      if (blockers.some((b) => b.code === code)) return;
      blockers.push({ code, message, ...details });
    },
    addStaleHistoryBlocker() {
      ctx.addBlocker(
        "STALE_HISTORY_CITED",
        "引用的历史履约记录已陈旧（过期裁决/判据升版），不可作为接受依据，需重新举证",
        { staleCount: staleCitations.length },
      );
    },
    addStaleEvidenceBlocker() {
      ctx.addBlocker(
        "STALE_EVIDENCE_CITED",
        "可复跑证据引用的裁决已陈旧（过期/判据升版），不计入证据覆盖，需重新举证",
        { staleCount: staleCitations.length },
      );
    },
  };

  // 判据版本核对：竞价书/试作声明的版本快照必须与承诺当前冻结版本一致。
  let declaredVersions = null;
  if (bid.criterionVersions !== undefined && bid.criterionVersions !== null) {
    declaredVersions = sortedVersionMap(bid.criterionVersions, "bid.criterionVersions");
  } else if (isPlainObject(bid.criteriaVersion)) {
    declaredVersions = sortedVersionMap(bid.criteriaVersion, "bid.criteriaVersion");
  }
  if (declaredVersions !== null && !sameJson(declaredVersions, criteriaVersions)) {
    ctx.addBlocker(
      "CRITERIA_VERSION_MISMATCH",
      `竞价书声明判据版本 ${JSON.stringify(declaredVersions)} 与承诺当前判据版本 ${JSON.stringify(criteriaVersions)} 不一致`,
      { declared: declaredVersions, current: criteriaVersions },
    );
  }
  if (isPlainObject(bid.trial) && isPlainObject(bid.trial.criterionVersions)) {
    const trialVersions = sortedVersionMap(bid.trial.criterionVersions, "bid.trial.criterionVersions");
    if (!sameJson(trialVersions, criteriaVersions)) {
      ctx.addBlocker(
        "CRITERIA_VERSION_MISMATCH",
        `试作结果声明判据版本 ${JSON.stringify(trialVersions)} 与承诺当前判据版本 ${JSON.stringify(criteriaVersions)} 不一致`,
        { declared: trialVersions, current: criteriaVersions },
      );
    }
  }

  const trialResult = normalizeTrial(bid.trial ?? input.trial, ctx);
  if (!trialResult.trial.present) {
    ctx.addBlocker("NO_TRIAL_RESULT", "缺试作结果：竞价书必须附候选方的试作结果（含可复跑证据）");
  }
  const trial = trialResult.trial;

  if (
    bidScalarVersion !== null &&
    trial.criteriaVersion !== undefined &&
    trial.criteriaVersion !== null &&
    typeof trial.criteriaVersion !== "object" &&
    String(trial.criteriaVersion).trim() !== "" &&
    String(trial.criteriaVersion).trim() !== bidScalarVersion
  ) {
    ctx.addBlocker(
      "CRITERIA_VERSION_MISMATCH",
      `试作结果判据版本 ${String(trial.criteriaVersion)} 与竞价书声明 ${bidScalarVersion} 不一致`,
      { bidCriteriaVersion: bidScalarVersion, trialCriteriaVersion: String(trial.criteriaVersion) },
    );
  }

  const evidence = [];
  if (bid.evidence !== undefined && bid.evidence !== null) {
    if (!Array.isArray(bid.evidence)) fail("INVALID_FIELD", "bid.evidence 必须是数组");
    bid.evidence.forEach((ev, i) => {
      evidence.push(normalizeEvidenceEntry(ev, `bid.evidence[${i}]`, ctx, "bid", undefined));
    });
  }
  evidence.push(...trialResult.evidence);
  const usableEvidenceCount = evidence.filter((e) => e.reproducible && e.usableForAcceptance).length;
  if (usableEvidenceCount === 0) {
    ctx.addBlocker("NO_REPRODUCIBLE_EVIDENCE", "缺可复跑证据（命令/路径/裁决 id 至少一条）");
  }

  const rawHistory = [];
  if (Array.isArray(bid.history)) rawHistory.push(...bid.history);
  else if (bid.history !== undefined && bid.history !== null) fail("INVALID_FIELD", "bid.history 必须是数组");
  if (Array.isArray(bid.references)) rawHistory.push(...bid.references);
  const history = rawHistory.map((raw, i) => normalizeHistoryEntry(raw, i, ctx));

  const bidder = optionalText(
    bid.bidder ?? bid.candidate ?? bid.by ?? bid.submittedBy ?? bid.submitted_by,
    "bid.bidder",
  );
  let amount;
  if (bid.amount !== undefined && bid.amount !== null) {
    amount = Number(bid.amount);
    if (!Number.isFinite(amount) || amount < 0) {
      fail("INVALID_FIELD", `bid.amount 必须是非负数字：${String(bid.amount)}`);
    }
  }
  const currency = optionalText(bid.currency, "bid.currency");
  const note = optionalText(bid.note ?? bid.terms, "bid.note");
  const submittedAt =
    bid.submittedAt !== undefined && bid.submittedAt !== null
      ? isoTime(bid.submittedAt, "bid.submittedAt")
      : undefined;
  const bidId = optionalText(bid.id, "bid.id");

  const bidSummary = {};
  if (bidId !== undefined) bidSummary.id = bidId;
  if (bidder !== undefined) bidSummary.bidder = bidder;
  if (amount !== undefined) bidSummary.amount = amount;
  if (currency !== undefined) bidSummary.currency = currency;
  if (note !== undefined) bidSummary.note = note;
  if (submittedAt !== undefined) bidSummary.submittedAt = submittedAt;
  if (bidScalarVersion !== null) bidSummary.criteriaVersion = bidScalarVersion;
  if (declaredVersions !== null) bidSummary.criterionVersions = declaredVersions;

  const answers = [...DECISION_FORMS];
  const canAccept = blockers.length === 0;
  const core = {
    commitmentId,
    criteriaVersion: criteriaVersions,
    criterionVersions: criteriaVersions,
    criteriaVersionLabel: versionTextOf(criteriaVersions),
    atRisk: commitmentView.atRisk,
    deadline: commitmentView.deadline,
    commitment: {
      id: commitmentId,
      deliver: [...(commitmentView.deliver ?? [])],
      refuse: [...(commitmentView.refuse ?? [])],
      criteria: (commitmentView.criteria ?? []).map((c) => ({ ...c })),
      deadline: commitmentView.deadline,
      atRisk: commitmentView.atRisk,
    },
    candidate: bidder ?? null,
    bid: bidSummary,
    trial: {
      ...trial,
      deliverables: trial.deliverables.map((d) => ({ ...d })),
      staleReasons: [...trial.staleReasons],
    },
    evidence,
    usableEvidenceCount,
    history,
    staleCitations,
    blockers,
    canAccept,
    answers,
    answerLabels: { ...DECISION_LABELS },
  };
  const card = {
    schema: CARD_SCHEMA,
    id: contentId("brc", core),
    generatedAt: now,
    ...core,
  };
  const reviewer = optionalText(opts.reviewer ?? input.reviewer, "reviewer");
  if (reviewer !== undefined) card.reviewer = reviewer;
  return card;
}

// ── 三形拍板 + 留痕账 ─────────────────────────────────────────────────────

export function emptyDecisionStore() {
  return { schema: STORE_SCHEMA, decisions: [] };
}

export function normalizeDecisionStore(doc) {
  if (doc === undefined || doc === null) return emptyDecisionStore();
  if (!isPlainObject(doc)) fail("STORE_INVALID", "拍板留痕账必须是 JSON 对象");
  if (doc.schema !== STORE_SCHEMA) {
    fail("STORE_INVALID", `拍板留痕账 schema 必须是 ${STORE_SCHEMA}：${String(doc.schema)}`);
  }
  if (!Array.isArray(doc.decisions)) fail("STORE_INVALID", "拍板留痕账 decisions 必须是数组");
  return {
    schema: STORE_SCHEMA,
    decisions: doc.decisions.map((d, i) => {
      if (!isPlainObject(d)) fail("STORE_INVALID", `decisions[${i}] 必须是对象`);
      return {
        ...d,
        evidence: Array.isArray(d.evidence) ? d.evidence.map((e) => ({ ...e })) : [],
        staleCitations: Array.isArray(d.staleCitations) ? d.staleCitations.map((s) => ({ ...s })) : [],
      };
    }),
  };
}

/** 三形归一：accept 接受 | reject 拒绝 | need_more_info 需补充；其余文本一律拒绝。 */
export function normalizeDecisionForm(raw) {
  if (typeof raw !== "string" || raw.trim() === "") {
    fail("INVALID_DECISION", "拍板必须以三形作答（accept 接受 / reject 拒绝 / need_more_info 需补充），缺 decision");
  }
  const text = raw.trim();
  const lower = text.toLowerCase().replace(/[\s-]+/g, "_");
  if (lower === "accept" || text === "接受") return "accept";
  if (lower === "reject" || text === "拒绝") return "reject";
  if (
    ["need_more_info", "needs_more_info", "request_more_info", "request_more_information", "need_info", "more_info"].includes(
      lower,
    ) ||
    text === "需补充" ||
    text === "要求补充"
  ) {
    return "need_more_info";
  }
  fail(
    "INVALID_DECISION",
    `拍板必须以三形作答（accept 接受 / reject 拒绝 / need_more_info 需补充），口头/自由文本不算数：「${text}」`,
  );
}

function decisionContentOf(rec) {
  const core = {
    cardId: rec.cardId,
    commitmentId: rec.commitmentId,
    decision: rec.decision,
    by: rec.by,
    criteriaVersion: rec.criteriaVersion,
    atRisk: rec.atRisk,
    deadline: rec.deadline,
    evidence: rec.evidence,
    staleCitations: rec.staleCitations,
  };
  if (rec.note !== undefined) core.note = rec.note;
  return core;
}

/**
 * 招聘方在审阅卡上以三形拍板并留痕（append-only）。
 * 返回 `{ store, record, added }`；同内容重复提交返回原记录（added:false）。
 * accept 在卡片有阻断项（含任一陈旧引用）时被拒（STALE_ACCEPTANCE_BLOCKED / ACCEPT_BLOCKED）。
 */
export function recordBidDecision(storeInput, card, input = {}, opts = {}) {
  const store = normalizeDecisionStore(storeInput);
  if (!isPlainObject(card) || card.schema !== CARD_SCHEMA) {
    fail("CARD_INVALID", `拍板卡必须是 ${CARD_SCHEMA}`);
  }
  if (!isPlainObject(input)) fail("INVALID_FIELD", "拍板输入必须是对象");
  const cardId = nonEmptyText(card.id, "card.id");
  const commitmentId = nonEmptyText(card.commitmentId, "card.commitmentId");
  const decision = normalizeDecisionForm(input.decision ?? input.form ?? input.answer);
  const by = nonEmptyText(input.by ?? input.decidedBy ?? input.decided_by, "by");
  const note = optionalText(input.note ?? input.rationale ?? input.reason, "note");
  const decidedAt = isoTime(input.decidedAt ?? input.decided_at, "decidedAt", { fallback: nowIso(opts) });

  const staleCitations = Array.isArray(card.staleCitations) ? card.staleCitations.map((s) => ({ ...s })) : [];
  const blockers = Array.isArray(card.blockers) ? card.blockers.map((b) => ({ ...b })) : [];
  if (decision === "accept") {
    const staleBlocked = staleCitations.length > 0;
    if (staleBlocked || card.canAccept !== true || blockers.length > 0) {
      const detail = staleBlocked
        ? `存在陈旧引用（${staleCitations.map((s) => `${String(s.kind)}:${String(s.id)}`).join("、")}），过期裁决不可作为接受依据；请改以 need_more_info（需补充）或 reject（拒绝）作答`
        : `审阅卡存在阻断项（${blockers.map((b) => String(b.code)).join("、")}），不能接受；请改以 need_more_info（需补充）或 reject（拒绝）作答`;
      fail(staleBlocked ? "STALE_ACCEPTANCE_BLOCKED" : "ACCEPT_BLOCKED", detail, {
        blockers,
        staleCitations,
      });
    }
  }

  const content = {
    cardId,
    commitmentId,
    decision,
    by,
    criteriaVersion: card.criteriaVersion ?? {},
    atRisk: card.atRisk ?? null,
    deadline: card.deadline ?? null,
    evidence: Array.isArray(card.evidence) ? card.evidence.map((e) => ({ ...e })) : [],
    staleCitations,
  };
  if (note !== undefined) content.note = note;

  let explicitId = null;
  if (input.id !== undefined && input.id !== null) {
    explicitId = nonEmptyText(input.id, "id");
    if (!/^bd-[A-Za-z0-9][A-Za-z0-9._-]*$/.test(explicitId)) {
      fail("INVALID_ID", `拍板记录 id 非法：${explicitId}（形态 bd-...）`);
    }
  }
  const id = explicitId ?? contentId("bd", content);
  const existing = store.decisions.find((d) => d && d.id === id);
  if (existing) {
    if (canonicalValue(decisionContentOf(existing)) !== canonicalValue(content)) {
      fail("DECISION_ID_CONFLICT", `同 id 不同内容，拒绝改写既有拍板记录：${id}`);
    }
    return { store, record: existing, added: false };
  }

  const record = {
    id,
    ...content,
    decidedAt,
    answerLabel: DECISION_LABELS[decision],
  };
  return {
    store: { ...store, decisions: [...store.decisions, record] },
    record,
    added: true,
  };
}

/** 留痕读面：拍板记录 + 三形计数，可按承诺/卡片过滤。 */
export function readDecisionView(storeInput, opts = {}) {
  const store = normalizeDecisionStore(storeInput);
  const filterCommitment = optionalText(opts.commitmentId ?? opts.commitment, "commitmentId");
  const filterCard = optionalText(opts.cardId ?? opts.card, "cardId");
  const decisions = store.decisions
    .filter((d) => !filterCommitment || d.commitmentId === filterCommitment)
    .filter((d) => !filterCard || d.cardId === filterCard)
    .map((d) => ({ ...d }));
  const counts = {
    decisions: decisions.length,
    accept: decisions.filter((d) => d.decision === "accept").length,
    reject: decisions.filter((d) => d.decision === "reject").length,
    need_more_info: decisions.filter((d) => d.decision === "need_more_info").length,
  };
  return { schema: STORE_SCHEMA, counts, decisions };
}