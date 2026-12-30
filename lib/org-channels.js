// lib/org-channels.js —— career us-h-org-choose-channels：组织内部招聘通道组合 + 对外供给立契
//
// 故事：组织内部为一次招聘选择通道组合
//   - acc-h-org-1：内部有一个岗位要招 → 制定招聘方案 → 输出通道组合建议
//     （哪些走平台、哪些立承诺），两者数据在全市统一口径下可比。
//   - acc-h-org-2：内部团队有能力可对外供给 → 考虑挂成承诺 → 走承诺市场立契流程，
//     履约记录计入组织供给履历。
//
// 口径：
//   全市统一口径 schema `city-caliber/v1`：{ city, currency: "CNY", period: "month",
//   basis: "gross", occupations: { <岗位>: { salary: { p50?, p75? } } } }。
//   每个岗位一个口径 id（cc-<sha12>，由 city + occupation + currency + period + basis
//   内容寻址）；传统平台观察与承诺通道观察都按同一口径归一（薪资统一折算为月薪、
//   同城同岗过滤，跨城/缺失记为 excluded，不混入统计），再同屏比较（差值/对全市 p50 偏差）。
//   平台薪资文本（如 "20-30K·14薪"）解析后按 月薪×月数/12 归一到月薪口径，不估算未知；
//   承诺观察需带货币/周期/基期（缺省 CNY/month/gross）且同城同岗，否则排除。
//
// 通道建议：按岗位性质分配——
//   - 可验证交付（verifiable-delivery / specialist / senior / 有 deliverables 或 criteria）
//     → 承诺通道（可核性优先，按冻结判据裁决）；
//   - 通用/规模化（standard / general / volume / 批量 / 通用）
//     → 传统平台通道（效率与覆盖优先）；
//   - 未声明时默认传统平台，并给出去向理由；岗位可显式 preferredChannel 覆盖。
//
// 组织供给：`registerSupplyContract` 先校验承诺市场立契流程（deliver/refuse 正反面、
// 每条判据必须带 counterCase、期限与在险额必填），再复用 commitment-ledger 登记承诺；
// 供给登记入本地组织供给履历（schema `org-supply-history/v1`）。`recordSupplyFulfillment`
// 复用 commitment-ledger 登记裁决（三态 + 判据版本快照 + 证据），并把履约记录追加进
// 组织供给履历（含 orgId / capability / commitmentId / 判据版本 / 证据 / 日期），
// 内容寻址幂等（sf-<sha12>），同内容重复不重写；读面按组织/能力过滤并区分 standing。
import { createHash } from "node:crypto";

import {
  normalizeLedger,
  registerCommitment,
  registerVerdict,
} from "./commitment-ledger.js";

export const PLAN_SCHEMA = "org-channels/v1";
export const SUPPLY_SCHEMA = "org-supply-history/v1";
export const CALIBER_SCHEMA = "city-caliber/v1";

export const CHANNELS = Object.freeze({
  platform: { channel: "platform", label: "传统平台" },
  commitment: { channel: "commitment", label: "承诺市场" },
});

const SUPPLY_CONTRACT_PREFIX = "sp";
const SUPPLY_FULFILLMENT_PREFIX = "sf";

const COMMITMENT_NATURES = new Set([
  "verifiable-delivery",
  "verifiable",
  "specialist",
  "senior",
  "expert",
  "delivery",
  "commitment",
  "assessment-based",
  "research",
  "可验证交付",
  "专家",
  "高阶",
  "交付",
]);

const PLATFORM_NATURES = new Set([
  "standard",
  "general",
  "volume",
  "standardized",
  "support",
  "批量",
  "通用",
  "常规",
  "规模化",
]);

export class OrgChannelsError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "OrgChannelsError";
    this.code = code;
    Object.assign(this, details);
  }
}

function fail(code, message, details = {}) {
  throw new OrgChannelsError(code, message, details);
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
  if (typeof value !== "string" || value.trim() === "") fail("INVALID_FIELD", `${field} 必须是非空字符串`);
  return value.trim();
}

function isoTime(value, field, { fallback } = {}) {
  const raw = value === undefined || value === null ? fallback : value;
  if (raw === undefined || raw === null) fail("INVALID_FIELD", `${field} 不能为空`);
  const ms = typeof raw === "number" ? raw : Date.parse(String(raw));
  if (!Number.isFinite(ms)) fail("INVALID_FIELD", `${field} 不是合法时间：${String(raw)}`);
  return new Date(ms).toISOString();
}

function normalizeDate(value, field = "date") {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    fail("INVALID_FIELD", `${field} 必须是 YYYY-MM-DD：${String(value)}`);
  }
  const text = value.trim();
  if (!Number.isFinite(Date.parse(`${text}T00:00:00Z`))) fail("INVALID_FIELD", `${field} 不是合法日期：${value}`);
  return text;
}

