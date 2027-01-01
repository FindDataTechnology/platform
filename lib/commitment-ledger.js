// lib/commitment-ledger.js —— career us-a-commitment-ledger：承诺/判据/裁决登记账内核（纯函数，零 IO）
//
// 故事：agent 登记承诺/判据/裁决（幂等+陈旧扫描）
//   - acc-a-ledger-1：新承诺或新裁决经登记工具登记，返回记录 id；同内容重复登记返回
//     原记录（added:false），不改写既有结论（含已被标 stale 的裁决）。
//   - acc-a-ledger-2：判据升版或裁决到期后执行陈旧扫描，受影响裁决标 stale 并记
//     staleReasons，读面用 stale / staleReasons / standing 区分；扫描幂等（重复扫描
//     不再改账本、不重复追加原因）。
//
// 账本 schema `commitment-ledger/v1`：
//   { schema, commitments: [Commitment], criteria: [Criterion], verdicts: [Verdict] }
// 字段与 fd-commitment-registry 语义对齐：承诺带 deliver / refuse / criteria（钉版本）/
// deadline / atRisk；判据版本只追加不覆盖（升版 = 新版本记录）；裁决带三态 state、
// criterionVersions 快照、stale / staleReasons（如 criterion_bumped(name:1->2)、expired(...)）。
//
// 幂等做法：记录 id 内容寻址（同内容同 id，忽略 id/落账时间/stale 等元数据），
// 重复登记命中既有 id 且内容一致时原样返回；同 id 不同内容一律 fail-closed 拒绝覆盖。
// 本模块不读不写文件；落盘由 scripts/commitment-ledger.mjs 负责。
import { createHash } from "node:crypto";

export const SCHEMA = "commitment-ledger/v1";
export const VERDICT_STATES = Object.freeze(["pass", "fail", "undecidable"]);

export const ID_PATTERNS = Object.freeze({
  commitment: /^cm-[A-Za-z0-9][A-Za-z0-9._-]*$/,
  verdict: /^v-[A-Za-z0-9][A-Za-z0-9._-]*$/,
});

export class CommitmentLedgerError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "CommitmentLedgerError";
    this.code = code;
    Object.assign(this, details);
  }
}

function fail(code, message, details = {}) {
  throw new CommitmentLedgerError(code, message, details);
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

function contentId(prefix, content) {
  const hex = createHash("sha256").update(canonicalValue(content), "utf8").digest("hex").slice(0, 12);
  return `${prefix}-${hex}`;
}

function nonEmptyText(value, field) {
  if (typeof value !== "string" || value.trim() === "") fail("INVALID_FIELD", `${field} 不能为空`);
  return value.trim();
}

function optionalText(value, field) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.trim() === "") fail("INVALID_FIELD", `${field} 必须是非空字符串`);
  return value.trim();
}

function stringList(value, field, { required = false } = {}) {
  let items;
  if (value === undefined || value === null) items = [];
  else if (typeof value === "string") items = [value];
  else if (Array.isArray(value)) items = value;
  else fail("INVALID_FIELD", `${field} 必须是字符串或字符串数组`);
  const out = items.map((item, i) => {
    if (typeof item !== "string" || item.trim() === "") {
      fail("INVALID_FIELD", `${field}[${i}] 必须是非空字符串`);
    }
    return item.trim();
  });
  if (required && out.length === 0) fail("INVALID_FIELD", `${field} 不能为空`);
  return out;
}

function isoTime(value, field, { fallback } = {}) {
  const raw = value === undefined || value === null ? fallback : value;
  if (raw === undefined || raw === null) fail("INVALID_FIELD", `${field} 不能为空`);
  const ms = typeof raw === "number" ? raw : Date.parse(String(raw));
  if (!Number.isFinite(ms)) fail("INVALID_FIELD", `${field} 不是合法时间：${String(raw)}`);
  return new Date(ms).toISOString();
}

function positiveInt(value, field) {
  if (!Number.isInteger(value) || value < 1) {
    fail("INVALID_FIELD", `${field} 必须是正整数：${String(value)}`);
  }
  return value;
}

function nowIso(opts = {}) {
  const raw = opts?.now;
  if (raw === undefined) return new Date().toISOString();
  const ms = typeof raw === "number" ? raw : Date.parse(String(raw));
  if (!Number.isFinite(ms)) fail("INVALID_NOW", `now 不是合法时间：${String(raw)}`);
  return new Date(ms).toISOString();
}

