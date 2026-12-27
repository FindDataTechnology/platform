// lib/employer-attestation.js —— career us-a-employer-attestation：雇主事实三源核验内核
//
// 故事：agent 查雇主事实（三源+零命中标注）
//   - acc-a-attest-1：合法主体标识 → 工商 / 裁判文书 / 省级工资三源各自返回结果
//     或明确「未查到」；劳动争议按案由+年份列出；薪资 urban_unit / urban_on_post
//     两口径分列。
//   - acc-a-attest-2：某源不可用 → 该源标 unavailable 并给降级路径；不以估算填充。
//
// 纪律（openspec/specs/commitment-market-solution「雇主核验三态」）：
//   - 主体锚只接受统一社会信用代码（18 位 + GB 32100-2015 校验位）或企业法律全称；
//     品牌名（如「腾讯」）拒绝，提示改用统一社会信用代码或企业法律全称。
//   - 每源输出带 source 与 queriedAt；三源状态闭集 ok / empty / unavailable。
//   - 零命中写「检索成功、无命中」/「未查到」，不写成「没有争议」。
//   - 源不可用：status=unavailable + reason + fallback（降级路径），数值/条目留空，
//     不用估算值填充。
//   - 薪资两口径（urban_unit 城镇单位就业人员平均工资 / urban_on_post 在岗职工
//     平均工资）始终分列，不产生合并值。
//
// 本模块纯函数、零 IO；三源由调用方注入 adapters，
// 适配器签名：async ({ anchor, subject, province, year, judgmentQuery }) => 原始结果
//   - 返回对象/数组；零命中返回 [] / { items: [] } / null；
//   - 源不可用返回 { unavailable: true, reason } 或直接抛错。

export const SCHEMA = "employer-attestation/v1";

export const SOURCE_STATUSES = Object.freeze(["ok", "empty", "unavailable"]);

export const CREDIT_CODE_CHARSET = "0123456789ABCDEFGHJKLMNPQRTUWXY";
const CREDIT_CODE_WEIGHTS = Object.freeze([1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28]);

// 企业法律全称必须带法定组织形式后缀；只有品牌名（如「腾讯」）一律拒绝。
const LEGAL_FORM_PATTERN =
  /(有限公司|有限责任公司|股份有限公司|合伙企业|个人独资企业|农民专业合作社|个体工商户|分公司|律师事务所|会计师事务所)/;

const CAUSE_PATTERNS = Object.freeze([
  /劳动争议/,
  /劳动合同纠纷/,
  /追索劳动报酬纠纷/,
  /经济补偿金纠纷/,
  /工伤保险待遇纠纷/,
  /社会保险纠纷/,
  /竞业限制纠纷/,
]);
const LABOR_PATTERN = /劳动|工伤|竞业限制|社会保险/;

export const WAGE_CALIBERS = Object.freeze({
  urban_unit: Object.freeze({ key: "urban_unit", label: "城镇单位就业人员平均工资", unit: "元/年" }),
  urban_on_post: Object.freeze({ key: "urban_on_post", label: "在岗职工平均工资", unit: "元/年" }),
});

export const SOURCE_SPECS = Object.freeze({
  business: Object.freeze({
    key: "business",
    label: "工商",
    source: "fd-find-data-business-mcp/ia35_company_search",
    fallback: Object.freeze([
      "人工核验：国家企业信用信息公示系统（https://www.gsxt.gov.cn）按统一社会信用代码查询",
      '或改用企业法律全称重试：node scripts/employer-attest.mjs attest --subject "<企业法律全称>" --province <省> --json',
    ]),
  }),
  judgments: Object.freeze({
    key: "judgments",
    label: "裁判文书",
    source: "fd-find-data-business-mcp/wenshu_search",
    fallback: Object.freeze([
      "人工核验：中国裁判文书网（https://wenshu.court.gov.cn）按「企业法律全称+劳动争议」检索（关键词间不要加空格）",
      "通道不可用或零命中时不得写成「没有争议」；通道恢复后重跑同一条 attest 命令",
    ]),
  }),
  wages: Object.freeze({
    key: "wages",
    label: "省级工资",
    source: "fd-find-data-business-mcp/province_wage_read",
    fallback: Object.freeze([
      "人工核验：省人社厅官网「企业薪酬调查信息 / 工资指导价位」栏目按年度查阅",
      "缺少省级官方口径时 urban_unit / urban_on_post 保持 null（未查到），不得用估算值或全国数据替代",
    ]),
  }),
});

