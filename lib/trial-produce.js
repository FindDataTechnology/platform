// lib/trial-produce.js —— career us-a-trial-produce：agent 代候选方完成试作交付并留证内核
// （纯函数，零 IO；文件读写与命令执行由 scripts/trial-produce.mjs 负责）
//
// 故事：agent 代候选方完成试作交付并留证（副驾执行 · 代可竞承诺求职者）
//   - acc-a-trial-1：三件套已确认 → 执行试作 → 交付物与停止点严格按确认边界；
//     产出带可复跑证据（命令/路径）；越界请求拒绝并回报
//   - acc-a-trial-2：试作结果产出 → 提交对方 → 结果同时进本地履约记录
//     （承诺 id+判据版本+证据+日期），陈旧可追溯
//
// 三件套口径沿用 career us-h-seeker-approve-trial（acc-h-trial-1/2）：
//   ① 范围限定：交付物（deliverables）+ 停止点（stopPoint）写明
//   ② 付费与否：paid 显式写出（布尔或 { paid, amount?, currency?, note? }）
//   ③ 知情同意：consent { ownership, usage, confirmedBy[双方], confirmedAt }
// 缺任一不开工并回报缺项（status=refused / code=BOUNDARY_INCOMPLETE / missing[]）；
// 边界外的追加一律拒绝（status=rejected / code=OUT_OF_BOUNDARY / outOfBoundary[]），
// 未经重新确认三件套不自动开工（执行 0 项、不产出任何交付物）。
//
// 本地履约记录 schema `trial-produce/v1`：
//   { schema, records: [FulfillmentRecord] }
// 每条记录带 commitmentId + criteriaVersion + evidence + date + submittedTo，
// 内容寻址 id（fr-<sha12>，同内容重复提交 added:false 返回原记录、不改写既有结论）。
// 陈旧判定与 commitment-ledger 同口径：判据升版（criteriaVersion 变化）或记录到期
// （now > expiresAt）→ 标 stale 并追加 staleReasons；重复扫描幂等（只追加不清除）。
import { createHash } from "node:crypto";

export const SCHEMA = "trial-produce/v1";
export const RECORD_ID_PREFIX = "fr";
export const BOUNDARY_ID_PREFIX = "tb";
export const OUT_OF_BOUNDARY_REASONS = Object.freeze([
  "not_in_confirmed_deliverables",
  "addition_requires_new_boundary",
  "beyond_confirmed_stop_point",
  "stop_point_mismatch",
  "extra_output",
]);

export class TrialProduceError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "TrialProduceError";
    this.code = code;
    Object.assign(this, details);
  }
}

function fail(code, message, details = {}) {
  throw new TrialProduceError(code, message, details);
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
  return nonEmptyText(value, field);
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

function normalizeDate(value, field = "date") {
  if (typeof value !== "string" || value.trim() === "") fail("INVALID_FIELD", `${field} 不能为空`);
  const text = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    if (!Number.isFinite(Date.parse(`${text}T00:00:00Z`))) fail("INVALID_FIELD", `${field} 不是合法日期：${value}`);
    return text;
  }
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) fail("INVALID_FIELD", `${field} 不是合法日期：${value}`);
  return new Date(ms).toISOString().slice(0, 10);
}

// ── 三件套边界确认 ───────────────────────────────────────────────────────

/**
 * 校验并归一「确认过的试作三件套边界」。
 * 返回 `{ ok, confirmed, boundary, missing, message? }`：三件套齐备且双方确认 → confirmed=true；
 * 缺任一项 → confirmed=false 且 missing 点名缺项（不开工）。
 */