export function emptyLedger() {
  return { schema: SCHEMA, commitments: [], criteria: [], verdicts: [] };
}

/** 校验并归一账本外壳（数组浅拷贝，不改入参）。 */
export function normalizeLedger(doc) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    fail("LEDGER_INVALID", "登记账必须是 JSON 对象");
  }
  if (doc.schema !== SCHEMA) {
    fail("LEDGER_INVALID", `登记账 schema 必须是 ${SCHEMA}：${String(doc.schema)}`);
  }
  for (const key of ["commitments", "criteria", "verdicts"]) {
    if (!Array.isArray(doc[key])) fail("LEDGER_INVALID", `登记账缺少数组 ${key}`);
  }
  return {
    schema: SCHEMA,
    commitments: [...doc.commitments],
    criteria: [...doc.criteria],
    verdicts: [...doc.verdicts],
  };
}

function ledgerCounts(ledger) {
  return {
    commitments: ledger.commitments.length,
    criteria: ledger.criteria.length,
    verdicts: ledger.verdicts.length,
  };
}

/** 账本计数（CLI 回报用）。 */
export function countsOf(ledgerInput) {
  return ledgerCounts(normalizeLedger(ledgerInput));
}

// ── 判据定义归一 ──────────────────────────────────────────────────────────

function normalizeCriterionDef(raw, index, prefix = "criteria") {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    fail("INVALID_FIELD", `${prefix}[${index}] 必须是对象`);
  }
  const criterion = nonEmptyText(raw.criterion ?? raw.name, `${prefix}[${index}].criterion`);
  const version = raw.version === undefined ? 1 : positiveInt(raw.version, `${prefix}[${index}].version`);
  const kind = nonEmptyText(raw.kind, `${prefix}[${index}].kind`);
  const def = { criterion, version, kind };
  const statement = optionalText(raw.statement, `${prefix}[${index}].statement`);
  if (statement !== undefined) def.statement = statement;
  const counterCase = optionalText(raw.counterCase ?? raw.counter_case, `${prefix}[${index}].counterCase`);
  if (counterCase !== undefined) def.counterCase = counterCase;
  return def;
}

function pickCriterionDef(def) {
  const out = { criterion: def.criterion, version: def.version, kind: def.kind };
  if (def.statement !== undefined) out.statement = def.statement;
  if (def.counterCase !== undefined) out.counterCase = def.counterCase;
  return out;
}

// ── 承诺 ─────────────────────────────────────────────────────────────────

function commitmentContentOf(rec) {
  const core = {
    deliver: rec.deliver,
    refuse: rec.refuse,
    criteria: Array.isArray(rec.criteria) ? rec.criteria.map(pickCriterionDef) : [],
    deadline: rec.deadline,
    atRisk: rec.atRisk,
  };
  if (rec.executorKind !== undefined) core.executorKind = rec.executorKind;
  if (rec.sourceId !== undefined) core.sourceId = rec.sourceId;
  return core;
}

function criterionsInitial(input) {
  const raw = Array.isArray(input.criteria) ? input.criteria : [];
  if (raw.length === 0) {
    fail("INVALID_FIELD", "criteria 不能为空（承诺四件齐备：判据及版本）");
  }
  return raw.map((c, i) => normalizeCriterionDef(c, i));
}

/**
 * 登记承诺（含初始判据）。返回 `{ ledger, record, added, criteria }`。
 * 同内容重复登记 → 返回原记录、added:false、ledger 不变；同 id 不同内容 → 拒绝覆盖。
 */
