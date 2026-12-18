#!/usr/bin/env node
// probe-morning-brief — 晨报舰队的验收探针（四态退出码）。
//
// 判的就是对外宣传的那句话：「早上打开就已经是：昨天的日报写好了，异常数据标红了，
// 十份合同初稿等你点头」——四类真判据，任何一类不达都点名到岗/到产物：
//   ① 三产出岗（brief-daily / anomaly-watch / contract-draft）在最近窗口内各有
//      report_status 记录，且声明 KPI 槽位 > 0；
//   ② 三类产物（日报/异常/合同初稿）在 wire-build 读面可查，处于 draft、
//      source_ref 三元组完整、status_history 无 published（"等你点头"= 没直发）；
//   ③ 主编晨报页存在，且正文关键数字与三岗最近报数逐项一致；
//   ④ decisions 面有 ≥1 条该舰队来源的待拍板项（"等你点头"的另一半）。
//
// 退出码：0 = pass（四类全达）；1 = fail（点名哪条判据/哪一岗/哪个数字，含真实取值）；
//         2 = undetermined（API 不可达/鉴权失败/wire-build 读面不可达——判不出 MUST NOT 退化成 pass）。
//
// 用法：
//   node scripts/probe-morning-brief.mjs --fleet <fleetId> --api <base> --token <tok> [--json]
//   node scripts/probe-morning-brief.mjs --from-env           # 读 MORNING_BRIEF_API/TOKEN/FLEET
//   node scripts/probe-morning-brief.mjs --selftest            # 判据层红/绿自证（不触网）
// 可选：--artifacts <file|url> 注入 wire-build 产物清单（缺省走 wire-build MCP 的
//       wire_artifact_list 读面，URL 取 WIRE_MCP_URL，token 取 --wire-token/WIRE_MCP_TOKEN/--token）。
// 环境变量：MORNING_BRIEF_API / MORNING_BRIEF_TOKEN / MORNING_BRIEF_FLEET / MORNING_BRIEF_ARTIFACTS
//
// 判据纪律：本探针只读不写；每个数字打印真实取值；取不到的数据按 undetermined 处理，
// 不按 0 处理（0 是「岗报了 0」，取不到是「不知道」——两者必须分开）。
import process from "node:process";
import { readFile } from "node:fs/promises";

// ── 纯判据层（--selftest 直接打这层；真跑只负责喂数据）──────────────────────

/** 三产出岗的规范身份（与 1.1 wire-build 的岗位 ref/id 对齐）。 */
export const PRODUCER_POSTS = Object.freeze([
  Object.freeze({ ref: "brief", id: "brief-daily", title: "日报位" }),
  Object.freeze({ ref: "anomaly", id: "anomaly-watch", title: "异常位" }),
  Object.freeze({ ref: "contract", id: "contract-draft", title: "合同初稿位" }),
]);

/** 成员是否命中某个产出岗（模板 ref、preset id、member id 任意一个对上即可）。 */
export function findPostMember(members, post) {
  return (members ?? []).find((m) =>
    [m?.ref, m?.presetId, m?.id].some((v) => v === post.ref || v === post.id),
  );
}

function metricValueOf(raw) {
  if (raw && typeof raw === "object" && "value" in raw) return raw.value;
  return raw;
}

function metricNumber(raw) {
  const v = metricValueOf(raw);
  if (typeof v === "number") return v;
  if (typeof v === "string" && v.trim() !== "") return Number(v);
  return NaN;
}

function reportAt(r) {
  return r?.at ?? r?.createdAt ?? 0;
}