export const LIMITATIONS = Object.freeze([
  "检索基于标题匹配，不是全量语义检索",
  "语料是存量快照，增量爬取已暂停，覆盖窗口有已知缺口",
  "文书隐名导致假阴性；零命中不能反过来证明没有争议",
]);

export class EmployerAttestationError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "EmployerAttestationError";
    this.code = code;
    Object.assign(this, details);
  }
}

class ShapeError extends Error {}

function textOf(value) {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function pick(obj, keys) {
  if (!obj || typeof obj !== "object") return "";
  for (const key of keys) {
    const value = textOf(obj[key]);
    if (value) return value;
  }
  return "";
}

function listFrom(raw, keys) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  for (const key of keys) {
    if (Array.isArray(raw[key])) return raw[key];
  }
  return null;
}

function countFrom(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  for (const key of ["count", "total", "totalCount", "total_count", "hits"]) {
    const value = raw[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number(value.trim());
  }
  return null;
}

// ── 主体锚（统一社会信用代码 / 企业法律全称） ──────────────────────────────

/** GB 32100-2015 校验位：前 17 位 → 第 18 位字符；非法前 17 位返回 null。 */
export function creditCodeCheckChar(prefix17) {
  const body = String(prefix17 ?? "").trim().toUpperCase();
  if (!/^[0-9A-Z]{17}$/.test(body)) return null;
  let sum = 0;
  for (let i = 0; i < 17; i += 1) {
    const index = CREDIT_CODE_CHARSET.indexOf(body[i]);
    if (index < 0) return null;
    sum += index * CREDIT_CODE_WEIGHTS[i];
  }
  return CREDIT_CODE_CHARSET[(31 - (sum % 31)) % 31];
}

export function validateCreditCode(raw) {
  const code = String(raw ?? "").trim().toUpperCase();
  if (!/^[0-9A-Z]{18}$/.test(code)) {
    return { ok: false, reason: "必须是 18 位统一社会信用代码" };
  }
  for (const ch of code) {
    if (!CREDIT_CODE_CHARSET.includes(ch)) {
      return { ok: false, reason: "含统一社会信用代码不允许的字符（I/O/S/V/Z）" };
    }
  }
  const expected = creditCodeCheckChar(code.slice(0, 17));
  if (!expected || code[17] !== expected) {
    return { ok: false, reason: `校验位不匹配（应为 ${expected ?? "?"}）` };
  }
  return { ok: true, value: code };
}

export function parseAnchor(raw) {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) {
    throw new EmployerAttestationError("ANCHOR_REQUIRED", "缺少主体标识：请提供统一社会信用代码或企业法律全称");
  }
  const compact = value.replace(/\s+/g, "");
  if (/^[0-9A-Za-z]+$/.test(compact)) {
    const checked = validateCreditCode(compact);
    if (checked.ok) return { kind: "credit_code", value: checked.value };
    throw new EmployerAttestationError(
      "ANCHOR_INVALID_CREDIT_CODE",
      `主体标识不合法（统一社会信用代码）：${checked.reason}`,
    );
  }
  if (LEGAL_FORM_PATTERN.test(value) && value.length >= 6) {
    return { kind: "legal_name", value };
  }
  throw new EmployerAttestationError(
    "ANCHOR_BRAND_REJECTED",
    "不接受品牌名：请改用统一社会信用代码或企业法律全称",
  );
}