export function confirmTrialBoundary(input) {
  if (!isPlainObject(input)) fail("INVALID_FIELD", "试作边界确认输入必须是对象");
  const missing = [];

  const commitmentId = typeof input.commitmentId === "string" ? input.commitmentId.trim() : "";
  if (!commitmentId) missing.push("commitmentId");

  let criteriaVersion = "";
  if (typeof input.criteriaVersion === "string" || typeof input.criteriaVersion === "number") {
    criteriaVersion = String(input.criteriaVersion).trim();
  }
  if (!criteriaVersion) missing.push("criteriaVersion");

  // ① 范围限定：交付物 + 停止点
  let deliverables = [];
  if (Array.isArray(input.deliverables) && input.deliverables.length > 0) {
    const seen = new Set();
    input.deliverables.forEach((raw, i) => {
      let id = "";
      let title = "";
      if (typeof raw === "string") {
        id = raw.trim();
        title = id;
      } else if (isPlainObject(raw)) {
        id = typeof raw.id === "string" ? raw.id.trim() : "";
        title = typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : id;
      }
      if (!id) fail("INVALID_FIELD", `deliverables[${i}] 缺少非空 id`);
      if (seen.has(id)) fail("INVALID_FIELD", `deliverables 重复 id：${id}`);
      seen.add(id);
      deliverables.push({ id, title });
    });
  } else {
    missing.push("deliverables");
  }

  const stopPoint = typeof input.stopPoint === "string" ? input.stopPoint.trim() : "";
  if (!stopPoint) missing.push("stopPoint");

  // ② 付费与否：必须显式写出（false 也算显式）
  let paid = null;
  if (input.paid === undefined || input.paid === null) {
    missing.push("paid");
  } else if (typeof input.paid === "boolean") {
    paid = { paid: input.paid };
  } else if (isPlainObject(input.paid) && typeof input.paid.paid === "boolean") {
    paid = { paid: input.paid.paid };
    if (input.paid.amount !== undefined && input.paid.amount !== null) {
      if (typeof input.paid.amount !== "number" || !Number.isFinite(input.paid.amount) || input.paid.amount < 0) {
        fail("INVALID_FIELD", `paid.amount 必须是非负数字：${String(input.paid.amount)}`);
      }
      paid.amount = input.paid.amount;
    }
    const currency = optionalText(input.paid.currency, "paid.currency");
    if (currency !== undefined) paid.currency = currency;
    const note = optionalText(input.paid.note, "paid.note");
    if (note !== undefined) paid.note = note;
  } else {
    fail("INVALID_FIELD", "paid 必须显式给出布尔或带布尔 paid 字段的对象（付费与否必须写明）");
  }

  // ③ 知情同意：产物归属 + 用途 + 双方确认 + 确认时间
  let consent = null;
  const rawConsent = input.consent;
  if (!isPlainObject(rawConsent)) {
    missing.push("consent.ownership", "consent.usage", "consent.confirmedBy", "consent.confirmedAt");
  } else {
    const ownership = typeof rawConsent.ownership === "string" ? rawConsent.ownership.trim() : "";
    if (!ownership) missing.push("consent.ownership");

    let usage = null;
    if (typeof rawConsent.usage === "string" && rawConsent.usage.trim()) {
      usage = rawConsent.usage.trim();
    } else if (
      Array.isArray(rawConsent.usage) &&
      rawConsent.usage.length > 0 &&
      rawConsent.usage.every((x) => typeof x === "string" && x.trim())
    ) {
      usage = rawConsent.usage.map((x) => x.trim());
    }
    if (!usage) missing.push("consent.usage");

    let confirmedBy = [];
    if (Array.isArray(rawConsent.confirmedBy)) {
      confirmedBy = rawConsent.confirmedBy
        .map((x) => (typeof x === "string" ? x.trim() : ""))
        .filter((x) => x.length > 0);
      if (new Set(confirmedBy).size < 2) missing.push("consent.confirmedBy");
    } else {
      missing.push("consent.confirmedBy");
    }

    let confirmedAt = null;
    if (rawConsent.confirmedAt !== undefined && rawConsent.confirmedAt !== null) {
      confirmedAt = isoTime(rawConsent.confirmedAt, "consent.confirmedAt");
    }
    if (!confirmedAt) missing.push("consent.confirmedAt");

    if (ownership && usage && confirmedBy.length >= 2 && new Set(confirmedBy).size >= 2 && confirmedAt) {
      consent = { ownership, usage, confirmedBy, confirmedAt };
    }
  }

  if (missing.length > 0) {
    return {
      ok: false,
      confirmed: false,
      boundary: null,
      missing,
      message: `试作三件套不齐，不开工；缺项：${missing.join("、")}`,
    };
  }

  const core = { commitmentId, criteriaVersion, deliverables, stopPoint, paid, consent };
  const boundary = {
    schema: SCHEMA,
    id: contentId(BOUNDARY_ID_PREFIX, core),
    ...core,
    confirmed: true,
    confirmedAt: consent.confirmedAt,
  };
  return { ok: true, confirmed: true, boundary, missing: [] };
}