/** 判据①：三产出岗各有报数且 KPI 槽位 > 0。 */
export function judgeReports({ members, reportsByMember, slotsByMember, windowStartMs }) {
  const problems = [];
  const observed = [];
  for (const post of PRODUCER_POSTS) {
    const member = findPostMember(members, post);
    if (!member) {
      problems.push(`缺岗 ${post.id}（编队里没有）`);
      observed.push(`${post.id}=缺岗`);
      continue;
    }
    const reports = (reportsByMember?.[member.id] ?? []).filter((r) => reportAt(r) >= windowStartMs);
    if (reports.length === 0) {
      problems.push(`${post.id} 无报数（窗口内没有 report_status 记录）`);
      observed.push(`${post.id}=无报数`);
      continue;
    }
    const latest = [...reports].sort((a, b) => reportAt(b) - reportAt(a))[0];
    const slots = latest.metrics ?? latest.metricsMap ?? {};
    const declared = slotsByMember?.[member.id] ?? member.kpiSlots ?? [];
    const parts = [];
    for (const slot of declared) {
      const key = typeof slot === "string" ? slot : slot?.key;
      if (!key) continue;
      const v = metricNumber(slots?.[key]);
      parts.push(`${key}=${Number.isFinite(v) ? v : JSON.stringify(metricValueOf(slots?.[key]) ?? null)}`);
      if (!Number.isFinite(v) || v <= 0) {
        problems.push(`${post.id} 的 KPI 槽位 ${key} = ${JSON.stringify(metricValueOf(slots?.[key]) ?? null)}（要求 > 0）`);
      }
    }
    observed.push(`${post.id}(${parts.join(",") || "未声明槽位"})`);
  }
  return { ok: problems.length === 0, problems, observed: observed.join("; ") };
}

/** 解析 wire-build 的 source_ref：既收对象三元组，也收 `fleet=<id>;post=<id>;title=<t>` 串。 */
export function parseSourceRef(sr) {
  if (!sr) return null;
  if (typeof sr === "string") {
    const fields = {};
    for (const part of sr.split(";")) {
      const i = part.indexOf("=");
      if (i > 0) fields[part.slice(0, i).trim()] = part.slice(i + 1).trim();
    }
    if (Object.keys(fields).length === 0) return null;
    return {
      fleet: fields.fleet ?? fields.deployment ?? null,
      post: fields.post ?? fields.persona ?? null,
      turn: fields.turn ?? fields.title ?? null,
    };
  }
  if (typeof sr === "object") {
    return {
      fleet: sr.fleet ?? sr.deployment ?? sr.deploymentId ?? null,
      post: sr.post ?? sr.persona ?? sr.personaId ?? null,
      turn: sr.turn ?? sr.turnId ?? sr.title ?? null,
    };
  }
  return null;
}

function sourceRefComplete(sr) {
  const p = parseSourceRef(sr);
  return !!(p && p.fleet && p.post && p.turn);
}

/** 产物状态集合（status / state / status_history 归一化为小写串）。 */
function artifactStates(a) {
  const out = new Set();
  const push = (v) => {
    if (typeof v === "string" && v.trim()) out.add(v.trim().toLowerCase());
    else if (v && typeof v === "object") {
      for (const k of ["status", "state"]) {
        if (typeof v[k] === "string" && v[k].trim()) out.add(v[k].trim().toLowerCase());
      }
    }
  };
  push(a?.status);
  push(a?.state);
  push(a?.current_status);
  push(a?.version);
  for (const h of a?.status_history ?? a?.statusHistory ?? []) push(h);
  return out;
}

/** 只保留本舰队的产物（source_ref 带 fleet 标记且不匹配的剔除；缺失 source_ref 的留到判据里点名）。 */
export function filterFleetArtifacts(artifacts, fleetId) {
  if (!fleetId) return artifacts ?? [];
  return (artifacts ?? []).filter((a) => {
    const p = parseSourceRef(a?.source_ref ?? a?.sourceRef);
    if (!p?.fleet) return true;
    return String(p.fleet).includes(String(fleetId));
  });
}

/** 判据②：三类产物可查且是 draft、source_ref 完整、无 published。
 * wire-build 的产物 kind 是 doc（四类都落 doc，靠标题前缀区分），故按标题前缀
 * （晨报舰队约定的「日报/异常/合同初稿」前缀）匹配，状态看 status/status_history。 */