/** 裁判文书检索式：法律全称 + 劳动争议（关键词间不加空格，空格会假零命中）。 */
export function buildJudgmentQuery(anchorOrSubject) {
  const anchor = typeof anchorOrSubject === "string" ? parseAnchor(anchorOrSubject) : anchorOrSubject;
  if (!anchor || typeof anchor.value !== "string") return "";
  return anchor.kind === "legal_name" ? `${anchor.value}劳动争议` : anchor.value;
}

function resolveClock(now) {
  if (now === undefined || now === null || now === "") return () => new Date().toISOString();
  const ms = typeof now === "number" ? now : Date.parse(String(now));
  if (!Number.isFinite(ms)) {
    throw new EmployerAttestationError("INVALID_NOW", `时间不合法：${String(now)}`);
  }
  const iso = new Date(ms).toISOString();
  return () => iso;
}

function normalizeYear(value) {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1990 || n > 2100) {
    throw new EmployerAttestationError("INVALID_YEAR", `年份不合法：${String(value)}`);
  }
  return n;
}

// ── 源不可用（三源统一外壳 + 各自空数据面） ─────────────────────────────────

function unavailableBusiness(queriedAt, reason) {
  const spec = SOURCE_SPECS.business;
  return {
    status: "unavailable",
    source: spec.source,
    queriedAt,
    label: `通道不可用：${reason}`,
    reason,
    fallback: [...spec.fallback],
    degraded: true,
    hits: 0,
    records: [],
    note: "通道不可用，未检索；不以估算或空结果代替",
  };
}

function unavailableJudgments(queriedAt, reason) {
  const spec = SOURCE_SPECS.judgments;
  return {
    status: "unavailable",
    source: spec.source,
    queriedAt,
    label: `通道不可用：${reason}`,
    reason,
    fallback: [...spec.fallback],
    degraded: true,
    hits: 0,
    records: [],
    laborDisputes: [],
    zeroHit: null,
    note: "通道不可用，未检索；不以估算或空结果代替",
  };
}

function unavailableWages(queriedAt, reason, { province, year }) {
  const spec = SOURCE_SPECS.wages;
  const calibers = {};
  for (const [key, caliber] of Object.entries(WAGE_CALIBERS)) {
    calibers[key] = {
      key,
      label: caliber.label,
      value: null,
      unit: caliber.unit,
      status: "unavailable",
      note: "通道不可用，未取数",
    };
  }
  const fallback = [...spec.fallback];
  if (reason === "province_missing") {
    fallback.unshift(
      "补充省级参数后重跑：node scripts/employer-attest.mjs attest --subject <主体标识> --province <省> --json",
    );
  }
  return {
    status: "unavailable",
    source: spec.source,
    queriedAt,
    label: `通道不可用：${reason}`,
    reason,
    fallback,
    degraded: true,
    province: province || null,
    year: year ?? null,
    calibers,
    note: "通道不可用，未取数；不以估算填充",
  };
}

// ── 工商（ia35_company_search） ─────────────────────────────────────────────

function normalizeBusinessRecord(raw) {
  if (!raw || typeof raw !== "object") return null;
  const record = {
    name: pick(raw, ["name", "companyName", "company_name", "企业名称", "名称"]),
    creditCode: pick(raw, ["creditCode", "credit_code", "unifiedSocialCreditCode", "统一社会信用代码"]),
    legalRepresentative: pick(raw, [
      "legalRepresentative",
      "legal_representative",
      "legalPerson",
      "legalRep",
      "法定代表人",
    ]),
    registrationStatus: pick(raw, [
      "registrationStatus",
      "registration_status",
      "operatingStatus",
      "登记状态",
      "经营状态",
      "status",
    ]),
    registeredCapital: pick(raw, ["registeredCapital", "registered_capital", "注册资本"]),
    foundedAt: pick(raw, ["foundedAt", "founded_at", "establishDate", "establish_date", "成立日期"]),
    registrationAuthority: pick(raw, ["registrationAuthority", "registration_authority", "registrar", "登记机关"]),
    address: pick(raw, ["address", "registeredAddress", "住所", "注册地址"]),
  };
  return Object.values(record).some(Boolean) ? record : null;
}