// ── 越界检查 ─────────────────────────────────────────────────────────────

/**
 * 检查一次试作请求是否在已确认边界内。
 * 越界项一律给出原因；调用方必须拒绝（不自动开工）。
 */
export function checkTrialRequest(boundary, request = {}) {
  if (!isPlainObject(boundary)) fail("INVALID_FIELD", "boundary 必须是对象");
  const req = request === undefined || request === null ? {} : request;
  if (!isPlainObject(req)) fail("INVALID_FIELD", "request 必须是对象");

  const allowed = new Set((boundary.deliverables ?? []).map((d) => d.id));
  const outOfBoundary = [];
  let inScope = [...allowed];

  if (req.deliverables !== undefined && req.deliverables !== null) {
    if (!Array.isArray(req.deliverables)) fail("INVALID_FIELD", "request.deliverables 必须是交付物 id 数组");
    inScope = [];
    for (const raw of req.deliverables) {
      const id = typeof raw === "string" ? raw.trim() : "";
      if (!id || !allowed.has(id)) {
        outOfBoundary.push({ item: typeof raw === "string" ? raw : String(raw), reason: "not_in_confirmed_deliverables" });
      } else if (!inScope.includes(id)) {
        inScope.push(id);
      }
    }
  }

  if (Array.isArray(req.additions)) {
    for (const add of req.additions) {
      const item = typeof add === "string" ? add.trim() : JSON.stringify(add);
      outOfBoundary.push({ item: item || "(空)", reason: "addition_requires_new_boundary" });
    }
  }

  if (req.continueBeyondStopPoint === true || req.beyondStopPoint === true) {
    outOfBoundary.push({ item: "stopPoint", reason: "beyond_confirmed_stop_point" });
  }

  if (req.stopPoint !== undefined && req.stopPoint !== null) {
    const wanted = typeof req.stopPoint === "string" ? req.stopPoint.trim() : String(req.stopPoint);
    if (wanted !== boundary.stopPoint) {
      outOfBoundary.push({ item: "stopPoint", reason: "stop_point_mismatch" });
    }
  }

  return { ok: outOfBoundary.length === 0, inScope, outOfBoundary };
}

function normalizeEvidenceEntry(raw, where) {
  if (!isPlainObject(raw)) {
    fail("INVALID_FIELD", `${where} 必须是带 command 或 path 的对象`);
  }
  const command = typeof raw.command === "string" ? raw.command.trim() : "";
  const pathText = typeof raw.path === "string" ? raw.path.trim() : "";
  if (!command && !pathText) {
    fail("INVALID_FIELD", `${where} 必须带非空 command 或 path（可复跑证据）`);
  }
  const entry = {};
  if (command) entry.command = command;
  if (pathText) entry.path = pathText;
  if (raw.exitCode !== undefined && raw.exitCode !== null) {
    if (!Number.isInteger(raw.exitCode)) fail("INVALID_FIELD", `${where}.exitCode 必须是整数`);
    entry.exitCode = raw.exitCode;
  }
  const sha = optionalText(raw.sha256, `${where}.sha256`);
  if (sha !== undefined) entry.sha256 = sha;
  const note = optionalText(raw.note, `${where}.note`);
  if (note !== undefined) entry.note = note;
  return entry;
}