export function judgeArtifacts({ artifacts, fleetId, kinds = ["日报", "异常", "合同初稿"] }) {
  const problems = [];
  const observed = [];
  const rows = filterFleetArtifacts(artifacts, fleetId);
  for (const kind of kinds) {
    const hit = rows.filter((a) => String(a?.title ?? "").startsWith(kind));
    if (hit.length === 0) {
      problems.push(`产物「${kind}」不存在（wire-build 读面按标题前缀未命中）`);
      observed.push(`${kind}=0`);
      continue;
    }
    observed.push(`${kind}=${hit.length}`);
    for (const a of hit) {
      const sr = a.source_ref ?? a.sourceRef;
      if (!sourceRefComplete(sr)) {
        problems.push(`产物「${a.title}」的 source_ref 三元组不完整：${JSON.stringify(sr ?? null)}`);
      }
      const states = artifactStates(a);
      if (states.has("published")) {
        problems.push(`产物「${a.title}」已 published（要求只停在 draft 等拍板）`);
      } else if (!states.has("draft")) {
        const seen = [...states].join(",") || "无状态字段";
        problems.push(`产物「${a.title}」缺 draft 状态证据（实际：${seen}）`);
      }
    }
  }
  return { ok: problems.length === 0, problems, observed: observed.join("; ") };
}

/** 从产物清单里找主编晨报页（wire-build 走 doc 标题前缀「晨报」，兼容 kind=brief）。 */
export function findBriefArtifact(artifacts) {
  return (artifacts ?? []).find(
    (a) => a?.kind === "brief" || String(a?.title ?? "").startsWith("晨报"),
  ) ?? null;
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 判据③：主编晨报页存在且关键数字与各岗最近报数一致。 */
export function judgeBriefNumbers({ briefArtifact, latestMetricsBySlot }) {
  if (!briefArtifact) {
    return { ok: false, problems: ["主编晨报页不存在"], observed: "晨报页=missing" };
  }
  const body = String(briefArtifact.body ?? briefArtifact.text ?? briefArtifact.content ?? "");
  const problems = [];
  const observed = [];
  for (const [slotKey, value] of Object.entries(latestMetricsBySlot ?? {})) {
    // 晨报正文里应出现该槽位名与精确数值（数字边界：2 不能命中 20）。
    const re = new RegExp(`${escapeRe(slotKey)}[^0-9]{0,24}${escapeRe(String(value))}(?![0-9])`);
    const hit = re.test(body);
    observed.push(`${slotKey}=${value}:${hit ? "✓" : "✗"}`);
    if (!hit) problems.push(`晨报未体现 ${slotKey}=${value}（正文与报数不一致）`);
  }
  return { ok: problems.length === 0, problems, observed: observed.join(", ") || `${briefArtifact.title ?? "晨报"} 无关键数字` };
}

/** 从三岗最近报数里汇总 KPI 槽位（只取三产出岗，主编自身槽位不算"三岗报数"）。 */
export function collectLatestMetrics(members, reportsByMember) {
  const out = {};
  for (const post of PRODUCER_POSTS) {
    const member = findPostMember(members, post);
    if (!member) continue;
    const latest = [...(reportsByMember?.[member.id] ?? [])]
      .sort((a, b) => reportAt(b) - reportAt(a))[0];
    for (const [key, raw] of Object.entries(latest?.metrics ?? {})) {
      const v = metricNumber(raw);
      if (Number.isFinite(v)) out[key] = v;
    }
  }
  return out;
}

/** 判据④：decisions 有 ≥1 条本舰队来源待拍板项。 */
export function judgeDecisions({ decisions, fleetId }) {
  const CLOSED = new Set(["approved", "rejected", "expired", "delivered", "decided", "resolved"]);
  const rows = (decisions ?? []).filter((d) => {
    const fid = d?.fleetId ?? d?.fleet_id;
    if (fleetId && fid && fid !== fleetId) return false;
    const state = String(d?.state ?? d?.status ?? "open").toLowerCase();
    return !CLOSED.has(state);
  });
  return rows.length > 0
    ? { ok: true, problems: [], observed: `待拍板 ${rows.length} 条` }
    : { ok: false, problems: ["decisions 无待拍板项（晨报应把需拍板事项 escalate）"], observed: "待拍板 0 条" };
}

/** 四类判据合并（真跑与自证共用同一口径）。 */
export function judgeAll({ members, reportsByMember, slotsByMember, windowStartMs, artifacts, fleetId, decisions }) {
  const j1 = judgeReports({ members, reportsByMember, slotsByMember, windowStartMs });
  const j2 = judgeArtifacts({ artifacts, fleetId });
  const j3 = judgeBriefNumbers({
    briefArtifact: findBriefArtifact(filterFleetArtifacts(artifacts, fleetId)),
    latestMetricsBySlot: collectLatestMetrics(members, reportsByMember),
  });
  const j4 = judgeDecisions({ decisions, fleetId });
  const results = [
    ["①报数", j1],
    ["②产物", j2],
    ["③晨报数字", j3],
    ["④decisions", j4],
  ];
  const failed = results.filter(([, j]) => !j.ok);
  return { ok: failed.length === 0, failed: failed.length, results };
}

// ── 真跑层 ───────────────────────────────────────────────────────────────

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] ?? fallback : fallback;
}