export function registerCommitment(ledgerInput, input = {}, opts = {}) {
  const ledger = normalizeLedger(ledgerInput);
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    fail("INVALID_FIELD", "承诺登记输入必须是对象");
  }
  const deliver = stringList(input.deliver, "deliver", { required: true });
  const refuse = stringList(input.refuse, "refuse", { required: true });
  const criteria = criterionsInitial(input);
  const deadline = isoTime(input.deadline, "deadline");
  const atRiskRaw = input.atRisk ?? input.at_risk;
  const atRisk = Number(atRiskRaw);
  if (
    atRiskRaw === undefined ||
    atRiskRaw === null ||
    atRiskRaw === "" ||
    !Number.isFinite(atRisk) ||
    atRisk < 0
  ) {
    fail("INVALID_FIELD", `atRisk 必须是 >= 0 的数字：${String(atRiskRaw)}`);
  }
  const core = { deliver, refuse, criteria, deadline, atRisk };
  const executorKind = optionalText(input.executorKind ?? input.executor_kind, "executorKind");
  if (executorKind !== undefined) core.executorKind = executorKind;
  const sourceId = optionalText(input.sourceId ?? input.source_id, "sourceId");
  if (sourceId !== undefined) core.sourceId = sourceId;

  const explicitId = input.id === undefined ? null : nonEmptyText(input.id, "id");
  if (explicitId && !ID_PATTERNS.commitment.test(explicitId)) {
    fail("INVALID_ID", `commitment id 非法：${explicitId}（形态 cm-...）`);
  }
  const id = explicitId ?? contentId("cm", core);
  const existing = ledger.commitments.find((c) => c && c.id === id);
  if (existing) {
    if (canonicalValue(commitmentContentOf(existing)) !== canonicalValue(core)) {
      fail("COMMITMENT_ID_CONFLICT", `同 id 不同内容，拒绝覆盖既有承诺：${id}`);
    }
    return { ledger, record: existing, added: false, criteria: [] };
  }

  const createdAt = isoTime(input.createdAt ?? input.created_at, "createdAt", {
    fallback: nowIso(opts),
  });
  const criteriaVersion = {};
  for (const def of [...criteria].sort((a, b) => a.criterion.localeCompare(b.criterion))) {
    criteriaVersion[def.criterion] = def.version;
  }
  const record = { id, ...core, criteriaVersion, createdAt };
  let next = { ...ledger, commitments: [...ledger.commitments, record] };
  const criterionRecords = [];
  for (const def of criteria) {
    const res = upsertCriterion(next, { commitmentId: id, ...def }, { now: createdAt });
    next = res.ledger;
    criterionRecords.push(res.record);
  }
  return { ledger: next, record, added: true, criteria: criterionRecords };
}

// ── 判据（版本化，只追加不覆盖）──────────────────────────────────────────

function criterionContentOf(rec) {
  const core = {
    commitmentId: rec.commitmentId,
    criterion: rec.criterion,
    version: rec.version,
    kind: rec.kind,
  };
  if (rec.statement !== undefined) core.statement = rec.statement;
  if (rec.counterCase !== undefined) core.counterCase = rec.counterCase;
  return core;
}

function appendCriterion(ledger, content, opts = {}) {
  const id = contentId("cr", content);
  const existing = ledger.criteria.find((c) => c && c.id === id);
  if (existing) return { ledger, record: existing, added: false };
  const registeredAt = nowIso(opts);
  const record = { id, ...content, registeredAt };
  return {
    ledger: { ...ledger, criteria: [...ledger.criteria, record] },
    record,
    added: true,
  };
}

function upsertCriterion(ledger, input = {}, opts = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    fail("INVALID_FIELD", "判据登记输入必须是对象");
  }
  const commitmentId = nonEmptyText(input.commitmentId ?? input.commitment_id, "commitmentId");
  if (!ledger.commitments.some((c) => c && c.id === commitmentId)) {
    fail("COMMITMENT_NOT_FOUND", `承诺不存在：${commitmentId}（先登记承诺）`);
  }
  const criterion = nonEmptyText(input.criterion ?? input.name, "criterion");
  const kind = nonEmptyText(input.kind, "kind");
  const statement = optionalText(input.statement, "statement");
  const counterCase = optionalText(input.counterCase ?? input.counter_case, "counterCase");
  const base = { commitmentId, criterion, kind };
  if (statement !== undefined) base.statement = statement;
  if (counterCase !== undefined) base.counterCase = counterCase;

  const existingForName = ledger.criteria.filter(
    (c) => c && c.commitmentId === commitmentId && c.criterion === criterion,
  );
  const latest = existingForName.reduce(
    (max, c) => (!max || (Number.isInteger(c.version) && c.version > max.version) ? c : max),
    null,
  );

  if (input.version !== undefined && input.version !== null) {
    const version = positiveInt(input.version, "version");
    const content = { ...base, version };
    const existing = existingForName.find((c) => c.version === version);
    if (existing) {
      if (canonicalValue(criterionContentOf(existing)) !== canonicalValue(content)) {
        fail("CRITERION_VERSION_CONFLICT", `判据版本已存在且内容不同，拒绝覆盖：${criterion}@${version}`);
      }
      return { ledger, record: existing, added: false };
    }
    return appendCriterion(ledger, content, opts);
  }

  if (latest) {
    const sameContent =
      canonicalValue(criterionContentOf(latest)) === canonicalValue({ ...base, version: latest.version });
    if (sameContent) return { ledger, record: latest, added: false };
    const nextVersion = (Number.isInteger(latest.version) ? latest.version : 0) + 1;
    return appendCriterion(ledger, { ...base, version: nextVersion }, opts);
  }
  return appendCriterion(ledger, { ...base, version: 1 }, opts);
}

