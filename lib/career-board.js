// lib/career-board.js —— career us-a-board-refresh：两通道数据合并 → 单文件看板
//
// 传统通道（BOSS 兼容导出：search / chats / applied）与承诺通道（承诺登记账：
// commitments）各读各的本地 JSON，计数、来源、记录分开保留，再渲染成一个
// 自包含（无外部资源）的 HTML。看板上的每个 KPI 都标 data-kpi="<channel>.<key>"，
// 数值只从同一份 report 取——CLI --json 输出与 HTML 数字逐项同源。
//
// 纪律：
//   - 无数据 = 空态：所有计数为 0，页面注明数据时间（刷新时间），不造数；
//   - 文件缺失 ≠ 错误（空态）；文件存在但读不出/形状不认识 → fail-closed 报错；
//   - 两个通道各自标注来源，记录不跨通道混排；
//   - 仅本地读写：不联网、不写台账。
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export const SCHEMA = "career-board/v1";

export const CHANNELS = Object.freeze({
  traditional: {
    channel: "traditional",
    label: "传统通道",
    source: "BOSS 兼容导出（boss search / chat / applied）",
  },
  commitment: {
    channel: "commitment",
    label: "承诺通道",
    source: "承诺登记账（commitments.json）",
  },
});

export const DATASET_SPECS = Object.freeze([
  {
    key: "search",
    channel: "traditional",
    label: "搜索",
    file: "search.json",
    aliases: ["search.json", "searches.json"],
    source: "boss search --json",
  },
  {
    key: "chats",
    channel: "traditional",
    label: "会话",
    file: "chats.json",
    aliases: ["chats.json", "chat.json", "conversations.json"],
    source: "boss chat --json",
  },
  {
    key: "applied",
    channel: "traditional",
    label: "投递",
    file: "applied.json",
    aliases: ["applied.json", "applications.json"],
    source: "boss applied --json",
  },
  {
    key: "commitments",
    channel: "commitment",
    label: "承诺",
    file: "commitments.json",
    aliases: ["commitments.json", "commitment.json"],
    source: "承诺登记账（commitments.json）",
  },
]);

const ARRAY_KEYS = Object.freeze({
  search: ["jobs", "items", "results", "data", "list", "jobList"],
  chats: ["chats", "conversations", "items", "data", "list"],
  applied: ["applied", "applications", "items", "data", "list"],
  commitments: ["commitments", "items", "data", "list"],
});

const WRAPPER_TIME_KEYS = [
  "generatedAt",
  "fetchedAt",
  "fetched_at",
  "updatedAt",
  "updated_at",
  "at",
  "date",
  "time",
];

const VERDICT_PASS = new Set(["pass", "passed", "approve", "approved", "accept", "accepted"]);
const VERDICT_FAIL = new Set(["fail", "failed", "reject", "rejected", "deny", "denied"]);
const VERDICT_UNDECIDED = new Set(["undecided", "undetermined", "unknown", "missing"]);

export class CareerBoardError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "CareerBoardError";
    this.code = code;
    Object.assign(this, details);
  }
}

function fail(code, message, details = {}) {
  throw new CareerBoardError(code, message, details);
}

export function asText(value) {
  if (value == null) return "";
  if (Array.isArray(value)) {
    return value
      .map(asText)
      .filter(Boolean)
      .join(" / ");
  }
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function pick(obj, keys) {
  if (!obj || typeof obj !== "object") return "";
  for (const key of keys) {
    const text = asText(obj[key]);
    if (text) return text;
  }
  return "";
}

function isoOf(value) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  const ms = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(ms)) return "";
  return new Date(ms).toISOString();
}

function pickTime(obj, keys) {
  if (!obj || typeof obj !== "object") return "";
  for (const key of keys) {
    const iso = isoOf(obj[key]);
    if (iso) return iso;
  }
  return "";
}

function looksLikeSingleRecord(raw, key) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const markers = {
    search: ["jobName", "brandName", "securityId", "title"],
    chats: ["lastFrom", "lastMsg", "bossName", "conversationId"],
    applied: ["status", "appliedAt", "date"],
    commitments: ["id", "commitmentId", "deliver", "verdict", "deadline"],
  };
  return (markers[key] ?? []).some((m) => m in raw);
}