function round2(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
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

function pickText(obj, keys) {
  if (!obj || typeof obj !== "object") return "";
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

function normalizeCityName(name) {
  return String(name ?? "").trim().replace(/市$/, "");
}

function sameCity(a, b) {
  const x = normalizeCityName(a);
  const y = normalizeCityName(b);
  return Boolean(x) && x === y;
}

function optionalPositiveNumber(value, field) {
  if (value === undefined || value === null) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) fail("CALIBER_INVALID", `${field} 必须是正数：${String(value)}`);
  return n;
}

// ── 全市统一口径 ───────────────────────────────────────────────────────────

/** 校验并归一全市统一口径（只支持 CNY / month / gross，避免把不可比口径硬比）。 */
export function normalizeCityCaliber(raw) {
  if (!isPlainObject(raw)) fail("CALIBER_INVALID", "全市统一口径必须是 JSON 对象");
  if (raw.schema !== undefined && raw.schema !== CALIBER_SCHEMA) {
    fail("CALIBER_INVALID", `全市统一口径 schema 必须是 ${CALIBER_SCHEMA}：${String(raw.schema)}`);
  }
  const city = nonEmptyText(raw.city, "city-caliber.city");
  const currency = String(raw.currency ?? "CNY").trim().toUpperCase();
  if (currency !== "CNY") fail("CALIBER_UNSUPPORTED", `全市统一口径仅支持 CNY：${currency}`);
  const period = String(raw.period ?? "month").trim().toLowerCase();
  if (period !== "month") fail("CALIBER_UNSUPPORTED", `全市统一口径仅支持 month：${period}`);
  const basis = String(raw.basis ?? "gross").trim().toLowerCase();
  if (basis !== "gross") fail("CALIBER_UNSUPPORTED", `全市统一口径仅支持 gross：${basis}`);

  const rawOccupations = raw.occupations === undefined ? {} : raw.occupations;
  if (!isPlainObject(rawOccupations)) fail("CALIBER_INVALID", "city-caliber.occupations 必须是对象");
  const occupations = {};
  for (const [titleRaw, entry] of Object.entries(rawOccupations)) {
    const title = titleRaw.trim();
    if (!title) fail("CALIBER_INVALID", "city-caliber.occupations 含空岗位名");
    if (!isPlainObject(entry)) fail("CALIBER_INVALID", `occupations.${title} 必须是对象`);
    const salaryRaw = isPlainObject(entry.salary) ? entry.salary : entry;
    const p50 = optionalPositiveNumber(salaryRaw.p50 ?? salaryRaw.median, `occupations.${title}.salary.p50`);
    const p75 = optionalPositiveNumber(salaryRaw.p75, `occupations.${title}.salary.p75`);
    const out = {};
    if (p50 !== null || p75 !== null) {
      out.salary = {};
      if (p50 !== null) out.salary.p50 = p50;
      if (p75 !== null) out.salary.p75 = p75;
    }
    occupations[title] = out;
  }

  return {
    schema: CALIBER_SCHEMA,
    city,
    asOf: typeof raw.asOf === "string" && raw.asOf.trim() ? raw.asOf.trim() : null,
    currency,
    period,
    basis,
    occupations,
  };
}

/** 全市统一口径（城市级）内容寻址 id。 */
export function cityCaliberId(caliberInput) {
  const caliber = normalizeCityCaliber(caliberInput);
  return contentId("ct", {
    city: normalizeCityName(caliber.city),
    currency: caliber.currency,
    period: caliber.period,
    basis: caliber.basis,
    scope: "city-wide",
  });
}

/** 某岗位的全市统一口径（city + occupation + currency/period/basis，内容寻址 cc-*）。 */
export function caliberForOccupation(caliberInput, occupation) {
  const caliber = normalizeCityCaliber(caliberInput);
  const occ = nonEmptyText(occupation, "occupation");
  const core = {
    city: normalizeCityName(caliber.city),
    occupation: occ,
    currency: caliber.currency,
    period: caliber.period,
    basis: caliber.basis,
    scope: "city-wide",
  };
  return { id: contentId("cc", core), ...core };
}

// ── 薪资归一（平台文本 / 承诺补偿） ─────────────────────────────────────────

function salaryUnitMultiplier(unit) {
  if (!unit) return null;
  const text = String(unit).trim().toLowerCase();
  if (text === "k" || text === "千") return 1000;
  if (text === "万") return 10000;
  if (text === "元") return 1;
  return null;
}

/**
 * 解析传统平台薪资文本（如 "20-30K" / "20-30K·14薪" / "2-3万/月"）。
 * 统一归一到 CNY / month / gross：月薪范围 × 月数 / 12（14薪 → 月均等价）；
 * 面议/未标/解析不了返回 ok=false（原因），不估算。
 */
export function parseSalaryText(raw) {
  if (typeof raw !== "string" || raw.trim() === "") {
    return { ok: false, reason: "salary_missing", raw: raw ?? null };
  }
  const text = raw.trim();
  if (/面议|未标|不限|待定/.test(text)) return { ok: false, reason: "salary_missing", raw: text };
  const monthsMatch = text.match(/(\d+)\s*薪/);
  const months = monthsMatch ? Number(monthsMatch[1]) : 12;
  if (!Number.isFinite(months) || months < 1 || months > 36) {
    return { ok: false, reason: "salary_unparsed", raw: text };
  }
  const match = text
    .replace(/,/g, "")
    .match(/(\d+(?:\.\d+)?)\s*(k|千|万|元)?\s*(?:-|~|–|—|至|到)\s*(\d+(?:\.\d+)?)\s*(k|千|万|元)?/i);
  if (!match) return { ok: false, reason: "salary_unparsed", raw: text };
  const u1 = salaryUnitMultiplier(match[2]);
  const u2 = salaryUnitMultiplier(match[4]);
  const mult1 = u1 ?? u2 ?? 1;
  const mult2 = u2 ?? u1 ?? 1;
  let low = Number(match[1]) * mult1;
  let high = Number(match[3]) * mult2;
  if (!Number.isFinite(low) || !Number.isFinite(high) || low <= 0 || high <= 0) {
    return { ok: false, reason: "salary_unparsed", raw: text };
  }
  if (high < low) [low, high] = [high, low];
  const factor = months / 12;
  const min = round2(low * factor);
  const max = round2(high * factor);
  return {
    ok: true,
    raw: text,
    min,
    max,
    mid: round2((min + max) / 2),
    currency: "CNY",
    period: "month",
    basis: "gross",
    months,
  };
}

/** 归一承诺通道的薪酬观察：需与全市口径同币种/同基期，年度按 /12 折月。 */
export function normalizeCompensation(raw, cityCaliber) {
  const caliber = normalizeCityCaliber(cityCaliber);
  if (typeof raw === "string") return parseSalaryText(raw);
  if (!isPlainObject(raw)) return { ok: false, reason: "salary_missing", raw: raw ?? null };
  const currency = String(raw.currency ?? "CNY").trim().toUpperCase();
  if (currency !== caliber.currency) return { ok: false, reason: "currency_mismatch", raw };
  const periodRaw = String(raw.period ?? "month").trim().toLowerCase();
  let factor = 1;
  if (periodRaw === "month" || periodRaw === "monthly") factor = 1;
  else if (periodRaw === "year" || periodRaw === "annual" || periodRaw === "yearly") factor = 1 / 12;
  else return { ok: false, reason: "period_mismatch", raw };
  const basisRaw = String(raw.basis ?? caliber.basis).trim().toLowerCase();
  if (basisRaw !== caliber.basis) return { ok: false, reason: "basis_mismatch", raw };

  const pickNumber = (...keys) => {
    for (const key of keys) {
      if (raw[key] === undefined || raw[key] === null || raw[key] === "") continue;
      const n = Number(raw[key]);
      if (Number.isFinite(n) && n > 0) return n;
    }
    return null;
  };
  let min = pickNumber("min", "salaryMin", "salary_min", "low");
  let max = pickNumber("max", "salaryMax", "salary_max", "high");
  const mid = pickNumber("mid", "median", "amount", "monthlySalary");
  if (min === null && max === null && mid !== null) min = max = mid;
  if (min === null || max === null) return { ok: false, reason: "salary_missing", raw };
  if (max < min) [min, max] = [max, min];
  const nmin = round2(min * factor);
  const nmax = round2(max * factor);
  return {
    ok: true,
    min: nmin,
    max: nmax,
    mid: round2((nmin + nmax) / 2),
    currency: caliber.currency,
    period: caliber.period,
    basis: caliber.basis,
    months: 12,
  };
}

function compactSalary(salary) {
  return {
    min: salary.min,
    max: salary.max,
    mid: salary.mid,
    currency: salary.currency,
    period: salary.period,
    basis: salary.basis,
  };
}

function recordCity(obj) {
  const direct = pickText(obj, ["cityName", "city", "city_name"]);
  if (direct) return direct;
  const loc = pickText(obj, ["location", "unifyLocationDetail"]);
  if (!loc) return "";
  return loc.split(/[·,，\s/|-]/)[0].trim();
}

/** 归一一条传统平台观察（BOSS 导出形状），同城同岗才计入。 */
export function normalizePlatformRecord(raw, { caliber: caliberInput, occupation } = {}) {
  const caliber = normalizeCityCaliber(caliberInput);
  if (!isPlainObject(raw)) return { ok: false, reason: "invalid_record" };
  const title = pickText(raw, ["jobName", "title", "occupation", "name"]);
  if (occupation && title !== occupation) return { ok: false, reason: "occupation_mismatch", irrelevant: true, title };
  const cityRaw = recordCity(raw);
  if (!cityRaw) return { ok: false, reason: "city_missing", title };
  if (!sameCity(cityRaw, caliber.city)) return { ok: false, reason: "city_mismatch", city: cityRaw, title };
  const salaryRaw = raw.jobSalary ?? raw.salaryText ?? raw.salary_text ?? raw.compensation ?? raw.salary;
  const parsed = typeof salaryRaw === "string" ? parseSalaryText(salaryRaw) : normalizeCompensation(salaryRaw, caliber);
  if (!parsed.ok && /^(currency|period|basis)_mismatch$/.test(parsed.reason)) {
    return { ok: false, reason: parsed.reason, title, city: cityRaw };
  }
  return {
    ok: true,
    occupation: title,
    city: caliber.city,
    salary: parsed.ok ? compactSalary(parsed) : null,
    salaryMissingReason: parsed.ok ? null : parsed.reason,
    sourceId: pickText(raw, ["securityId", "security_id", "job_id", "id"]) || null,
  };
}

/** 归一一条承诺通道观察，同城同岗且币种/周期/基期与全市口径一致才计入。 */
export function normalizeCommitmentRecord(raw, { caliber: caliberInput, occupation } = {}) {
  const caliber = normalizeCityCaliber(caliberInput);
  if (!isPlainObject(raw)) return { ok: false, reason: "invalid_record" };
  const title = pickText(raw, ["title", "occupation", "capability", "subject", "name"]);
  if (occupation && title !== occupation) return { ok: false, reason: "occupation_mismatch", irrelevant: true, title };
  const cityRaw = pickText(raw, ["city", "cityName", "city_name"]) || recordCity(raw);
  if (!cityRaw) return { ok: false, reason: "city_missing", title };
  if (!sameCity(cityRaw, caliber.city)) return { ok: false, reason: "city_mismatch", city: cityRaw, title };
  const compRaw = raw.compensation ?? raw.salaryRange ?? raw.salary_range ?? raw.salary ?? raw.monthlySalary;
  const parsed = typeof compRaw === "string" ? parseSalaryText(compRaw) : normalizeCompensation(compRaw, caliber);
  if (!parsed.ok && /^(currency|period|basis)_mismatch$/.test(parsed.reason)) {
    return { ok: false, reason: parsed.reason, title, city: cityRaw };
  }
  return {
    ok: true,
    occupation: title,
    city: caliber.city,
    salary: parsed.ok ? compactSalary(parsed) : null,
    salaryMissingReason: parsed.ok ? null : parsed.reason,
    sourceId: pickText(raw, ["id", "commitmentId", "commitment_id"]) || null,
  };
}

function collectChannelStats(rawRecords, normalizer, { caliber, occupation }) {
  const included = [];
  const excluded = [];
  for (const raw of Array.isArray(rawRecords) ? rawRecords : []) {
    const res = normalizer(raw, { caliber, occupation });
    if (res.ok) {
      included.push(res);
    } else if (!res.irrelevant) {
      const item = { reason: res.reason };
      if (res.title) item.title = res.title;
      if (res.city) item.city = res.city;
      excluded.push(item);
    }
  }
  const salaries = included.map((r) => r.salary).filter(Boolean);
  let salary = null;
  if (salaries.length > 0) {
    const mids = salaries.map((s) => s.mid).sort((a, b) => a - b);
    const medianOfMids =
      mids.length % 2 === 1 ? mids[(mids.length - 1) / 2] : round2((mids[mids.length / 2 - 1] + mids[mids.length / 2]) / 2);
    salary = {
      min: Math.min(...salaries.map((s) => s.min)),
      max: Math.max(...salaries.map((s) => s.max)),
      mid: medianOfMids,
      median: medianOfMids,
      sampleSize: salaries.length,
      currency: "CNY",
      period: "month",
      basis: "gross",
    };
  }
  return {
    count: included.length,
    salary,
    salaryMissing: included.length - salaries.length,
    excluded,
  };
}

/** 同一岗位下的两通道数据在同一全市口径下比较（同城同岗同币种同周期同基期）。 */
export function compareOccupation({ caliber: caliberInput, occupation, platformRecords = [], commitmentRecords = [] }) {
  const caliber = normalizeCityCaliber(caliberInput);
  const occ = nonEmptyText(occupation, "occupation");
  const caliberInfo = caliberForOccupation(caliber, occ);
  const platformStats = collectChannelStats(platformRecords, normalizePlatformRecord, { caliber, occupation: occ });
  const commitmentStats = collectChannelStats(commitmentRecords, normalizeCommitmentRecord, { caliber, occupation: occ });
  const refSalary = caliber.occupations[occ]?.salary ?? null;
  const cityReference = refSalary ? { occupation: occ, salary: { ...refSalary }, caliberId: caliberInfo.id } : null;
  const blockOf = (channel, stats) => {
    const block = {
      channel,
      label: CHANNELS[channel].label,
      caliberId: caliberInfo.id,
      caliber: caliberInfo,
      count: stats.count,
      salary: stats.salary,
      salaryMissing: stats.salaryMissing,
      excluded: stats.excluded,
      vsCityP50Pct: null,
    };
    if (stats.salary && refSalary?.p50) {
      block.vsCityP50Pct = round2(((stats.salary.mid - refSalary.p50) / refSalary.p50) * 100);
    }
    return block;
  };
  const platform = blockOf("platform", platformStats);
  const commitment = blockOf("commitment", commitmentStats);
  const sameCaliber = platform.caliberId === commitment.caliberId;
  const comparable = sameCaliber && platform.count > 0 && commitment.count > 0;
  const salaryComparable = Boolean(platform.salary && commitment.salary && sameCaliber);
  const delta = salaryComparable
    ? {
        salaryMid: round2(commitment.salary.mid - platform.salary.mid),
        salaryMidPct: platform.salary.mid !== 0 ? round2(((commitment.salary.mid - platform.salary.mid) / platform.salary.mid) * 100) : null,
      }
    : null;
  return {
    occupation: occ,
    caliberId: caliberInfo.id,
    caliber: caliberInfo,
    sameCaliber,
    comparable,
    salaryComparable,
    platform,
    commitment,
    delta,
    cityReference,
  };
}

// ── 通道组合建议（acc-h-org-1） ─────────────────────────────────────────────

/** 按岗位性质给出通道建议（可被 preferredChannel 显式覆盖）。 */
export function recommendChannel(position) {
  if (!isPlainObject(position)) fail("PLAN_INVALID", "岗位必须是对象");
  const preferred = String(position.preferredChannel ?? position.channel ?? "").trim().toLowerCase();
  const reasons = [];
  if (preferred === "platform" || preferred === "commitment") {
    reasons.push(`岗位显式指定通道：${CHANNELS[preferred].label}`);
    return { channel: preferred, channelLabel: CHANNELS[preferred].label, decisiveReason: "explicit_preference", reasons };
  }
  const hasDeliverables = Array.isArray(position.deliverables) && position.deliverables.length > 0;
  const hasCriteria = Array.isArray(position.criteria) && position.criteria.length > 0;
  if (position.verifiable === true || hasDeliverables || hasCriteria) {
    reasons.push("岗位可交付/可验证（有交付物或判据）→ 承诺通道：按冻结判据裁决");
    return { channel: "commitment", channelLabel: CHANNELS.commitment.label, decisiveReason: "verifiable_delivery", reasons };
  }
  const nature = String(position.nature ?? position.roleNature ?? "").trim().toLowerCase();
  if (COMMITMENT_NATURES.has(nature)) {
    reasons.push(`岗位性质「${nature}」偏可交付/可验证 → 承诺通道：可核性优先`);
    return { channel: "commitment", channelLabel: CHANNELS.commitment.label, decisiveReason: `nature:${nature}`, reasons };
  }
  if (PLATFORM_NATURES.has(nature)) {
    reasons.push(`岗位性质「${nature}」偏通用/规模化 → 传统平台通道：覆盖与速度优先`);
    return { channel: "platform", channelLabel: CHANNELS.platform.label, decisiveReason: `nature:${nature}`, reasons };
  }
  reasons.push("未声明可验证交付特征，默认走传统平台通道（可在 plan 中显式选择承诺）");
  return { channel: "platform", channelLabel: CHANNELS.platform.label, decisiveReason: "default_platform", reasons };
}

/** 组合招聘方案：岗位列表 → 通道组合建议 + 两通道同口径比较。 */
export function composeOrgPlan({ plan, cityCaliber, platformRecords = [], commitmentRecords = [], now } = {}) {
  if (!isPlainObject(plan)) fail("PLAN_INVALID", "招聘方案输入必须是对象");
  const caliber = normalizeCityCaliber(cityCaliber);
  const city = nonEmptyText(plan.city ?? caliber.city, "plan.city");
  if (!sameCity(city, caliber.city)) {
    fail("CITY_CALIBER_MISMATCH", `招聘方案城市「${city}」与全市统一口径城市「${caliber.city}」不一致`);
  }
  const rawPositions = plan.positions;
  if (!Array.isArray(rawPositions) || rawPositions.length === 0) {
    fail("PLAN_INVALID", "positions 必须是非空数组");
  }
  const generatedAt = isoTime(now, "now", { fallback: new Date().toISOString() });
  const asOf = typeof plan.asOf === "string" && plan.asOf.trim() ? plan.asOf.trim() : generatedAt.slice(0, 10);
  const seen = new Set();
  const positions = [];
  const recommendations = [];
  const comparisons = {};
  const combinations = { platform: [], commitment: [] };

  rawPositions.forEach((raw, i) => {
    if (!isPlainObject(raw)) fail("PLAN_INVALID", `positions[${i}] 必须是对象`);
    const positionId = nonEmptyText(raw.id ?? `pos-${i + 1}`, `positions[${i}].id`);
    if (seen.has(positionId)) fail("PLAN_INVALID", `positions id 重复：${positionId}`);
    seen.add(positionId);
    const title = nonEmptyText(raw.title ?? raw.occupation, `positions[${i}].title`);
    const positionCity = raw.city === undefined ? city : nonEmptyText(raw.city, `positions[${i}].city`);
    if (!sameCity(positionCity, caliber.city)) {
      fail("POSITION_CITY_MISMATCH", `岗位 ${positionId} 城市「${positionCity}」与全市统一口径「${caliber.city}」不一致`);
    }
    const headcount = raw.headcount === undefined ? 1 : Number(raw.headcount);
    if (!Number.isInteger(headcount) || headcount < 1) {
      fail("PLAN_INVALID", `positions[${i}].headcount 必须是正整数`);
    }
    const rec = recommendChannel(raw);
    const comparison = compareOccupation({
      caliber,
      occupation: title,
      platformRecords,
      commitmentRecords,
    });
    const nature = raw.nature ?? raw.roleNature ?? null;
    positions.push({
      positionId,
      title,
      headcount,
      nature,
      city: caliber.city,
      channel: rec.channel,
      channelLabel: rec.channelLabel,
      decisiveReason: rec.decisiveReason,
      reasons: rec.reasons,
    });
    recommendations.push({
      positionId,
      title,
      headcount,
      nature,
      channel: rec.channel,
      channelLabel: rec.channelLabel,
      decisiveReason: rec.decisiveReason,
      reasons: rec.reasons,
      caliberId: comparison.caliberId,
      comparable: comparison.comparable,
      platformCount: comparison.platform.count,
      commitmentCount: comparison.commitment.count,
    });
    comparisons[positionId] = { positionId, ...comparison };
    combinations[rec.channel].push(positionId);
  });

  return {
    schema: PLAN_SCHEMA,
    ok: true,
    org: typeof plan.org === "string" && plan.org.trim() ? plan.org.trim() : null,
    city: caliber.city,
    asOf,
    generatedAt,
    cityCaliber: {
      id: cityCaliberId(caliber),
      schema: CALIBER_SCHEMA,
      city: caliber.city,
      asOf: caliber.asOf,
      currency: caliber.currency,
      period: caliber.period,
      basis: caliber.basis,
      scope: "city-wide",
      occupationCount: Object.keys(caliber.occupations).length,
    },
    positions,
    recommendations,
    combinations,
    comparisons,
  };
}

// ── 组织对外供给：立契 + 履约履历（acc-h-org-2） ─────────────────────────────

export function emptySupplyHistory() {
  return { schema: SUPPLY_SCHEMA, supplies: [], fulfillments: [] };
}

export function normalizeSupplyHistory(doc) {
  if (!isPlainObject(doc)) fail("HISTORY_INVALID", "组织供给履历必须是 JSON 对象");
  if (doc.schema !== SUPPLY_SCHEMA) fail("HISTORY_INVALID", `履历 schema 必须是 ${SUPPLY_SCHEMA}：${String(doc.schema)}`);
  if (!Array.isArray(doc.supplies)) fail("HISTORY_INVALID", "履历缺少数组 supplies");
  if (!Array.isArray(doc.fulfillments)) fail("HISTORY_INVALID", "履历缺少数组 fulfillments");
  return { schema: SUPPLY_SCHEMA, supplies: [...doc.supplies], fulfillments: [...doc.fulfillments] };
}

function normalizeStringList(value, field, { required = false } = {}) {
  let items;
  if (value === undefined || value === null) items = [];
  else if (typeof value === "string") items = [value];
  else if (Array.isArray(value)) items = value;
  else fail("INVALID_FIELD", `${field} 必须是字符串或字符串数组`);
  const out = items.map((item, i) => {
    if (typeof item !== "string" || item.trim() === "") fail("INVALID_FIELD", `${field}[${i}] 必须是非空字符串`);
    return item.trim();
  });
  if (required && out.length === 0) fail("INVALID_FIELD", `${field} 不能为空`);
  return out;
}

/**
 * 校验组织对外供给的立契输入：承诺四件齐备（deliver/refuse 正反面、带 counterCase 的
 * 判据、期限、在险额），并映射为 commitment-ledger 的承诺登记载荷。
 */
export function validateSupplyContractInput(input) {
  if (!isPlainObject(input)) fail("INVALID_FIELD", "供给立契输入必须是对象");
  const orgId = nonEmptyText(input.orgId ?? input.org_id, "orgId");
  const capability = nonEmptyText(input.capability, "capability");
  const title = optionalText(input.title, "title");
  const deliver = normalizeStringList(input.deliver, "deliver", { required: true });
  const refuse = normalizeStringList(input.refuse, "refuse", { required: true });
  if (!Array.isArray(input.criteria) || input.criteria.length === 0) {
    fail("INVALID_FIELD", "criteria 不能为空（承诺四件齐备：判据及版本）");
  }
  const criteria = input.criteria.map((raw, i) => {
    if (!isPlainObject(raw)) fail("INVALID_FIELD", `criteria[${i}] 必须是对象`);
    const criterion = nonEmptyText(raw.criterion ?? raw.name, `criteria[${i}].criterion`);
    const kind = nonEmptyText(raw.kind, `criteria[${i}].kind`);
    const counterCase = optionalText(raw.counterCase ?? raw.counter_case, `criteria[${i}].counterCase`);
    if (!counterCase) {
      fail("COUNTERCASE_REQUIRED", `判据「${criterion}」缺 counterCase（写不出反例的判据拒绝立契）`);
    }
    const def = { criterion, kind, counterCase };
    if (raw.version !== undefined && raw.version !== null) {
      const version = Number(raw.version);
      if (!Number.isInteger(version) || version < 1) fail("INVALID_FIELD", `criteria[${i}].version 必须是正整数`);
      def.version = version;
    }
    const statement = optionalText(raw.statement, `criteria[${i}].statement`);
    if (statement !== undefined) def.statement = statement;
    return def;
  });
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
  const executorKind = optionalText(input.executorKind ?? input.executor_kind, "executorKind") ?? "org-internal-team";
  const sourceId = optionalText(input.sourceId ?? input.source_id, "sourceId") ?? `org-supply:${orgId}:${capability}`;
  const commitmentInput = { deliver, refuse, criteria, deadline, atRisk, executorKind, sourceId };
  if (input.createdAt !== undefined && input.createdAt !== null) commitmentInput.createdAt = input.createdAt;
  return { orgId, capability, title, commitmentInput };
}

/** 走承诺市场立契流程：登记承诺到 commitment-ledger，并把供给挂到组织供给履历。 */
export function registerSupplyContract(ledgerInput, historyInput, input, opts = {}) {
  const ledger = normalizeLedger(ledgerInput);
  const history = normalizeSupplyHistory(historyInput);
  const validated = validateSupplyContractInput(input);
  const now = isoTime(opts.now, "now", { fallback: new Date().toISOString() });
  const res = registerCommitment(ledger, validated.commitmentInput, { now });
  const commitment = res.record;
  const supplyId = contentId(SUPPLY_CONTRACT_PREFIX, {
    orgId: validated.orgId,
    capability: validated.capability,
    commitmentId: commitment.id,
  });
  let supplyEntry = history.supplies.find((s) => s && (s.id === supplyId || s.commitmentId === commitment.id));
  let supplyAdded = false;
  if (supplyEntry) {
    if (supplyEntry.orgId !== validated.orgId || supplyEntry.capability !== validated.capability) {
      fail("SUPPLY_CONFLICT", `承诺 ${commitment.id} 已挂在不同组织供给名下`);
    }
  } else {
    supplyEntry = {
      id: supplyId,
      orgId: validated.orgId,
      capability: validated.capability,
      ...(validated.title ? { title: validated.title } : {}),
      commitmentId: commitment.id,
      criteria: Array.isArray(commitment.criteria) ? commitment.criteria.map((c) => ({ ...c })) : [],
      criteriaVersion: { ...(commitment.criteriaVersion ?? {}) },
      deliver: [...commitment.deliver],
      refuse: [...commitment.refuse],
      deadline: commitment.deadline,
      atRisk: commitment.atRisk,
      executorKind: commitment.executorKind,
      sourceId: commitment.sourceId,
      registeredAt: commitment.createdAt,
    };
    supplyAdded = true;
  }
  const nextHistory = supplyAdded ? { ...history, supplies: [...history.supplies, supplyEntry] } : history;
  return {
    ledger: res.ledger,
    history: nextHistory,
    commitment,
    supplyEntry,
    added: res.added,
    duplicate: !res.added,
    supplyAdded,
    ledgerChanged: res.added,
  };
}

/** 登记组织供给的履约：复用承诺登记账的裁决登记，同时计入组织供给履历。 */
export function recordSupplyFulfillment(ledgerInput, historyInput, input, opts = {}) {
  const ledger = normalizeLedger(ledgerInput);
  const history = normalizeSupplyHistory(historyInput);
  if (!isPlainObject(input)) fail("INVALID_FIELD", "履约记录输入必须是对象");
  const commitmentId = nonEmptyText(input.commitmentId ?? input.commitment_id, "commitmentId");
  const supply = history.supplies.find((s) => s && s.commitmentId === commitmentId);
  if (!supply) fail("SUPPLY_NOT_FOUND", `承诺 ${commitmentId} 未登记为组织供给（先走 contract 立契）`);
  if (input.orgId !== undefined && input.orgId !== null) {
    const orgId = nonEmptyText(input.orgId, "orgId");
    if (orgId !== supply.orgId) fail("SUPPLY_NOT_FOUND", `承诺 ${commitmentId} 不属于组织 ${orgId}`);
  }
  const state = typeof input.state === "string" ? input.state.trim() : "";
  if (!["pass", "fail", "undecidable"].includes(state)) {
    fail("INVALID_STATE", `裁决 state 必须是 pass|fail|undecidable：${String(input.state)}`);
  }
  let evidence = [];
  if (input.evidence !== undefined) {
    if (!Array.isArray(input.evidence)) fail("INVALID_FIELD", "evidence 必须是数组");
    evidence = input.evidence;
  }
  if (state !== "undecidable" && evidence.length === 0) {
    fail("EVIDENCE_REQUIRED", "履约记录必须有可核证据 evidence（pass/fail 不得空证）");
  }
  const verdictInput = {
    commitmentId,
    state,
    verdictBy: input.verdictBy ?? input.verdict_by,
    evidence,
  };
  for (const key of ["criterionVersions", "missing", "expiresAt", "decidedAt", "upstreamVersions"]) {
    if (input[key] !== undefined) verdictInput[key] = input[key];
  }
  const res = registerVerdict(ledger, verdictInput, { now: opts.now });
  const verdict = res.record;
  const date = input.date !== undefined ? normalizeDate(input.date, "date") : verdict.decidedAt.slice(0, 10);
  const content = {
    orgId: supply.orgId,
    capability: supply.capability,
    commitmentId,
    verdictId: verdict.id,
    state: verdict.state,
    criterionVersions: { ...verdict.criterionVersions },
    evidence: verdict.evidence,
    missing: verdict.missing ?? [],
    verdictBy: verdict.verdictBy,
    decidedAt: verdict.decidedAt,
    date,
  };
  const id = contentId(SUPPLY_FULFILLMENT_PREFIX, content);
  let fulfillment = history.fulfillments.find((f) => f && f.id === id);
  let fulfillmentAdded = false;
  if (fulfillment) {
    const { standing: _standing, staleReasons: _reasons, ...stored } = fulfillment;
    if (canonicalValue(stored) !== canonicalValue(content)) {
      fail("FULFILLMENT_CONFLICT", `同 id 不同内容，拒绝改写既有履约记录：${id}`);
    }
  } else {
    fulfillment = { id, ...content, standing: "current" };
    fulfillmentAdded = true;
  }
  const nextHistory = fulfillmentAdded
    ? { ...history, fulfillments: [...history.fulfillments, fulfillment] }
    : history;
  return {
    ledger: res.ledger,
    history: nextHistory,
    verdict,
    fulfillment,
    added: res.added,
    duplicate: !res.added,
    verdictAdded: res.added,
    fulfillmentAdded,
    ledgerChanged: res.added,
  };
}

/** 读组织供给履历（可按 orgId/capability 过滤；传 ledger 时按裁决陈旧状态标 standing）。 */
export function readSupplyHistory(historyInput, ledgerInput = null, opts = {}) {
  const history = normalizeSupplyHistory(historyInput);
  const filterOrg = opts.orgId === undefined || opts.orgId === null || opts.orgId === "" ? null : nonEmptyText(opts.orgId, "orgId");
  const filterCap =
    opts.capability === undefined || opts.capability === null || opts.capability === ""
      ? null
      : nonEmptyText(opts.capability, "capability");
  let verdictById = new Map();
  if (ledgerInput !== null && ledgerInput !== undefined) {
    const ledger = normalizeLedger(ledgerInput);
    verdictById = new Map(
      ledger.verdicts.filter((v) => v && typeof v === "object").map((v) => [v.id, v]),
    );
  }
  const match = (item) =>
    (!filterOrg || item.orgId === filterOrg) && (!filterCap || item.capability === filterCap);
  const supplies = history.supplies.filter((s) => s && typeof s === "object" && match(s));
  const commitments = new Set(supplies.map((s) => s.commitmentId));
  const fulfillments = history.fulfillments
    .filter((f) => f && typeof f === "object" && match(f) && commitments.has(f.commitmentId))
    .map((f) => {
      const v = verdictById.get(f.verdictId);
      const standing = v ? (v.stale === true ? "stale" : "current") : f.standing === "stale" ? "stale" : "current";
      const out = { ...f, standing };
      if (v && Array.isArray(v.staleReasons)) out.staleReasons = [...v.staleReasons];
      return out;
    });
  const byState = { pass: 0, fail: 0, undecidable: 0 };
  for (const f of fulfillments) {
    if (byState[f.state] !== undefined) byState[f.state] += 1;
  }
  const stale = fulfillments.filter((f) => f.standing === "stale").length;
  const capabilityMap = new Map();
  for (const s of supplies) {
    const key = `${s.orgId}::${s.capability}`;
    if (!capabilityMap.has(key)) {
      capabilityMap.set(key, {
        orgId: s.orgId,
        capability: s.capability,
        ...(s.title ? { title: s.title } : {}),
        supplyCount: 0,
        fulfillmentCount: 0,
        states: { pass: 0, fail: 0, undecidable: 0 },
      });
    }
    const entry = capabilityMap.get(key);
    entry.supplyCount += 1;
    const own = fulfillments.filter((f) => f.orgId === s.orgId && f.capability === s.capability);
    entry.fulfillmentCount = own.length;
    entry.states = {
      pass: own.filter((f) => f.state === "pass").length,
      fail: own.filter((f) => f.state === "fail").length,
      undecidable: own.filter((f) => f.state === "undecidable").length,
    };
  }
  return {
    schema: SUPPLY_SCHEMA,
    ok: true,
    counts: {
      supplies: supplies.length,
      fulfillments: fulfillments.length,
      pass: byState.pass,
      fail: byState.fail,
      undecidable: byState.undecidable,
      stale,
      current: fulfillments.length - stale,
    },
    supplies: supplies.map((s) => ({ ...s })),
    fulfillments,
    capabilities: [...capabilityMap.values()],
  };
}