/**
 * 登记判据（初始版本或升版）。返回 `{ ledger, record, added }`。
 * - 指定 version：同版本同内容幂等返回原记录；同版本不同内容拒绝覆盖（判据钉版本）。
 * - 省略 version：无既有版本 → v1；与最新版本同内容 → 原样返回（幂等）；
 *   内容变化 → 自动升为 latest.version + 1。
 */
export function registerCriterion(ledgerInput, input = {}, opts = {}) {
  return upsertCriterion(normalizeLedger(ledgerInput), input, opts);
}

/** 某承诺当前各判据的最新版本映射（criterion → version，键排序）。 */
export function currentCriteriaVersionMap(ledgerInput, commitmentId) {
  const ledger = normalizeLedger(ledgerInput);
  const map = {};
  for (const c of ledger.criteria) {
    if (!c || c.commitmentId !== commitmentId || typeof c.criterion !== "string") continue;
    const version = Number(c.version);
    if (!Number.isInteger(version) || version < 1) continue;
    if (map[c.criterion] === undefined || version > map[c.criterion]) map[c.criterion] = version;
  }
  const sorted = {};
  for (const key of Object.keys(map).sort()) sorted[key] = map[key];
  return sorted;
}

function currentCriteriaRecords(ledger, commitmentId) {
  const latest = new Map();
  for (const c of ledger.criteria) {
    if (!c || c.commitmentId !== commitmentId || typeof c.criterion !== "string") continue;
    const cur = latest.get(c.criterion);
    if (!cur || Number(c.version) > Number(cur.version)) latest.set(c.criterion, c);
  }
  return [...latest.values()]
    .sort((a, b) => a.criterion.localeCompare(b.criterion))
    .map((c) => {
      const out = {
        id: c.id,
        criterion: c.criterion,
        version: c.version,
        kind: c.kind,
      };
      if (c.statement !== undefined) out.statement = c.statement;
      if (c.counterCase !== undefined) out.counterCase = c.counterCase;
      out.registeredAt = c.registeredAt;
      return out;
    });
}

// ── 裁决 ─────────────────────────────────────────────────────────────────

function normalizeEvidence(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail("INVALID_FIELD", "evidence 必须是数组");
  return value.map((item, i) => {
    if (typeof item === "string") {
      if (item.trim() === "") fail("INVALID_FIELD", `evidence[${i}] 不能为空`);
      return item.trim();
    }
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      fail("INVALID_FIELD", `evidence[${i}] 必须是字符串或对象`);
    }
    return item;
  });
}

function normalizeStringMap(raw, field, { numberValues = false } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    fail("INVALID_FIELD", `${field} 必须是对象`);
  }
  const out = {};
  for (const key of Object.keys(raw).sort()) {
    const k = nonEmptyText(key, `${field} 键`);
    if (numberValues) {
      out[k] = positiveInt(raw[key], `${field}.${k}`);
    } else {
      const v = typeof raw[key] === "number" ? String(raw[key]) : raw[key];
      out[k] = nonEmptyText(v, `${field}.${k}`);
    }
  }
  return out;
}

function verdictContentOf(rec) {
  const core = {
    commitmentId: rec.commitmentId,
    state: rec.state,
    criterionVersions: rec.criterionVersions,
    evidence: rec.evidence,
    missing: rec.missing,
    verdictBy: rec.verdictBy,
    expiresAt: rec.expiresAt,
  };
  if (rec.upstreamVersions !== undefined) core.upstreamVersions = rec.upstreamVersions;
  if (rec.rerunOf !== undefined) core.rerunOf = rec.rerunOf;
  return core;
}

/**
 * 登记裁决。返回 `{ ledger, record, added }`。
 * 同内容重复登记返回原记录（含原 decidedAt 与既有 stale 标记，不改写结论）；
 * 同 id 不同内容拒绝覆盖。
 */