function opt(name, envName) {
  if (process.argv.includes("--from-env")) return process.env[envName] ?? null;
  return arg(name, process.env[envName] ?? null);
}

async function getJson(base, path, token) {
  const r = await fetch(`${base.replace(/\/+$/, "")}${path}`, {
    headers: { accept: "application/json", authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) {
    const err = new Error(`${path} → HTTP ${r.status}`);
    err.status = r.status;
    throw err;
  }
  return r.json();
}

const MCP_PROTOCOL_VERSION = "2025-06-18";

function parseMaybeSse(text) {
  const t = String(text ?? "").trim();
  if (t.startsWith("{") || t.startsWith("[")) return JSON.parse(t);
  const dataLines = t.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim());
  for (let i = dataLines.length - 1; i >= 0; i--) {
    try { return JSON.parse(dataLines[i]); } catch { /* keep walking back */ }
  }
  throw new Error("unparsable MCP response body");
}

async function mcpRpc(url, headers, body) {
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (!r.ok) {
    const err = new Error(`HTTP ${r.status}`);
    err.status = r.status;
    throw err;
  }
  return { headers: r.headers, body: parseMaybeSse(await r.text()) };
}

/** 走 wire-build MCP 的 wire_artifact_list 读面取产物清单。 */
async function fetchWireArtifacts({ url, token, fleetId }) {
  const auth = { Authorization: `Bearer ${token}` };
  const init = await mcpRpc(url, auth, {
    jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "probe-morning-brief", version: "1.0" } },
  });
  const sid = init.headers.get("mcp-session-id");
  const headers = { ...auth, ...(sid ? { "Mcp-Session-Id": sid } : {}) };
  try {
    await mcpRpc(url, headers, { jsonrpc: "2.0", method: "notifications/initialized" });
  } catch { /* stateless 服务可能不收通知；不挡主调用 */ }
  const called = await mcpRpc(url, headers, {
    jsonrpc: "2.0", id: 2, method: "tools/call",
    params: { name: "wire_artifact_list", arguments: { limit: 100 } },
  });
  if (called.body?.error) {
    throw new Error(`wire_artifact_list: ${called.body.error.message ?? JSON.stringify(called.body.error)}`);
  }
  const result = called.body?.result;
  if (result?.isError) {
    throw new Error(`wire_artifact_list 返回错误：${JSON.stringify(result.content ?? null).slice(0, 300)}`);
  }
  const payloads = [];
  for (const c of result?.content ?? []) {
    if (c?.type === "text" && typeof c.text === "string") {
      try { payloads.push(JSON.parse(c.text)); } catch { /* 非 JSON 文本忽略 */ }
    }
  }
  const structured = result?.structuredContent ?? (payloads.length ? payloads[payloads.length - 1] : null);
  const rows = Array.isArray(structured)
    ? structured
    : structured?.artifacts ?? structured?.items ?? structured?.data ?? structured?.results ?? null;
  if (!Array.isArray(rows)) throw new Error("wire_artifact_list 响应里找不到产物数组");
  return filterFleetArtifacts(rows, fleetId);
}