/** 把导出 JSON 归一成「记录数组 + 包装时间戳时间」。形状不认识就 fail-closed。 */
export function extractRecords(raw, key) {
  if (raw == null) return { rows: [], times: [] };
  if (Array.isArray(raw)) return { rows: raw, times: [] };
  if (typeof raw !== "object") {
    fail("CAREER_BOARD_DATA_INVALID", `${key} 数据不是数组也不是对象`);
  }
  const times = [];
  for (const k of WRAPPER_TIME_KEYS) {
    const iso = isoOf(raw[k]);
    if (iso) times.push(iso);
  }
  for (const k of ARRAY_KEYS[key] ?? []) {
    if (Array.isArray(raw[k])) return { rows: raw[k], times };
  }
  if (raw.data && typeof raw.data === "object" && !Array.isArray(raw.data)) {
    for (const k of ARRAY_KEYS[key] ?? []) {
      if (Array.isArray(raw.data[k])) return { rows: raw.data[k], times };
    }
  }
  if (looksLikeSingleRecord(raw, key)) return { rows: [raw], times };
  if (Object.keys(raw).length === 0) return { rows: [], times };
  fail("CAREER_BOARD_DATA_INVALID", `${key} 数据没有可识别的记录列表（${key}.json）`);
}

export function normalizeSearchRecord(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  return {
    title: pick(r, ["jobName", "title", "name"]) || "（未命名岗位）",
    company: pick(r, ["brandName", "company", "companyName"]),
    salary: pick(r, ["jobSalary", "salary", "salary_text"]) || "未标",
    location: pick(r, ["cityName", "location", "unifyLocationDetail"]),
    securityId: pick(r, ["securityId", "security_id"]),
    at: pickTime(r, ["fetched_at", "fetchedAt", "at", "date", "updatedAt"]),
  };
}

export function normalizeChatRecord(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  return {
    name: pick(r, ["name", "bossName", "hrName"]),
    company: pick(r, ["company", "brandName"]),
    job: pick(r, ["job", "jobName", "title"]),
    lastFrom: pick(r, ["lastFrom", "last_from", "from"]),
    lastMsg: pick(r, ["lastMsg", "last_msg", "lastMessage"]),
    at: pickTime(r, ["lastAt", "last_at", "lastMsgTime", "time", "at"]),
  };
}

export function normalizeAppliedRecord(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  return {
    company: pick(r, ["company", "brandName"]),
    job: pick(r, ["job", "jobName", "title"]),
    status: pick(r, ["status", "state"]),
    at: pickTime(r, ["date", "appliedAt", "applyTime", "at"]),
  };
}

function verdictStrings(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const candidates = [];
  const push = (v) => {
    if (v == null) return;
    if (typeof v === "string") {
      candidates.push(v.trim().toLowerCase());
    } else if (typeof v === "object") {
      for (const k of ["state", "verdict", "result", "value", "status"]) {
        if (typeof v[k] === "string") candidates.push(v[k].trim().toLowerCase());
      }
    }
  };
  for (const k of ["verdict", "verdictState", "verdict_state", "result", "decision", "state", "status"]) {
    push(r[k]);
  }
  return candidates.filter(Boolean);
}

export function commitmentVerdictKey(raw) {
  const candidates = verdictStrings(raw);
  for (const c of candidates) {
    if (VERDICT_PASS.has(c)) return "pass";
  }
  for (const c of candidates) {
    if (VERDICT_FAIL.has(c)) return "fail";
  }
  for (const c of candidates) {
    if (VERDICT_UNDECIDED.has(c)) return "undecided";
  }
  return "pending";
}

export function commitmentIsStale(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  if (r.stale === true || r.stale === "true") return true;
  if (typeof r.stale === "string" && r.stale.trim().toLowerCase() === "stale") return true;
  return verdictStrings(r).includes("stale");
}