export function registerVerdict(ledgerInput, input = {}, opts = {}) {
  const ledger = normalizeLedger(ledgerInput);
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    fail("INVALID_FIELD", "裁决登记输入必须是对象");
  }
  const commitmentId = nonEmptyText(input.commitmentId ?? input.commitment_id, "commitmentId");
  const commitment = ledger.commitments.find((c) => c && c.id === commitmentId);
  if (!commitment) fail("COMMITMENT_NOT_FOUND", `承诺不存在：${commitmentId}`);

  const stateRaw = typeof input.state === "string" ? input.state.trim() : input.state;
  if (!VERDICT_STATES.includes(stateRaw)) {
    fail("INVALID_STATE", `裁决 state 必须是 ${VERDICT_STATES.join("|")}：${String(input.state)}`);
  }
  const state = stateRaw;

  let criterionVersions;
  const rawVersions = input.criterionVersions ?? input.criterion_versions;
  if (rawVersions === undefined || rawVersions === null) {
    criterionVersions = currentCriteriaVersionMap(ledger, commitmentId);
  } else {
    const parsed = normalizeStringMap(rawVersions, "criterionVersions", { numberValues: true });
    if (Object.keys(parsed).length === 0) fail("INVALID_FIELD", "criterionVersions 不能为空");
    for (const [name, version] of Object.entries(parsed)) {
      const exists = ledger.criteria.some(
        (c) => c && c.commitmentId === commitmentId && c.criterion === name && c.version === version,
      );
      if (!exists) {
        fail("CRITERION_NOT_FOUND", `判据（承诺 ${commitmentId}）不存在该版本：${name}@${version}`);
      }
    }
    criterionVersions = parsed;
  }

  const evidence = normalizeEvidence(input.evidence);
  const missing = stringList(input.missing, "missing");
  if (state === "undecidable" && missing.length === 0) {
    fail("MISSING_REQUIRED", "无法判定（undecidable）必须带缺失清单 missing");
  }
  const verdictBy = nonEmptyText(input.verdictBy ?? input.verdict_by, "verdictBy");
  const expiresAt = isoTime(input.expiresAt ?? input.expires_at, "expiresAt", {
    fallback: commitment.deadline,
  });

  const core = { commitmentId, state, criterionVersions, evidence, missing, verdictBy, expiresAt };
  const rawUpstream = input.upstreamVersions ?? input.upstream_versions;
  if (rawUpstream !== undefined && rawUpstream !== null) {
    const upstreamVersions = normalizeStringMap(rawUpstream, "upstreamVersions");
    if (Object.keys(upstreamVersions).length > 0) core.upstreamVersions = upstreamVersions;
  }
  // 复跑关联：新裁决指回被复跑的历史裁决（同承诺、可追溯、不成环）。
  const rawRerunOf = input.rerunOf ?? input.rerun_of;
  if (rawRerunOf !== undefined && rawRerunOf !== null) {
    const rerunOf = nonEmptyText(rawRerunOf, "rerunOf");
    if (!ID_PATTERNS.verdict.test(rerunOf)) {
      fail("INVALID_ID", `rerunOf 非法：${rerunOf}（形态 v-...）`);
    }
    const target = ledger.verdicts.find((v) => v && v.id === rerunOf);
    if (!target) fail("VERDICT_NOT_FOUND", `被复跑的裁决不存在：${rerunOf}`);
    if (target.commitmentId !== commitmentId) {
      fail(
        "RERUN_COMMITMENT_MISMATCH",
        `复跑必须针对同一承诺：被复跑裁决 ${rerunOf} 属 ${target.commitmentId}，本次 ${commitmentId}`,
      );
    }
    core.rerunOf = rerunOf;
  }

  const explicitId = input.id === undefined ? null : nonEmptyText(input.id, "id");
  if (explicitId && !ID_PATTERNS.verdict.test(explicitId)) {
    fail("INVALID_ID", `verdict id 非法：${explicitId}（形态 v-...）`);
  }
  const id = explicitId ?? contentId("v", core);
  const existing = ledger.verdicts.find((v) => v && v.id === id);
  if (existing) {
    if (canonicalValue(verdictContentOf(existing)) !== canonicalValue(core)) {
      fail("VERDICT_ID_CONFLICT", `同 id 不同内容，拒绝改写既有结论：${id}`);
    }
    return { ledger, record: existing, added: false };
  }
  if (core.rerunOf !== undefined) {
    if (core.rerunOf === id) fail("RERUN_CHAIN_INVALID", `裁决不能复跑自己：${id}`);
    const seen = new Set([id]);
    let cursor = ledger.verdicts.find((v) => v && v.id === core.rerunOf);
    while (cursor) {
      if (seen.has(cursor.id)) fail("RERUN_CHAIN_INVALID", `裁决复跑链成环：${id} → ${core.rerunOf}`);
      seen.add(cursor.id);
      cursor = cursor.rerunOf ? ledger.verdicts.find((v) => v && v.id === cursor.rerunOf) : null;
    }
  }

  const decidedAt = isoTime(input.decidedAt ?? input.decided_at, "decidedAt", {
    fallback: nowIso(opts),
  });
  const record = { id, ...core, decidedAt, stale: false, staleReasons: [] };
  return {
    ledger: { ...ledger, verdicts: [...ledger.verdicts, record] },
    record,
    added: true,
  };
}