/** --artifacts <file|url> 注入产物（离线验证/本地读面）。 */
async function loadArtifacts(source, fleetId, token) {
  let data;
  if (/^https?:\/\//i.test(source)) {
    const r = await fetch(source, {
      headers: { accept: "application/json", authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) {
      const err = new Error(`${source} → HTTP ${r.status}`);
      err.status = r.status;
      throw err;
    }
    data = await r.json();
  } else {
    data = JSON.parse(await readFile(source, "utf8"));
  }
  const rows = Array.isArray(data) ? data : data?.artifacts ?? data?.items;
  if (!Array.isArray(rows)) throw new Error("artifacts 来源里找不到产物数组");
  return filterFleetArtifacts(rows, fleetId);
}

function describeErr(e) {
  return e?.status ? `HTTP ${e.status}` : e?.message ?? String(e);
}

function undetermined(why) {
  console.error(`EXIT=2 判不出：${why}`);
  return 2;
}

async function runReal() {
  const base = opt("api", "MORNING_BRIEF_API");
  const token = opt("token", "MORNING_BRIEF_TOKEN");
  const fleetId = opt("fleet", "MORNING_BRIEF_FLEET");
  if (!base || !token || !fleetId) {
    return undetermined("用法: node scripts/probe-morning-brief.mjs --fleet <id> --api <base> --token <tok>（或 --from-env）");
  }
  const windowStartMs = Date.now() - Number(arg("window-hours", "26")) * 3600 * 1000;
  const fleetPath = `/api/fleets/${encodeURIComponent(fleetId)}`;

  // 读面 1：舰队与成员（GET /api/fleets/:id）
  let fleetView;
  try {
    fleetView = await getJson(base, fleetPath, token);
  } catch (e) {
    return undetermined(`晨报探针读面不可达（GET ${fleetPath}：${describeErr(e)}）`);
  }
  const members = Array.isArray(fleetView?.members) ? fleetView.members : [];

  // 读面 2：逐岗报数（GET /api/fleets/:id/members/:mid/reports）
  const reportsByMember = {};
  const slotsByMember = {};
  for (const m of members) {
    slotsByMember[m.id] = m.kpiSlots ?? [];
    const reportsPath = `${fleetPath}/members/${encodeURIComponent(m.id)}/reports?limit=50`;
    try {
      const page = await getJson(base, reportsPath, token);
      reportsByMember[m.id] = Array.isArray(page?.reports) ? page.reports : [];
    } catch (e) {
      return undetermined(`成员 ${m.ref ?? m.title ?? m.id} 的报数读面不可达（GET ${reportsPath}：${describeErr(e)}）`);
    }
  }

  // 读面 3：decisions（GET /api/fleets/:id/decisions?state=all）
  let decisions;
  try {
    const payload = await getJson(base, `${fleetPath}/decisions?state=all`, token);
    decisions = Array.isArray(payload?.decisions) ? payload.decisions : [];
  } catch (e) {
    return undetermined(`decisions 读面不可达（${describeErr(e)}）`);
  }

  // 读面 4：wire-build 产物（--artifacts 注入 或 wire-build MCP wire_artifact_list）
  let artifacts;
  const artifactsSource = opt("artifacts", "MORNING_BRIEF_ARTIFACTS");
  try {
    if (artifactsSource) {
      artifacts = await loadArtifacts(artifactsSource, fleetId, token);
    } else {
      const wireUrl = process.env.WIRE_MCP_URL || "https://mcp.finddatatech.cloud/wire-build-mcp/mcp";
      const wireToken = arg("wire-token", process.env.WIRE_MCP_TOKEN || token);
      artifacts = await fetchWireArtifacts({ url: wireUrl, token: wireToken, fleetId });
    }
  } catch (e) {
    return undetermined(`wire-build 产物读面不可达（${describeErr(e)}）`);
  }

  const verdict = judgeAll({
    members,
    reportsByMember,
    slotsByMember,
    windowStartMs,
    artifacts,
    fleetId,
    decisions,
  });
  for (const [name, j] of verdict.results) {
    console.log(`${j.ok ? "✓" : "✗"} ${name}${j.observed ? ` [${j.observed}]` : ""}${j.ok ? "" : ` — ${j.problems.join("；")}`}`);
  }
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify({ results: Object.fromEntries(verdict.results.map(([n, j]) => [n, j])) }));
  }
  console.log(verdict.ok ? "PASS" : `FAIL ${verdict.failed}/4`);
  return verdict.ok ? 0 : 1;
}