export function normalizeCommitmentRecord(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const atRiskRaw = r.atRisk ?? r.at_risk ?? r.liability?.atRisk ?? r.liability?.at_risk;
  const atRisk =
    typeof atRiskRaw === "number" && Number.isFinite(atRiskRaw)
      ? atRiskRaw
      : typeof atRiskRaw === "string" && atRiskRaw.trim() !== "" && Number.isFinite(Number(atRiskRaw))
        ? Number(atRiskRaw)
        : null;
  return {
    id: pick(r, ["id", "commitmentId", "commitment_id"]),
    title: pick(r, ["title", "deliver", "subject", "job", "summary"]) || "（未命名承诺）",
    counterparty: pick(r, ["counterparty", "employer", "company", "recruiter", "party"]),
    state: pick(r, ["state", "status"]),
    verdict: commitmentVerdictKey(r),
    stale: commitmentIsStale(r),
    deadline: pick(r, ["deadline", "dueDate", "due", "expiresAt"]),
    atRisk,
    at: pickTime(r, ["updatedAt", "at", "date", "createdAt", "decidedAt"]),
  };
}

const NORMALIZERS = Object.freeze({
  search: normalizeSearchRecord,
  chats: normalizeChatRecord,
  applied: normalizeAppliedRecord,
  commitments: normalizeCommitmentRecord,
});

/** 读 data dir 下的四类导出文件；缺失记 missing，坏 JSON fail-closed。 */
export function readCareerPayloads(dataDir) {
  const root = path.resolve(String(dataDir ?? ""));
  const payloads = {};
  for (const spec of DATASET_SPECS) {
    let found = null;
    for (const name of spec.aliases) {
      const p = path.join(root, name);
      if (existsSync(p)) {
        found = { file: name, path: p };
        break;
      }
    }
    if (!found) {
      payloads[spec.key] = { file: spec.file, status: "missing", raw: null };
      continue;
    }
    let raw;
    try {
      raw = JSON.parse(readFileSync(found.path, "utf8"));
    } catch (err) {
      fail("CAREER_BOARD_DATA_INVALID", `${found.file} 不是合法 JSON：${err?.message ?? err}`, {
        file: found.file,
      });
    }
    payloads[spec.key] = { file: found.file, status: "ok", raw };
  }
  return payloads;
}

function publicChannel(channel) {
  return {
    channel: channel.channel,
    label: channel.label,
    source: channel.source,
    counts: { ...channel.counts },
    datasets: channel.datasets.map((d) => ({ ...d })),
  };
}

/** 只保留可打印摘要（不含会话原文/记录正文），供 --json 输出。 */
export function publicReport(report) {
  return {
    schema: report.schema,
    ok: true,
    empty: report.empty,
    generatedAt: report.generatedAt,
    dataTime: report.dataTime,
    dataTimeSource: report.dataTimeSource,
    dataDir: report.dataDir,
    channels: {
      traditional: publicChannel(report.channels.traditional),
      commitment: publicChannel(report.channels.commitment),
    },
    totals: { ...report.totals },
  };
}