function emptyBusiness(queriedAt) {
  const spec = SOURCE_SPECS.business;
  return {
    status: "empty",
    source: spec.source,
    queriedAt,
    label: "未查到",
    hits: 0,
    records: [],
    note: "未查到（该主体标识无工商登记记录）",
  };
}

function normalizeBusinessResult(raw, queriedAt) {
  if (raw === null || raw === undefined) return emptyBusiness(queriedAt);
  let items;
  let count = null;
  if (Array.isArray(raw)) {
    items = raw;
  } else if (typeof raw === "object") {
    count = countFrom(raw);
    const list = listFrom(raw, ["records", "rows", "items", "results", "data", "list", "companies"]);
    if (list) items = list;
    else if (Array.isArray(raw.hits)) items = raw.hits;
    else if (normalizeBusinessRecord(raw)) items = [raw];
    else if (count === 0) items = [];
    else throw new ShapeError("工商源返回形状无法识别");
  } else {
    throw new ShapeError("工商源返回形状无法识别");
  }
  const records = [];
  for (const item of items) {
    const record = normalizeBusinessRecord(item);
    if (!record) throw new ShapeError("工商源记录缺少可识别字段");
    records.push(record);
  }
  if (records.length === 0) {
    if (count !== null && count > 0) throw new ShapeError("工商源命中数 > 0 但未返回记录明细");
    return emptyBusiness(queriedAt);
  }
  const spec = SOURCE_SPECS.business;
  return {
    status: "ok",
    source: spec.source,
    queriedAt,
    label: "命中",
    hits: count ?? records.length,
    records,
    note: "工商登记事实以来源返回为准",
  };
}

// ── 裁判文书（wenshu_search） ───────────────────────────────────────────────

function extractCause(rawCause, fallbackText) {
  const cause = textOf(rawCause);
  if (cause) return cause;
  const haystack = String(fallbackText ?? "");
  for (const pattern of CAUSE_PATTERNS) {
    const match = haystack.match(pattern);
    if (match) return match[0];
  }
  return "";
}

function extractYear(yearRaw, ...extraTexts) {
  const candidates = [];
  if (typeof yearRaw === "number") candidates.push(String(yearRaw));
  else if (typeof yearRaw === "string") candidates.push(yearRaw);
  for (const text of extraTexts) {
    if (text) candidates.push(String(text));
  }
  for (const candidate of candidates) {
    const match = candidate.match(/(19|20)\d{2}/);
    if (!match) continue;
    const year = Number(match[0]);
    if (year >= 1900 && year <= 2100) return year;
  }
  return null;
}

function normalizeJudgment(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ShapeError("裁判文书记录不是对象");
  }
  const title = pick(raw, ["title", "name", "docTitle", "doc_title", "标题"]);
  const caseNo = pick(raw, ["caseNo", "case_no", "caseNumber", "case_number", "案号"]);
  const docId = pick(raw, ["docId", "doc_id", "stable_id", "id"]);
  const court = pick(raw, ["court", "courtName", "court_name", "法院"]);
  const decidedAt = pick(raw, [
    "decidedAt",
    "decided_at",
    "judgmentDate",
    "judgment_date",
    "date",
    "publicDate",
    "裁判日期",
  ]);
  const cause = extractCause(pick(raw, ["cause", "causeOfAction", "cause_of_action", "案由"]), title || caseNo);
  const year = extractYear(raw.year ?? raw.judgmentYear ?? raw.judgment_year, decidedAt, caseNo, title);
  if (!title && !caseNo && !docId && !cause) {
    throw new ShapeError("裁判文书记录缺少可识别字段");
  }
  return { caseNo, docId, title, cause, year, court, decidedAt };
}