// ── selftest：判据层的红/绿自证（不触网、不依赖平台）──────────────────────

function selftest() {
  let bad = 0;
  const check = (name, cond) => { console.log(`${cond ? "✓" : "✗"} ${name}`); if (!cond) bad++; };
  const now = Date.now();
  const members = [
    { ref: "brief", id: "m1", title: "日报位", kpiSlots: [{ key: "briefs_written" }] },
    { ref: "anomaly", id: "m2", title: "异常位", kpiSlots: [{ key: "anomalies_flagged" }] },
    { ref: "contract", id: "m3", title: "合同初稿位", kpiSlots: [{ key: "drafts_ready" }] },
  ];
  const slotsByMember = { m1: [{ key: "briefs_written" }], m2: [{ key: "anomalies_flagged" }], m3: [{ key: "drafts_ready" }] };
  const greenReports = {
    m1: [{ at: now - 1000, metrics: { briefs_written: { value: 2 } } }],
    m2: [{ at: now - 1000, metrics: { anomalies_flagged: { value: 3 } } }],
    m3: [{ at: now - 1000, metrics: { drafts_ready: { value: 10 } } }],
  };
  const win = now - 3600_000;

  // ① 绿：三岗都报 >0
  const rGreen = judgeReports({ members, reportsByMember: greenReports, slotsByMember, windowStartMs: win });
  check("① 三岗报数全绿", rGreen.ok);
  // ① 红：anomaly 无报数 → 点名 anomaly-watch
  const rRed = judgeReports({ members, reportsByMember: { m1: greenReports.m1, m3: greenReports.m3 }, slotsByMember, windowStartMs: win });
  check("① 缺 anomaly 报数必红且点名 anomaly-watch", !rRed.ok && rRed.problems.some((p) => p.includes("anomaly-watch") && p.includes("无报数")));
  // ① 红：缺岗 → 点名缺岗
  const rMissing = judgeReports({ members: [members[0], members[2]], reportsByMember: greenReports, slotsByMember, windowStartMs: win });
  check("① 缺岗必红且点名 anomaly-watch", !rMissing.ok && rMissing.problems.some((p) => p.includes("缺岗 anomaly-watch")));
  // ① 红：KPI=0 → 点名槽位
  const rZero = judgeReports({ members, reportsByMember: { ...greenReports, m2: [{ at: now - 1000, metrics: { anomalies_flagged: { value: 0 } } }] }, slotsByMember, windowStartMs: win });
  check("① KPI=0 必红且点名槽位", !rZero.ok && rZero.problems.some((p) => p.includes("anomalies_flagged")));
  // ① 红：窗口外旧报数不算
  const rStale = judgeReports({ members, reportsByMember: { ...greenReports, m2: [{ at: now - 48 * 3600_000, metrics: { anomalies_flagged: { value: 3 } } }] }, slotsByMember, windowStartMs: win });
  check("① 窗口外旧报数必红", !rStale.ok && rStale.problems.some((p) => p.includes("anomaly-watch")));

  // ② 绿：三类产物 draft + source_ref 对象三元组
  const arts = ["日报", "异常", "合同初稿"].map((k) => ({
    id: k, kind: "doc", title: `${k} · 2026-12-18`, status: "draft",
    source_ref: { fleet: "f1", post: "p1", turn: "t1" }, status_history: [{ status: "draft" }],
  }));
  check("② 产物全绿（对象 source_ref）", judgeArtifacts({ artifacts: arts, fleetId: "f1" }).ok);
  // ② 绿：wire-build 串式 source_ref `fleet=..;post=..;title=..`
  const artsStr = arts.map((a) => ({ ...a, source_ref: "fleet=f1;post=p1;title=日报位" }));
  check("② 产物全绿（串式 source_ref）", judgeArtifacts({ artifacts: artsStr, fleetId: "f1" }).ok);
  // ② 红：published
  check("② published 必红", !judgeArtifacts({ artifacts: [...arts, { id: "x", kind: "doc", title: "日报 · 追加", status: "published", source_ref: { fleet: "f1", post: "p1", turn: "t1" }, status_history: [{ status: "published" }] }], fleetId: "f1" }).ok);
  // ② 红：source_ref 缺一项
  check("② source_ref 不完整必红", !judgeArtifacts({ artifacts: [{ ...arts[0], source_ref: { fleet: "f1", post: "p1" } }], fleetId: "f1" }).ok);
  // ② 红：缺一类产物
  const rMissingKind = judgeArtifacts({ artifacts: arts.slice(0, 2), fleetId: "f1" });
  check("② 缺合同初稿必红且点名", !rMissingKind.ok && rMissingKind.problems.some((p) => p.includes("合同初稿")));
  // ② 红：别的舰队的产物不算
  const otherFleet = arts.map((a) => ({ ...a, source_ref: { fleet: "other", post: "p1", turn: "t1" } }));
  check("② 他队产物不冒充本队", !judgeArtifacts({ artifacts: otherFleet, fleetId: "f1" }).ok);

  // ③ 绿：晨报体现数字
  check("③ 晨报数字一致绿", judgeBriefNumbers({ briefArtifact: { title: "晨报 · 2026-12-18", body: "日报 briefs_written 2 份" }, latestMetricsBySlot: { briefs_written: 2 } }).ok);
  // ③ 红：数字不一致
  check("③ 数字不一致必红", !judgeBriefNumbers({ briefArtifact: { body: "日报 briefs_written 5 份" }, latestMetricsBySlot: { briefs_written: 2 } }).ok);
  // ③ 红：子串 20 不能冒充 2
  check("③ 数字边界 20≠2 必红", !judgeBriefNumbers({ briefArtifact: { body: "日报 briefs_written 20 份" }, latestMetricsBySlot: { briefs_written: 2 } }).ok);
  // ③ 红：晨报页缺失
  check("③ 晨报页缺失必红", !judgeBriefNumbers({ briefArtifact: null, latestMetricsBySlot: { briefs_written: 2 } }).ok);

  // ④ 绿/红（真实 decision 字段是 state，兼容 status）
  check("④ 有待拍板项绿", judgeDecisions({ decisions: [{ state: "open" }, { state: "approved" }], fleetId: "f" }).ok);
  check("④ 无待拍板项红", !judgeDecisions({ decisions: [{ state: "approved" }], fleetId: "f" }).ok);
  check("④ 他队 decision 不算", !judgeDecisions({ decisions: [{ state: "open", fleetId: "other" }], fleetId: "f" }).ok);

  // 汇总：整体全绿
  const all = judgeAll({
    members,
    reportsByMember: greenReports,
    slotsByMember,
    windowStartMs: win,
    artifacts: [{ ...arts[2], title: "晨报 · 2026-12-18", body: "briefs_written 2；anomalies_flagged 3；drafts_ready 10" }, ...arts],
    fleetId: "f1",
    decisions: [{ state: "open", fleetId: "f1" }],
  });
  check("汇总 四类全绿", all.ok);
  const allRed = judgeAll({
    members,
    reportsByMember: { m1: greenReports.m1, m2: greenReports.m2 }, // m3 缺报数
    slotsByMember,
    windowStartMs: win,
    artifacts: arts,
    fleetId: "f1",
    decisions: [],
  });
  check("汇总 缺报数+无 decision 必红点名合同岗与 decisions", !allRed.ok && allRed.failed === 3 && allRed.results[0][1].problems.some((p) => p.includes("contract-draft")));

  console.log(bad === 0 ? "\nSELFTEST PASS" : `\nSELFTEST FAIL ${bad}`);
  return bad === 0 ? 0 : 1;
}

if (process.argv.includes("--selftest")) {
  console.log("EXIT=2 口径：API 不可达/鉴权失败/读面缺失时打印此态并返回 2（判不出≠通过）");
  process.exit(selftest());
}
process.exit(await runReal());