function evidenceOfOutput(out, deliverableId) {
  const evidence = [];
  if (out.evidence !== undefined && out.evidence !== null) {
    if (!Array.isArray(out.evidence)) fail("INVALID_FIELD", `outputs.${deliverableId}.evidence 必须是数组`);
    out.evidence.forEach((raw, i) => {
      evidence.push(normalizeEvidenceEntry(raw, `outputs.${deliverableId}.evidence[${i}]`));
    });
  }
  // 简写：直接在输出对象上写 path / command / exitCode 也计一条证据
  const shorthand = {};
  if (typeof out.path === "string" && out.path.trim()) shorthand.path = out.path.trim();
  if (typeof out.command === "string" && out.command.trim()) shorthand.command = out.command.trim();
  if (out.exitCode !== undefined && out.exitCode !== null) {
    if (!Number.isInteger(out.exitCode)) fail("INVALID_FIELD", `outputs.${deliverableId}.exitCode 必须是整数`);
    shorthand.exitCode = out.exitCode;
  }
  if (Object.keys(shorthand).length > 0) {
    evidence.push(shorthand);
  }
  return evidence;
}

// ── 执行试作 ─────────────────────────────────────────────────────────────

/**
 * 在确认过的三件套边界内执行试作并产出带证据的结果。
 *
 * 输入 `{ boundary, request?, outputs? }`：
 *   - outputs 按确认交付物 id 索引：{ content?, path?, command?, exitCode?, evidence?[], sha256? }
 *     （content 由 CLI 写盘后传入；path/command 至少一项 → 可复跑证据）
 * 输出状态：
 *   - refused   （BOUNDARY_INCOMPLETE：三件套不齐 → 不开工并回报缺项）
 *   - rejected  （OUT_OF_BOUNDARY：越界请求/越界产出 → 拒绝并回报，执行 0 项）
 *   - incomplete（DELIVERABLE_MISSING：确认边界内的交付物未覆盖 → 不交付）
 *   - evidence_missing（EVIDENCE_MISSING：交付物缺可复跑证据 → 不交付）
 *   - delivered （ok=true：交付物与停止点严格按确认边界）
 */