function groupLaborDisputes(records) {
  const groups = new Map();
  for (const record of records) {
    if (!LABOR_PATTERN.test(`${record.cause} ${record.title}`)) continue;
    const cause = record.cause || "案由未标注";
    const year = record.year ?? null;
    const key = `${cause}::${year ?? "unknown"}`;
    let group = groups.get(key);
    if (!group) {
      group = { cause, year, count: 0, cases: [] };
      groups.set(key, group);
    }
    group.count += 1;
    group.cases.push({
      caseNo: record.caseNo,
      title: record.title,
      court: record.court,
      decidedAt: record.decidedAt,
    });
  }
  return [...groups.values()].sort((a, b) => {
    const ay = a.year ?? -Infinity;
    const by = b.year ?? -Infinity;
    if (ay !== by) return by - ay;
    const causeOrder = String(a.cause).localeCompare(String(b.cause), "zh");
    if (causeOrder !== 0) return causeOrder;
    return b.count - a.count;
  });
}

function normalizeJudgmentsResult(raw, queriedAt) {
  let items;
  let count = null;
  if (raw === null || raw === undefined) {
    items = [];
  } else if (Array.isArray(raw)) {
    items = raw;
  } else if (typeof raw === "object") {
    count = countFrom(raw);
    const list = listFrom(raw, ["items", "cases", "results", "rows", "data", "list", "judgments", "docs"]);
    if (list) items = list;
    else if (Array.isArray(raw.hits)) items = raw.hits;
    else if (count === 0) items = [];
    else if (pick(raw, ["title", "caseNo", "案号"])) items = [raw];
    else throw new ShapeError("裁判文书源返回形状无法识别");
  } else {
    throw new ShapeError("裁判文书源返回形状无法识别");
  }
  const records = items.map(normalizeJudgment);
  const hits = count ?? records.length;
  if (hits > 0 && records.length === 0) {
    throw new ShapeError("裁判文书源命中数 > 0 但未返回条目明细");
  }
  const laborDisputes = groupLaborDisputes(records);
  const zeroHit = laborDisputes.length === 0;
  const spec = SOURCE_SPECS.judgments;
  let status;
  let label;
  let note;
  if (hits === 0 && records.length === 0) {
    status = "empty";
    label = "检索成功、无命中";
    note = "检索成功、无命中（零命中不能反过来证明没有争议）";
  } else if (zeroHit) {
    status = "ok";
    label = "检索成功、无劳动争议命中";
    note = "检索成功、无劳动争议命中（零命中不能反过来证明没有争议）";
  } else {
    status = "ok";
    label = "命中";
    note = "劳动争议按案由+年份列出；检索基于标题匹配，不是全量语义检索";
  }
  return {
    status,
    source: spec.source,
    queriedAt,
    label,
    hits,
    zeroHit,
    note,
    laborDisputes,
    records,
  };
}

// ── 省级工资（province_wage_read）：两口径分列，不合并 ──────────────────────

function toWageNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const cleaned = value
      .trim()
      .replace(/[,，\s]/g, "")
      .replace(/元.*$/, "");
    if (/^-?\d+(\.\d+)?$/.test(cleaned)) {
      const n = Number(cleaned);
      return Number.isFinite(n) ? n : null;
    }
  }
  return null;
}

function wageFromRecord(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) return null;
  const layers = [record];
  for (const key of ["calibers", "wage", "values"]) {
    if (record[key] && typeof record[key] === "object" && !Array.isArray(record[key])) layers.push(record[key]);
  }
  let hasKey = false;
  const out = { urban_unit: null, urban_on_post: null };
  for (const layer of layers) {
    for (const key of Object.keys(WAGE_CALIBERS)) {
      if (!Object.hasOwn(layer, key)) continue;
      hasKey = true;
      let value = layer[key];
      if (value && typeof value === "object" && !Array.isArray(value)) value = value.value;
      const n = toWageNumber(value);
      if (n !== null && out[key] === null) out[key] = n;
    }
  }
  if (hasKey) return out;
  const caliber = pick(record, ["caliber", "key", "indicator", "口径"]);
  if (caliber && WAGE_CALIBERS[caliber]) {
    const row = { urban_unit: null, urban_on_post: null };
    row[caliber] = toWageNumber(record.value ?? record.amount ?? record.数值);
    return row;
  }
  return null;
}