// ── 陈旧扫描 ─────────────────────────────────────────────────────────────

/**
 * 陈旧扫描：判据升版（或新增判据）/ 裁决到期 / 上游版本变化 → 给受影响裁决追加
 * staleReasons 并置 stale:true。只追加原因、不清除既有 stale（单调）；重复扫描幂等。
 * 返回 `{ ledger, report }`，report 含 { now, scanned, changed, newlyStale, stale, current }。
 */
export function scanStale(ledgerInput, opts = {}) {
  const ledger = normalizeLedger(ledgerInput);
  const nowMs =
    opts.now === undefined
      ? Date.now()
      : typeof opts.now === "number"
        ? opts.now
        : Date.parse(String(opts.now));
  if (!Number.isFinite(nowMs)) fail("INVALID_NOW", `now 不是合法时间：${String(opts.now)}`);
  const now = new Date(nowMs).toISOString();
  const upstream =
    opts.upstream && typeof opts.upstream === "object" && !Array.isArray(opts.upstream)
      ? opts.upstream
      : null;

  const verdicts = [];
  const newlyStale = [];
  let changed = 0;
  for (const v of ledger.verdicts) {
    if (!v || typeof v !== "object") {
      verdicts.push(v);
      continue;
    }
    const reasons = [];
    const current = currentCriteriaVersionMap(ledger, v.commitmentId);
    const snap = v.criterionVersions && typeof v.criterionVersions === "object" ? v.criterionVersions : {};
    for (const name of Object.keys(current).sort()) {
      const cur = current[name];
      if (snap[name] === undefined) {
        reasons.push(`criterion_added(${name}:${cur})`);
        continue;
      }
      const got = Number(snap[name]);
      if (!Number.isInteger(got) || got < cur) {
        reasons.push(`criterion_bumped(${name}:${snap[name]}->${cur})`);
      } else if (got > cur) {
        reasons.push(`criterion_version_unknown(${name}:${got})`);
      }
    }
    for (const name of Object.keys(snap).sort()) {
      if (current[name] === undefined) reasons.push(`criterion_removed(${name})`);
    }
    const exp = typeof v.expiresAt === "string" ? Date.parse(v.expiresAt) : Number.NaN;
    if (Number.isFinite(exp) && exp <= nowMs) reasons.push(`expired(${v.expiresAt})`);
    if (upstream && v.upstreamVersions && typeof v.upstreamVersions === "object") {
      for (const name of Object.keys(v.upstreamVersions).sort()) {
        if (!(name in upstream)) continue;
        const before = String(v.upstreamVersions[name]);
        const after = String(upstream[name]);
        if (before !== after) reasons.push(`upstream_changed(${name}:${before}->${after})`);
      }
    }

    const existingReasons = Array.isArray(v.staleReasons) ? v.staleReasons : [];
    const seen = new Set(existingReasons);
    const fresh = [];
    for (const reason of reasons) {
      if (seen.has(reason)) continue;
      seen.add(reason);
      fresh.push(reason);
    }
    if (fresh.length > 0 || (reasons.length > 0 && v.stale !== true)) {
      verdicts.push({ ...v, stale: true, staleReasons: [...existingReasons, ...fresh] });
      changed += 1;
      if (fresh.length > 0) {
        newlyStale.push({ id: v.id, commitmentId: v.commitmentId, reasons: fresh });
      }
    } else {
      verdicts.push(v);
    }
  }

  const nextLedger = changed > 0 ? { ...ledger, verdicts } : ledger;
  const stale = verdicts.filter((v) => v && v.stale === true).map((v) => v.id);
  const current = verdicts.filter((v) => !v || v.stale !== true).map((v) => v?.id);
  return {
    ledger: nextLedger,
    report: { now, scanned: verdicts.length, changed, newlyStale, stale, current },
  };
}