/** 纯组合：payloads → report（计数/来源/记录分开）。 */
export function composeReport({ dataDir = null, payloads = {}, generatedAt = new Date().toISOString() } = {}) {
  const atIso = isoOf(generatedAt);
  if (!atIso) fail("CAREER_BOARD_BAD_NOW", `generatedAt / --now 不是合法时间：${String(generatedAt)}`);

  const traditional = {
    ...CHANNELS.traditional,
    datasets: [],
    counts: { search: 0, chats: 0, applied: 0 },
    records: { search: [], chats: [], applied: [] },
  };
  const commitment = {
    ...CHANNELS.commitment,
    datasets: [],
    counts: { commitments: 0, pass: 0, fail: 0, undecided: 0, pending: 0, stale: 0 },
    records: [],
  };
  let maxMs = Number.NEGATIVE_INFINITY;
  const addTime = (iso) => {
    if (!iso) return;
    const ms = Date.parse(iso);
    if (Number.isFinite(ms)) maxMs = Math.max(maxMs, ms);
  };

  for (const spec of DATASET_SPECS) {
    const entry = payloads[spec.key] ?? { file: spec.file, status: "missing", raw: null };
    let rows = [];
    let times = [];
    if (entry.raw != null) {
      try {
        const extracted = extractRecords(entry.raw, spec.key);
        rows = extracted.rows;
        times = extracted.times;
      } catch (err) {
        if (err instanceof CareerBoardError) {
          fail(err.code, `${entry.file}: ${err.message}`, { file: entry.file });
        }
        throw err;
      }
    }
    for (const t of times) addTime(t);
    const normalize = NORMALIZERS[spec.key];
    const records = rows.map((raw) => normalize(raw));
    for (const rec of records) addTime(rec.at);
    const dataset = {
      key: spec.key,
      channel: spec.channel,
      label: spec.label,
      file: entry.file,
      source: spec.source,
      status: entry.status === "ok" ? "ok" : "missing",
      count: records.length,
    };
    if (spec.channel === "traditional") {
      traditional.datasets.push(dataset);
      traditional.counts[spec.key] = records.length;
      traditional.records[spec.key] = records;
    } else {
      commitment.datasets.push(dataset);
      commitment.records = records;
      commitment.counts.commitments = records.length;
      for (const rec of records) {
        commitment.counts[rec.verdict] += 1;
        if (rec.stale) commitment.counts.stale += 1;
      }
    }
  }

  const totals = {
    search: traditional.counts.search,
    chats: traditional.counts.chats,
    applied: traditional.counts.applied,
    commitments: commitment.counts.commitments,
    all: 0,
  };
  totals.all = totals.search + totals.chats + totals.applied + totals.commitments;
  const hasRecordTime = Number.isFinite(maxMs);
  const dataTime = hasRecordTime ? new Date(maxMs).toISOString() : atIso;
  return {
    schema: SCHEMA,
    ok: true,
    empty: totals.all === 0,
    generatedAt: atIso,
    dataTime,
    dataTimeSource: hasRecordTime ? "records" : "refresh",
    dataDir: dataDir ? path.resolve(String(dataDir)) : null,
    channels: { traditional, commitment },
    totals,
  };
}

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function embedJson(value) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function kpiHtml(key, value, label) {
  return `<div class="kpi"><span class="n" data-kpi="${esc(key)}">${Number(value)}</span><span class="l">${esc(label)}</span></div>`;
}