export function executeTrial(input = {}, opts = {}) {
  if (!isPlainObject(input)) fail("INVALID_FIELD", "executeTrial 输入必须是对象");
  const at = nowIso(opts);
  const request = input.request === undefined || input.request === null ? {} : input.request;
  const outputs = input.outputs === undefined || input.outputs === null ? {} : input.outputs;

  const conf = confirmTrialBoundary(input.boundary);
  if (!conf.confirmed) {
    return {
      ok: false,
      status: "refused",
      code: "BOUNDARY_INCOMPLETE",
      missing: conf.missing,
      report: `试作三件套不齐（缺 ${conf.missing.join("、")}），不开工。`,
      deliverables: [],
      executed: 0,
      at,
    };
  }
  const boundary = conf.boundary;

  const scope = checkTrialRequest(boundary, request);
  if (!scope.ok) {
    return {
      ok: false,
      status: "rejected",
      code: "OUT_OF_BOUNDARY",
      outOfBoundary: scope.outOfBoundary,
      report: `越界请求已拒绝：${scope.outOfBoundary
        .map((x) => `${x.item}（${x.reason}）`)
        .join("、")}；未经重新确认三件套，追加不自动开工。`,
      deliverables: [],
      executed: 0,
      at,
    };
  }

  if (!isPlainObject(outputs)) fail("INVALID_FIELD", "outputs 必须是按交付物 id 索引的对象");
  const boundaryIds = boundary.deliverables.map((d) => d.id);
  const allowed = new Set(boundaryIds);
  const extraOutputs = Object.keys(outputs).filter((k) => !allowed.has(k));
  if (extraOutputs.length > 0) {
    const outOfBoundary = extraOutputs.map((item) => ({ item, reason: "extra_output" }));
    return {
      ok: false,
      status: "rejected",
      code: "OUT_OF_BOUNDARY",
      outOfBoundary,
      report: `越界产出已拒绝：${extraOutputs.join("、")} 不在确认边界内；未经重新确认三件套，追加不自动开工。`,
      deliverables: [],
      executed: 0,
      at,
    };
  }

  const missingDeliverables = boundaryIds.filter((id) => outputs[id] === undefined || outputs[id] === null);
  if (missingDeliverables.length > 0) {
    return {
      ok: false,
      status: "incomplete",
      code: "DELIVERABLE_MISSING",
      missingDeliverables,
      report: `交付物未覆盖确认边界：缺 ${missingDeliverables.join("、")}，不交付。`,
      deliverables: [],
      executed: 0,
      at,
    };
  }

  const deliverables = [];
  const missingEvidence = [];
  for (const d of boundary.deliverables) {
    const out = outputs[d.id];
    if (!isPlainObject(out)) fail("INVALID_FIELD", `outputs.${d.id} 必须是对象`);
    const evidence = evidenceOfOutput(out, d.id);
    if (evidence.length === 0) {
      missingEvidence.push(d.id);
      continue;
    }
    const rec = {
      id: d.id,
      title: d.title,
      evidence,
      stoppedAt: boundary.stopPoint,
    };
    if (typeof out.content === "string") {
      rec.sha256 = sha256Hex(out.content);
      rec.bytes = Buffer.byteLength(out.content, "utf8");
    } else if (typeof out.sha256 === "string" && out.sha256.trim()) {
      rec.sha256 = out.sha256.trim();
    }
    if (typeof out.path === "string" && out.path.trim()) rec.path = out.path.trim();
    deliverables.push(rec);
  }
  if (missingEvidence.length > 0) {
    return {
      ok: false,
      status: "evidence_missing",
      code: "EVIDENCE_MISSING",
      missingEvidence,
      report: `交付物缺可复跑证据（命令/路径）：${missingEvidence.join("、")}，不交付。`,
      deliverables: [],
      executed: 0,
      at,
    };
  }

  return {
    ok: true,
    status: "delivered",
    schema: SCHEMA,
    boundaryId: boundary.id,
    commitmentId: boundary.commitmentId,
    criteriaVersion: boundary.criteriaVersion,
    stopPoint: boundary.stopPoint,
    stoppedAt: boundary.stopPoint,
    deliverables,
    executed: deliverables.length,
    producedAt: at,
  };
}

// ── 本地履约记录（提交对方 + 入账） ──────────────────────────────────────

export function emptyFulfillmentStore() {
  return { schema: SCHEMA, records: [] };
}

export function normalizeStore(doc) {
  if (doc === undefined || doc === null) return emptyFulfillmentStore();
  if (!isPlainObject(doc)) fail("STORE_INVALID", "本地履约记录必须是 JSON 对象");
  if (doc.schema !== SCHEMA) {
    fail("STORE_INVALID", `本地履约记录 schema 必须是 ${SCHEMA}：${String(doc.schema)}`);
  }
  if (!Array.isArray(doc.records)) fail("STORE_INVALID", "本地履约记录 records 必须是数组");
  return {
    schema: SCHEMA,
    records: doc.records.map((r, i) => {
      if (!isPlainObject(r)) fail("STORE_INVALID", `records[${i}] 必须是对象`);
      return {
        ...r,
        evidence: Array.isArray(r.evidence) ? r.evidence.map((e) => ({ ...e })) : [],
        staleReasons: Array.isArray(r.staleReasons) ? [...r.staleReasons] : [],
      };
    }),
  };
}

export function countsOf(storeInput) {
  const store = normalizeStore(storeInput);
  const stale = store.records.filter((r) => r.stale === true).length;
  return { records: store.records.length, stale, current: store.records.length - stale };
}