// ── 读面 ─────────────────────────────────────────────────────────────────

function projectVerdict(v, rerunsById = null) {
  const stale = v.stale === true;
  const staleReasons = Array.isArray(v.staleReasons) ? [...v.staleReasons] : [];
  const out = {
    id: v.id,
    commitmentId: v.commitmentId,
    state: v.state,
    criterionVersions: v.criterionVersions,
    evidence: Array.isArray(v.evidence) ? v.evidence : [],
    missing: Array.isArray(v.missing) ? v.missing : [],
    verdictBy: v.verdictBy,
    decidedAt: v.decidedAt,
    expiresAt: v.expiresAt,
  };
  if (v.upstreamVersions !== undefined) out.upstreamVersions = v.upstreamVersions;
  if (v.rerunOf !== undefined) out.rerunOf = v.rerunOf;
  out.reruns = rerunsById ? [...(rerunsById.get(v.id) ?? [])] : [];
  out.stale = stale;
  out.staleReasons = staleReasons;
  out.standing = stale ? "stale" : "current";
  return out;
}

/**
 * 读面投影：承诺（带当前判据版本与裁决）、判据、裁决。
 * 每条裁决带 `stale` / `staleReasons` / `standing`（"current"|"stale"），把陈旧与现行区分开。
 */
export function readView(ledgerInput, opts = {}) {
  const ledger = normalizeLedger(ledgerInput);
  const filterCommitment =
    opts.commitmentId === undefined || opts.commitmentId === null || opts.commitmentId === ""
      ? null
      : nonEmptyText(opts.commitmentId, "commitmentId");
  if (filterCommitment && !ledger.commitments.some((c) => c && c.id === filterCommitment)) {
    fail("COMMITMENT_NOT_FOUND", `承诺不存在：${filterCommitment}`);
  }

  const commitments = [];
  const rerunsById = new Map();
  for (const v of ledger.verdicts) {
    if (!v || typeof v !== "object" || typeof v.rerunOf !== "string") continue;
    const list = rerunsById.get(v.rerunOf) ?? [];
    list.push(v.id);
    rerunsById.set(v.rerunOf, list);
  }
  for (const c of ledger.commitments) {
    if (!c || typeof c !== "object") continue;
    if (filterCommitment && c.id !== filterCommitment) continue;
    const criteriaRecords = currentCriteriaRecords(ledger, c.id);
    const criteriaVersion = {};
    for (const cr of criteriaRecords) criteriaVersion[cr.criterion] = cr.version;
    const verdicts = ledger.verdicts
      .filter((v) => v && v.commitmentId === c.id)
      .map((v) => projectVerdict(v, rerunsById));
    const out = {
      id: c.id,
      deliver: c.deliver,
      refuse: c.refuse,
      deadline: c.deadline,
      atRisk: c.atRisk,
    };
    if (c.executorKind !== undefined) out.executorKind = c.executorKind;
    if (c.sourceId !== undefined) out.sourceId = c.sourceId;
    out.createdAt = c.createdAt;
    out.criteria = criteriaRecords;
    out.criteriaVersion = criteriaVersion;
    out.verdicts = verdicts;
    commitments.push(out);
  }

  const criteria = ledger.criteria.filter((cr) => !filterCommitment || cr?.commitmentId === filterCommitment);
  const verdicts = ledger.verdicts
    .filter((v) => !filterCommitment || v?.commitmentId === filterCommitment)
    .map((v) => projectVerdict(v, rerunsById));
  const staleVerdicts = verdicts.filter((v) => v.stale).length;
  return {
    schema: SCHEMA,
    ok: true,
    counts: {
      commitments: commitments.length,
      criteria: criteria.length,
      verdicts: verdicts.length,
      staleVerdicts,
      currentVerdicts: verdicts.length - staleVerdicts,
    },
    commitments,
    criteria,
    verdicts,
  };
}