function tableHtml(headers, rows, emptyText) {
  const head = headers.map((h) => `<th>${esc(h)}</th>`).join("");
  const body = rows.length
    ? rows.join("")
    : `<tr><td class="empty" colspan="${headers.length}">${esc(emptyText)}</td></tr>`;
  return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

function traditionalSection(ch) {
  const searchRows = ch.records.search.map(
    (r) =>
      `<tr data-channel="traditional" data-kind="search"><td>${esc(r.title)}</td><td>${esc(r.company)}</td><td>${esc(r.salary)}</td><td>${esc(r.location)}</td></tr>`,
  );
  const chatRows = ch.records.chats.map(
    (r) =>
      `<tr data-channel="traditional" data-kind="chats"><td>${esc(r.name)}</td><td>${esc(r.company)}</td><td>${esc(r.job)}</td><td>${esc(r.lastMsg)}</td><td>${esc(r.at)}</td></tr>`,
  );
  const appliedRows = ch.records.applied.map(
    (r) =>
      `<tr data-channel="traditional" data-kind="applied"><td>${esc(r.company)}</td><td>${esc(r.job)}</td><td>${esc(r.status)}</td><td>${esc(r.at)}</td></tr>`,
  );
  const datasets = ch.datasets
    .map(
      (d) =>
        `<span class="dataset" data-dataset="${esc(d.key)}" data-file="${esc(d.file)}" data-source="${esc(d.source)}" data-status="${esc(d.status)}" data-count="${Number(d.count)}">${esc(d.label)}：${esc(d.source)} · ${esc(d.file)}（${Number(d.count)} 条）</span>`,
    )
    .join(" ");
  return `<section class="channel" data-channel="traditional" data-source="${esc(ch.source)}">
  <h2>${esc(ch.label)} <span class="source">来源：${esc(ch.source)}</span></h2>
  <div class="datasets">${datasets}</div>
  <div class="kpis">
    ${kpiHtml("traditional.search", ch.counts.search, "搜索记录")}
    ${kpiHtml("traditional.chats", ch.counts.chats, "会话")}
    ${kpiHtml("traditional.applied", ch.counts.applied, "投递")}
  </div>
  <h3>搜索 <span class="kind-source">来源：boss search --json · ${esc(ch.datasets.find((d) => d.key === "search")?.file ?? "search.json")}</span></h3>
  ${tableHtml(["岗位", "公司", "薪资", "地点"], searchRows, "暂无搜索数据")}
  <h3>会话 <span class="kind-source">来源：boss chat --json · ${esc(ch.datasets.find((d) => d.key === "chats")?.file ?? "chats.json")}</span></h3>
  ${tableHtml(["对象", "公司", "岗位", "最近消息", "时间"], chatRows, "暂无会话数据")}
  <h3>投递 <span class="kind-source">来源：boss applied --json · ${esc(ch.datasets.find((d) => d.key === "applied")?.file ?? "applied.json")}</span></h3>
  ${tableHtml(["公司", "岗位", "状态", "时间"], appliedRows, "暂无投递数据")}
</section>`;
}

function commitmentSection(ch) {
  const rows = ch.records.map((r) => {
    const verdictLabel = {
      pass: "通过",
      fail: "驳回",
      undecided: "无法判定",
      pending: "待裁决",
    }[r.verdict];
    return `<tr data-channel="commitment" data-kind="commitments"><td>${esc(r.id)}</td><td>${esc(r.title)}</td><td>${esc(r.counterparty)}</td><td>${esc(r.state)}</td><td>${esc(verdictLabel)}</td><td>${r.stale ? "是" : "否"}</td><td>${esc(r.deadline)}</td></tr>`;
  });
  const datasets = ch.datasets
    .map(
      (d) =>
        `<span class="dataset" data-dataset="${esc(d.key)}" data-file="${esc(d.file)}" data-source="${esc(d.source)}" data-status="${esc(d.status)}" data-count="${Number(d.count)}">${esc(d.label)}：${esc(d.source)} · ${esc(d.file)}（${Number(d.count)} 条）</span>`,
    )
    .join(" ");
  return `<section class="channel" data-channel="commitment" data-source="${esc(ch.source)}">
  <h2>${esc(ch.label)} <span class="source">来源：${esc(ch.source)}</span></h2>
  <div class="datasets">${datasets}</div>
  <div class="kpis">
    ${kpiHtml("commitment.commitments", ch.counts.commitments, "承诺总数")}
    ${kpiHtml("commitment.pass", ch.counts.pass, "裁决通过")}
    ${kpiHtml("commitment.fail", ch.counts.fail, "裁决驳回")}
    ${kpiHtml("commitment.undecided", ch.counts.undecided, "无法判定")}
    ${kpiHtml("commitment.pending", ch.counts.pending, "待裁决")}
    ${kpiHtml("commitment.stale", ch.counts.stale, "已标陈旧")}
  </div>
  <h3>承诺 <span class="kind-source">来源：${esc(ch.source)}</span></h3>
  ${tableHtml(["编号", "承诺事项", "对方", "状态", "裁决", "陈旧", "期限"], rows, "暂无承诺数据")}
</section>`;
}

/** 报告 → 单文件 HTML（CSS 内联、零外部资源、数据 JSON 内嵌）。 */
export function renderCareerBoardHtml(report) {
  const timeNote =
    report.dataTimeSource === "records" ? "取最新记录时间" : "无本地记录，取刷新时间";
  const emptyBanner = report.empty
    ? `<div class="empty-state" data-empty-state="true">暂无本地数据：搜索 / 会话 / 投递 / 承诺均为空。数据时间为本次刷新时间，未生成任何推测数字。</div>`
    : "";
  const embedded = {
    schema: report.schema,
    generatedAt: report.generatedAt,
    dataTime: report.dataTime,
    dataTimeSource: report.dataTimeSource,
    empty: report.empty,
    channels: report.channels,
    totals: report.totals,
  };
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>求职进展看板（两通道）</title>
<style>
  :root { --bg:#faf9f7; --card:#fff; --ink:#1a1a1a; --mute:#6b6b6b; --line:#e8e5e0;
          --green:#2e7d4f; --amber:#b3760a; --red:#b3372f; --blue:#2c5f8a; }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#141413; --card:#1e1d1b; --ink:#eee; --mute:#a0a0a0; --line:#333;
            --green:#6fbf8f; --amber:#e0a53a; --red:#e07a72; --blue:#7ab0d8; }
  }
  * { box-sizing:border-box }
  body { margin:0; padding:24px; background:var(--bg); color:var(--ink);
         font:14px/1.6 -apple-system,"PingFang SC","Noto Sans CJK SC",sans-serif }
  h1 { font-size:20px; margin:0 0 4px }
  h2 { font-size:16px; margin:22px 0 8px }
  h2 .source { font-size:12px; font-weight:400; color:var(--mute); margin-left:8px }
  h3 { font-size:13px; margin:16px 0 6px; color:var(--mute); font-weight:500 }
  h3 .kind-source { font-weight:400 }
  .meta { color:var(--mute); font-size:12px; margin-bottom:8px }
  .empty-state { border:1px dashed var(--line); border-radius:10px; padding:14px 16px;
                  color:var(--mute); background:var(--card); margin:12px 0 }
  section.channel { background:var(--card); border:1px solid var(--line); border-radius:12px;
                    padding:16px 18px; margin:16px 0 }
  .datasets { display:flex; flex-wrap:wrap; gap:6px 12px; font-size:12px; color:var(--mute); margin-bottom:8px }
  .dataset { white-space:nowrap }
  .kpis { display:grid; grid-template-columns:repeat(auto-fit,minmax(120px,1fr)); gap:10px; margin:10px 0 14px }
  .kpi { border:1px solid var(--line); border-radius:10px; padding:10px 12px }
  .kpi .n { display:block; font-size:24px; font-weight:600 }
  .kpi .l { display:block; color:var(--mute); font-size:12px }
  table { width:100%; border-collapse:collapse; margin-bottom:8px }
  th,td { text-align:left; padding:7px 10px; border-bottom:1px solid var(--line); vertical-align:top }
  th { font-size:12px; color:var(--mute); font-weight:500 }
  tr:last-child td { border-bottom:none }
  .empty { color:var(--mute); padding:12px; text-align:center }
  .hint { color:var(--mute); font-size:12px; margin-top:16px }
</style>
</head>
<body>
<h1>求职进展看板</h1>
<div class="meta" data-role="data-time" data-generated-at="${esc(report.generatedAt)}" data-data-time="${esc(report.dataTime)}" data-time-source="${esc(report.dataTimeSource)}">数据时间：<time datetime="${esc(report.dataTime)}">${esc(report.dataTime)}</time>（${timeNote}；刷新于 ${esc(report.generatedAt)}）</div>
${emptyBanner}
<div class="kpis">
  ${kpiHtml("total.all", report.totals.all, "全部记录")}
</div>
${traditionalSection(report.channels.traditional)}
${commitmentSection(report.channels.commitment)}
<div class="hint">数据来源：本地文件（传统通道：boss search/chat/applied；承诺通道：承诺登记账）。看板为单文件静态页，不含外部资源；仅保存在本机，写操作不经过看板。</div>
<script id="career-board-data" type="application/json">${embedJson(embedded)}</script>
</body>
</html>
`;
}

/** 主入口：读数据（或传 payloads）→ report + JSON 摘要 + HTML。 */
export function buildCareerBoard({ dataDir = null, payloads = null, now = new Date() } = {}) {
  const at = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(at.getTime())) {
    fail("CAREER_BOARD_BAD_NOW", `--now / now 不是合法时间：${String(now)}`);
  }
  const generatedAt = at.toISOString();
  const loaded = payloads ?? readCareerPayloads(dataDir);
  const report = composeReport({ dataDir, payloads: loaded, generatedAt });
  const html = renderCareerBoardHtml(report);
  return { report, json: publicReport(report), html };
}

export const __test = Object.freeze({
  asText,
  extractRecords,
  publicReport,
});