function recordContentOf(rec) {
  const core = {
    commitmentId: rec.commitmentId,
    criteriaVersion: rec.criteriaVersion,
    evidence: rec.evidence,
    date: rec.date,
    submittedTo: rec.submittedTo,
    boundaryId: rec.boundaryId,
    stopPoint: rec.stopPoint,
  };
  if (rec.expiresAt !== undefined) core.expiresAt = rec.expiresAt;
  return core;
}

/**
 * 试作结果提交对方：同一结果同时写入本地履约记录。
 * 记录必带：承诺 id（commitmentId）+ 判据版本（criteriaVersion）+ 证据（evidence）+ 日期（date）。
 * 同内容重复提交返回原记录（added:false），不改写既有结论；同 id 不同内容拒绝覆盖。
 */
export function recordTrialSubmission(storeInput, input = {}, opts = {}) {
  const store = normalizeStore(storeInput);
  if (!isPlainObject(input)) fail("INVALID_FIELD", "提交输入必须是对象");
  const outcome = input.outcome;
  if (!isPlainObject(outcome) || outcome.ok !== true || outcome.status !== "delivered") {
    fail("NOT_DELIVERED", "只有已交付（status=delivered）的试作结果才能提交入账");
  }
  const commitmentId = nonEmptyText(outcome.commitmentId, "outcome.commitmentId");
  const criteriaVersion = nonEmptyText(String(outcome.criteriaVersion ?? ""), "outcome.criteriaVersion");
  const boundaryId = nonEmptyText(outcome.boundaryId, "outcome.boundaryId");
  const stopPoint = nonEmptyText(outcome.stopPoint, "outcome.stopPoint");
  if (!Array.isArray(outcome.deliverables) || outcome.deliverables.length === 0) {
    fail("INVALID_FIELD", "outcome.deliverables 不能为空");
  }

  const submittedTo = nonEmptyText(input.submittedTo ?? input.submitted_to ?? input.to, "submittedTo");
  const now = nowIso(opts);
  const date = normalizeDate(input.date ?? opts.date ?? now, "date");
  const submittedAt = isoTime(input.submittedAt, "submittedAt", { fallback: now });

  const evidence = [];
  for (const d of outcome.deliverables) {
    if (!isPlainObject(d) || !Array.isArray(d.evidence) || d.evidence.length === 0) {
      fail("EVIDENCE_MISSING", `交付物 ${String(d?.id ?? "?")} 缺可复跑证据（命令/路径）`);
    }
    for (const raw of d.evidence) {
      if (!isPlainObject(raw)) fail("INVALID_FIELD", `交付物 ${String(d.id)} 的 evidence 必须是对象`);
      const command = typeof raw.command === "string" ? raw.command.trim() : "";
      const pathText = typeof raw.path === "string" ? raw.path.trim() : "";
      if (!command && !pathText) {
        fail("EVIDENCE_MISSING", `交付物 ${String(d.id)} 的证据必须带 command 或 path`);
      }
      const entry = { deliverable: String(d.id) };
      if (command) entry.command = command;
      if (pathText) entry.path = pathText;
      if (raw.exitCode !== undefined && raw.exitCode !== null) entry.exitCode = raw.exitCode;
      if (typeof raw.sha256 === "string" && raw.sha256.trim()) entry.sha256 = raw.sha256.trim();
      evidence.push(entry);
    }
  }
  if (evidence.length === 0) fail("EVIDENCE_MISSING", "试作结果没有任何可复跑证据（命令/路径）");

  const core = { commitmentId, criteriaVersion, evidence, date, submittedTo, boundaryId, stopPoint };
  if (input.expiresAt !== undefined && input.expiresAt !== null) {
    core.expiresAt = isoTime(input.expiresAt, "expiresAt");
  }

  let explicitId = null;
  if (input.id !== undefined && input.id !== null) {
    explicitId = nonEmptyText(input.id, "id");
    if (!/^fr-[A-Za-z0-9][A-Za-z0-9._-]*$/.test(explicitId)) {
      fail("INVALID_ID", `履约记录 id 非法：${explicitId}（形态 fr-...）`);
    }
  }
  const id = explicitId ?? contentId(RECORD_ID_PREFIX, core);
  const existing = store.records.find((r) => r && r.id === id);
  if (existing) {
    if (canonicalValue(recordContentOf(existing)) !== canonicalValue(core)) {
      fail("RECORD_ID_CONFLICT", `同 id 不同内容，拒绝改写既有履约记录：${id}`);
    }
    return { store, record: existing, added: false };
  }

  const record = {
    id,
    ...core,
    submittedAt,
    stale: false,
    staleReasons: [],
  };
  return {
    store: { ...store, records: [...store.records, record] },
    record,
    added: true,
  };
}