function hasKnownWageShape(raw) {
  if (Array.isArray(raw)) return true;
  if (!raw || typeof raw !== "object") return false;
  if (listFrom(raw, ["records", "rows", "items", "data", "list", "results"])) return true;
  for (const key of Object.keys(WAGE_CALIBERS)) {
    if (Object.hasOwn(raw, key)) return true;
  }
  for (const key of ["calibers", "wage", "values"]) {
    if (raw[key] && typeof raw[key] === "object") return true;
  }
  if (pick(raw, ["caliber", "key", "indicator", "口径"])) return true;
  return ["empty", "not_found", "no_data"].includes(String(raw.status ?? raw.state ?? ""));
}

function buildWagesOutcome(values, queriedAt, { province, year }) {
  const calibers = {};
  for (const [key, caliber] of Object.entries(WAGE_CALIBERS)) {
    const value = values ? values[key] : null;
    calibers[key] =
      value === null
        ? {
            key,
            label: caliber.label,
            value: null,
            unit: caliber.unit,
            status: "not_found",
            note: "未查到",
          }
        : { key, label: caliber.label, value, unit: caliber.unit, status: "ok" };
  }
  const missing = Object.keys(calibers).filter((key) => calibers[key].status !== "ok");
  const any = missing.length < Object.keys(calibers).length;
  const spec = SOURCE_SPECS.wages;
  return {
    status: any ? "ok" : "empty",
    source: spec.source,
    queriedAt,
    label: any ? "命中" : "未查到",
    province: province || null,
    year: year ?? null,
    calibers,
    note: any
      ? missing.length
        ? `${missing.join(" / ")} 未查到（保持 null，不以估算填充）`
        : "两口径分列，不合并"
      : "未查到（两口径保持 null，不以估算填充）",
  };
}

function normalizeProvinceName(value) {
  return textOf(value)
    .replace(/\s+/g, "")
    .replace(/(壮族自治区|回族自治区|维吾尔自治区|自治区|特别行政区|省|市)$/u, "");
}

function normalizeWagesResult(raw, queriedAt, { province, year }) {
  if (raw === null || raw === undefined) return buildWagesOutcome(null, queriedAt, { province, year });
  if (!hasKnownWageShape(raw)) throw new ShapeError("省级工资源返回形状无法识别");
  let rows;
  if (Array.isArray(raw)) rows = raw;
  else {
    const list = listFrom(raw, ["records", "rows", "items", "data", "list", "results"]);
    rows = list ?? [raw];
  }
  const matches = rows.filter((row) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return false;
    const rowProvince = pick(row, ["province", "省", "省份", "region", "地区"]);
    if (rowProvince && province && normalizeProvinceName(rowProvince) !== normalizeProvinceName(province)) {
      return false;
    }
    const rowYearRaw = row.year ?? row.年度 ?? row.period;
    if (year && rowYearRaw !== undefined && rowYearRaw !== null && String(rowYearRaw).trim() !== "") {
      const match = String(rowYearRaw).match(/(19|20)\d{2}/);
      if (match && Number(match[0]) !== year) return false;
    }
    return true;
  });
  let recognized = false;
  const values = { urban_unit: null, urban_on_post: null };
  for (const row of matches) {
    const found = wageFromRecord(row);
    if (!found) continue;
    recognized = true;
    for (const key of Object.keys(WAGE_CALIBERS)) {
      if (values[key] === null && found[key] !== null) values[key] = found[key];
    }
  }
  if (!recognized) return buildWagesOutcome(null, queriedAt, { province, year });
  return buildWagesOutcome(values, queriedAt, { province, year });
}

// ── 三源编排 ───────────────────────────────────────────────────────────────

async function invokeAdapter(adapter, context) {
  if (typeof adapter !== "function") {
    return { unavailable: true, reason: "adapter_not_configured" };
  }
  try {
    const raw = await adapter(context);
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      if (raw.unavailable === true || raw.available === false) {
        const reason = textOf(raw.reason) || textOf(raw.error) || "source_unavailable";
        return { unavailable: true, reason };
      }
      if (raw.ok === false && (raw.reason || raw.error)) {
        const errorText =
          typeof raw.error === "string" ? raw.error : textOf(raw.error?.message) || textOf(raw.reason);
        return { unavailable: true, reason: textOf(raw.reason) || errorText || "source_error" };
      }
    }
    return { raw };
  } catch (err) {
    const reason = textOf(err?.message) || textOf(err) || "source_error";
    return { unavailable: true, reason };
  }
}

function shapeFailure(kind, queriedAt, err) {
  const reason =
    err instanceof ShapeError
      ? `shape_unrecognized: ${err.message}`
      : `normalize_failed: ${textOf(err?.message) || String(err)}`;
  if (kind === "business") return unavailableBusiness(queriedAt, reason);
  if (kind === "judgments") return unavailableJudgments(queriedAt, reason);
  return unavailableWages(queriedAt, reason, { province: null, year: null });
}

/**
 * 执行一次雇主事实三源核验。
 * @param {{ subject?: string, anchor?: string, province?: string, year?: number|string, now?: string }} input
 * @param {{ adapters?: object, now?: string|number }} options
 */
export async function attestEmployer(input = {}, options = {}) {
  const sourceInput = typeof input === "string" ? { subject: input } : input && typeof input === "object" ? input : {};
  const anchor = parseAnchor(sourceInput.subject ?? sourceInput.anchor);
  const province = textOf(sourceInput.province);
  const requestedYear = normalizeYear(sourceInput.year);
  const clock = resolveClock(options.now ?? sourceInput.now);
  const queriedAtTop = clock();
  const year = requestedYear ?? Number(queriedAtTop.slice(0, 4));
  const adapters = options.adapters && typeof options.adapters === "object" ? options.adapters : {};
  const context = {
    anchor,
    subject: anchor.value,
    province,
    year,
    judgmentQuery: buildJudgmentQuery(anchor),
  };

  const sources = {};
  for (const kind of ["business", "judgments", "wages"]) {
    const queriedAt = clock();
    if (kind === "wages" && !province) {
      sources.wages = unavailableWages(queriedAt, "province_missing", { province: null, year });
      continue;
    }
    const outcome = await invokeAdapter(adapters[kind], context);
    if (outcome.unavailable) {
      if (kind === "business") sources.business = unavailableBusiness(queriedAt, outcome.reason);
      else if (kind === "judgments") sources.judgments = unavailableJudgments(queriedAt, outcome.reason);
      else sources.wages = unavailableWages(queriedAt, outcome.reason, { province, year });
      continue;
    }
    try {
      if (kind === "business") sources.business = normalizeBusinessResult(outcome.raw, queriedAt);
      else if (kind === "judgments") sources.judgments = normalizeJudgmentsResult(outcome.raw, queriedAt);
      else sources.wages = normalizeWagesResult(outcome.raw, queriedAt, { province, year });
    } catch (err) {
      const failed = shapeFailure(kind, queriedAt, err);
      if (kind === "wages") {
        failed.province = province || null;
        failed.year = year ?? null;
      }
      sources[kind] = failed;
    }
  }

  const unavailable = ["business", "judgments", "wages"].filter((key) => sources[key].status === "unavailable");
  return {
    schema: SCHEMA,
    ok: true,
    anchor,
    subject: anchor.value,
    province: province || null,
    year,
    queriedAt: queriedAtTop,
    degraded: unavailable.length > 0,
    unavailable,
    sources,
    limitations: [...LIMITATIONS],
    zeroHitDiscipline: "零命中只写「检索成功、无命中」，不能反过来证明没有争议",
  };
}