/**
 * 陈旧扫描：判据升版（criteriaVersions[commitmentId] 与记录 criteriaVersion 不同）或
 * 记录到期（now > expiresAt）→ 追加 staleReasons 并置 stale:true。
 * 只追加原因、不清除既有 stale（单调）；重复扫描幂等。
 */
export function scanStaleFulfillments(storeInput, opts = {}) {
  const store = normalizeStore(storeInput);
  const now = nowIso(opts);
  const nowMs = Date.parse(now);
  const crit = opts.criteriaVersions ?? opts.currentCriteriaVersions ?? null;
  if (crit !== null && !isPlainObject(crit)) {
    fail("INVALID_FIELD", "criteriaVersions 必须是 { commitmentId: version } 对象");
  }
  const criteriaVersions = {};
  for (const [k, v] of Object.entries(crit ?? {})) {
    if (typeof v !== "string" && typeof v !== "number") {
      fail("INVALID_FIELD", `criteriaVersions.${k} 必须是字符串或数字`);
    }
    criteriaVersions[k] = String(v).trim();
  }

  const records = [];
  const newlyStale = [];
  let changed = 0;
  for (const rec of store.records) {
    const existing = Array.isArray(rec.staleReasons) ? rec.staleReasons : [];
    const reasons = [...existing];
    const add = (reason) => {
      if (!reasons.includes(reason)) reasons.push(reason);
    };

    const cur = criteriaVersions[rec.commitmentId];
    if (cur !== undefined && cur !== String(rec.criteriaVersion)) {
      add(`criterion_bumped(${String(rec.criteriaVersion)}->${cur})`);
    }
    if (rec.expiresAt !== undefined && rec.expiresAt !== null) {
      const expMs = Date.parse(String(rec.expiresAt));
      if (Number.isFinite(expMs) && nowMs > expMs) add(`expired(${new Date(expMs).toISOString()})`);
    }

    const addedReasons = reasons.filter((r) => !existing.includes(r));
    const stale = reasons.length > 0;
    const next = { ...rec, stale, staleReasons: reasons };
    if (addedReasons.length > 0) {
      changed += 1;
      newlyStale.push({ id: rec.id, reasons: addedReasons });
    }
    records.push(next);
  }

  const nextStore = { ...store, records };
  const report = {
    now,
    scanned: records.length,
    changed,
    newlyStale,
    stale: records.filter((r) => r.stale).map((r) => r.id),
    current: records.filter((r) => !r.stale).map((r) => r.id),
  };
  return { store: nextStore, report };
}

/** 读面：记录附带 standing（current | stale），计数区分 stale/current。 */
export function readFulfillmentView(storeInput, opts = {}) {
  const store = normalizeStore(storeInput);
  const filterCommitment = opts.commitmentId ?? null;
  const records = store.records
    .filter((r) => !filterCommitment || r.commitmentId === filterCommitment)
    .map((r) => ({
      ...r,
      stale: r.stale === true,
      staleReasons: Array.isArray(r.staleReasons) ? [...r.staleReasons] : [],
      standing: r.stale === true ? "stale" : "current",
    }));
  const staleCount = records.filter((r) => r.stale).length;
  return {
    schema: SCHEMA,
    counts: { records: records.length, stale: staleCount, current: records.length - staleCount },
    records,
  };
}
