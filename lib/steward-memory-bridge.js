// ── 主理人团队值守 ↔ 永忆(fd-memory) / 知库(fd-knowledge) 读写桥 ─────────────
// (openspec: steward-team-memory-wiring 1.2)
//
// 值守每轮都是「失忆」的：报告只落本地 JSON，读不到上一轮结论，也不把判词写回
// 永忆。本模块补上读写两面，并且只补这两面：
//
//   · 轮前 recall —— 按 duty + role 向 fd-memory 的 `memory_query`/`memory_recent`
//     取本岗近期的值守页（令牌决定分区，`d/facet-steward-team/<role>`），知库经
//     注入的 client 检索；结果交给 formatMemoryContext 压成有界的一段。
//   · 轮后 record —— 只对「契约通过 + healthy|issue」的报告写一条永忆页
//     (`memory_write_page`)，页码与报告路径互相指向；unknown / 契约失败永不写入。
//
// 三条纪律（对应 design.md「失败语义」）：
//   1. 任何外部失败（无令牌 / 不可达 / MCP 报错 / 返回非 JSON）都降级成
//      `skipped: [{source, reason}]`，绝不抛出、绝不伪造内容 —— 调用方据此如实
//      写报告，而不是把「没挂上」写成「已挂上」。
//   2. 令牌是岗位身份的载体，缺就是缺：解析不到返回 null，不回落租户共享令牌，
//      除非显式写 `STEWARD_ALLOW_SHARED_TOKEN=1`（那时 source="shared-env"）。
//   3. 工具名与参数形状以 fd-memory `src/mcp.ts` 的 inputSchema 为准：
//      memory_query{q,limit} / memory_recent{limit,filter} / memory_write_page{title,body,type,tags,metadata}。
//
// 纯函数 + 注入纪律：fetch / fs / clock / knowledge client 全部可注入，单测离线。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** 令牌文件名（相对 home）；`STEWARD_ROLE_TOKENS_PATH` 覆盖整条路径。 */
export const ROLE_TOKENS_PATH_ENV = "STEWARD_ROLE_TOKENS_PATH";
export const ROLE_TOKENS_DIR = path.join(".facet", "steward-duty");
export const ROLE_TOKENS_FILE = "role-tokens.json";
/** 岗位令牌的 env 前缀：`STEWARD_ROLE_TOKEN_<ROLE_UPPER>`。 */
export const ROLE_TOKEN_ENV_PREFIX = "STEWARD_ROLE_TOKEN_";
/** 共享令牌只有显式开关才允许回落（design「仅当显式标注非租户共享」）。 */
export const SHARED_TOKEN_OPT_IN_ENV = "STEWARD_ALLOW_SHARED_TOKEN";
/** fd-memory 的 streamable HTTP MCP 面（与 facet/cli/acp-obligations.mjs 同默认端口）。 */
export const DEFAULT_MEMORY_MCP_URL = "http://127.0.0.1:49375/mcp";
/**
 * URL 的 env 名，与 `facet/cli/acp-obligations.mjs::memoryUrlForEnv` 同序——桥和
 * ACP 会话必须指向同一个 fd-memory，否则「轮前查的」与「会话里查的」是两份记忆。
 */
export const MEMORY_URL_ENV_NAMES = Object.freeze(["FACET_MEMORY_MCP_URL", "YONGYI_URL"]);
/** pack manifest `memory.read.budget` 的兜底值（与声明同值，免得无 manifest 时无界）。 */
export const DEFAULT_READ_BUDGET = 1200;
/** 每条腿取多少行；两腿合计上限。 */
export const RECALL_LIMIT = 5;
export const RECALL_MAX = 8;
/** 一次 MCP 调用的超时：值守是周期作业，宁可 skipped 也不要挂住一轮。 */
export const MCP_TIMEOUT_MS = 5000;
/** 只有这两个判词值得归档（unknown 不是结论）。 */
export const RECORDABLE_STATUSES = Object.freeze(["healthy", "issue"]);
/** 写入页的 metadata.kind——recall 的 recent 腿按它把「值守页」与别的页分开。 */
export const DUTY_PAGE_KIND = "steward-duty";

const TRUTHY = new Set(["1", "true", "yes", "on"]);

function isObj(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function trimmed(value) {
  return typeof value === "string" ? value.trim() : "";
}

function short(value, max = 200) {
  const s = String(value ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** `doubao` → `DOUBAO`；`claude-code` → `CLAUDE_CODE`（与 acp-obligations 同一归一）。 */
export function harnessEnvKey(harness) {
  return String(harness ?? "").trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_");
}

/** `planner` → `STEWARD_ROLE_TOKEN_PLANNER`。 */
export function roleTokenEnvName(role) {
  const key = String(role ?? "").trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  return key ? `${ROLE_TOKEN_ENV_PREFIX}${key}` : "";
}

/** 岗位的记忆分区名，与 design / 铸造命令的 namespace 同形。 */
export function stewardRoleProject(role) {
  const id = trimmed(role);
  return id ? `d/facet-steward-team/${id}` : null;
}

/** 端点：显式参数 → `FACET_MEMORY_MCP_URL` / `YONGYI_URL` → 本机默认；补 `/mcp` 后缀。 */
export function resolveMemoryUrl({ url, env = process.env } = {}) {
  const fromEnv = MEMORY_URL_ENV_NAMES.map((name) => trimmed(env?.[name])).find(Boolean);
  const raw = trimmed(url) || fromEnv || DEFAULT_MEMORY_MCP_URL;
  const base = raw.replace(/\/+$/, "");
  return /\/mcp$/i.test(base) ? base : `${base}/mcp`;
}

/** 令牌文件路径：显式 env 优先，否则 `~/.facet/steward-duty/role-tokens.json`。 */
export function stewardRoleTokensPath({ env = process.env, home = os.homedir() } = {}) {
  const explicit = trimmed(env?.[ROLE_TOKENS_PATH_ENV]);
  if (explicit) return path.resolve(explicit);
  return path.join(home, ROLE_TOKENS_DIR, ROLE_TOKENS_FILE);
}

/**
 * 读令牌文件。缺文件/坏 JSON 都不抛：`{doc:null, error}` 就是调用方要写进报告的
 * 事实（「没有令牌」与「令牌文件坏了」不是同一件事，reason 里要分得开）。
 */
export function loadStewardRoleTokens({ env = process.env, home = os.homedir(), readFileSync = (p) => fs.readFileSync(p, "utf8") } = {}) {
  const file = stewardRoleTokensPath({ env, home });
  try {
    const raw = readFileSync(file);
    const doc = JSON.parse(String(raw ?? ""));
    if (!isObj(doc)) return { doc: null, path: file, error: "role-tokens file is not a JSON object" };
    return { doc, path: file, error: null };
  } catch (err) {
    const code = err && typeof err === "object" ? err.code : null;
    return { doc: null, path: file, error: code === "ENOENT" ? "role-tokens-file-missing" : `role-tokens-unreadable: ${short(err?.message ?? err, 120)}` };
  }
}

/**
 * 解析一个岗位的记忆令牌。
 *
 * 顺序（design「岗位令牌与 scope」）：`STEWARD_ROLE_TOKEN_<ROLE>` → 共享令牌
 * （仅 `STEWARD_ALLOW_SHARED_TOKEN=1` 时）→ `role-tokens.json[role]`；都没有 → null。
 * 共享档排在文件之前是故意的：显式开关代表运维明确的临时接管，但要留在
 * `source="shared-env"` 里，报告一眼能看出「这轮不是岗位自己的身份」。
 *
 * @returns {null | {role:string, token:string, project:string|null, source:"role-env"|"shared-env"|"role-file", shared:boolean}}
 */
export function resolveStewardRoleToken({
  role,
  env = process.env,
  home = os.homedir(),
  readFileSync,
  tokensDoc,
} = {}) {
  const id = trimmed(role);
  if (!id) return null;

  const envName = roleTokenEnvName(id);
  const fromEnv = trimmed(env?.[envName]);
  if (fromEnv) {
    return {
      role: id,
      token: fromEnv,
      project: trimmed(env?.[`${envName}_PROJECT`]) || stewardRoleProject(id),
      source: "role-env",
      shared: false,
    };
  }

  if (TRUTHY.has(String(env?.[SHARED_TOKEN_OPT_IN_ENV] ?? "").trim().toLowerCase())) {
    const shared = trimmed(env?.FACET_MEMORY_TOKEN) || trimmed(env?.YONGYI_TOKEN);
    if (shared) return { role: id, token: shared, project: stewardRoleProject(id), source: "shared-env", shared: true };
  }

  const loaded = tokensDoc === undefined ? loadStewardRoleTokens({ env, home, readFileSync }) : { doc: tokensDoc, error: null };
  const entry = loaded.doc?.roles?.[id];
  const token = trimmed(entry?.token);
  if (token) {
    return {
      role: id,
      token,
      project: trimmed(entry?.project) || stewardRoleProject(id),
      source: "role-file",
      shared: false,
    };
  }
  return null;
}

/**
 * 注入目标 harness 的令牌 env 补丁。
 *
 * 两条都写：harness 专属名（`YONGYI_TOKEN_DOUBAO`）让 acp-obligations 的
 * `memoryTokenForEnv` 首选命中；`FACET_MEMORY_TOKEN` 是平台通用名，保证
 * 换 harness 时义务行仍然出得来。无令牌 → 空补丁（env 一个字节都不动）。
 */
export function stewardMemoryEnvPatch({ harness = "", token } = {}) {
  const value = trimmed(token);
  if (!value) return {};
  const patch = { FACET_MEMORY_TOKEN: value };
  const key = harnessEnvKey(harness);
  if (key) patch[`YONGYI_TOKEN_${key}`] = value;
  return patch;
}

// ── MCP over streamable HTTP（JSON-RPC）─────────────────────────────────────

/**
 * 一个最小的 MCP 客户端：只做「initialize 一次 + tools/call」。
 *
 * 为什么自己发 JSON-RPC 而不是走某个 SDK：轮前 recall 发生在 ACP 会话之前，
 * 平台那边只有 HTTP 面（acp-obligations 给 ACP 会话挂的也是同一张 http 行），
 * 而起 stdio 客户端会多一条进程链。响应既可能是 application/json（本机
 * fd-memory 就是），也可能是 text/event-stream（多数 MCP server），两种都读。
 */
export function createMemoryClient({
  url = DEFAULT_MEMORY_MCP_URL,
  token,
  fetchImpl = globalThis.fetch,
  timeoutMs = MCP_TIMEOUT_MS,
} = {}) {
  const bearer = trimmed(token);
  let sessionId = null;
  let initialized = false;
  let seq = 0;

  function unavailable(detail) {
    return { ok: false, reason: "memory-unreachable", detail: short(detail, 200) };
  }

  async function post(body) {
    if (typeof fetchImpl !== "function") return unavailable("no fetch implementation");
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => { try { controller.abort(); } catch { /* already done */ } }, timeoutMs) : null;
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
          ...(sessionId ? { "mcp-session-id": sessionId } : {}),
        },
        body: JSON.stringify(body),
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!res || res.ok === false) return unavailable(`http ${res?.status ?? "?"}`);
      const sid = typeof res.headers?.get === "function" ? res.headers.get("mcp-session-id") : null;
      if (sid) sessionId = sid;
      const text = await readBodyText(res);
      const payload = parseJsonRpcBody(text);
      if (!payload) return unavailable(`unparsable MCP body: ${short(text, 120)}`);
      return { ok: true, payload };
    } catch (err) {
      return unavailable(String(err?.message ?? err));
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function rpc(method, params) {
    seq += 1;
    return post({ jsonrpc: "2.0", id: seq, method, ...(params === undefined ? {} : { params }) });
  }

  async function ensureSession() {
    if (initialized) return;
    initialized = true; // 只试一次：通了之后不再握手，不通也不在每轮里重试三次
    await rpc("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "steward-duty-memory-bridge", version: "1" },
    });
  }

  return {
    url,
    get sessionId() { return sessionId; },
    /**
     * @returns {{ok:true, value:any} | {ok:false, reason:string, detail?:string}}
     *   value = 工具返回里那段 JSON（fd-memory 的 tools 都用 text(content) 序列化）。
     */
    async call(name, args = {}) {
      await ensureSession();
      const res = await rpc("tools/call", { name, arguments: args });
      if (!res.ok) return res;
      const { payload } = res;
      if (payload.error) {
        return { ok: false, reason: "memory-tool-error", detail: short(payload.error.message ?? JSON.stringify(payload.error), 200) };
      }
      const result = payload.result;
      const text = Array.isArray(result?.content)
        ? result.content.filter((c) => c && c.type === "text").map((c) => c.text).join("\n")
        : "";
      let value = null;
      try { value = text ? JSON.parse(text) : null; } catch { value = text; }
      if (result?.isError) {
        const code = isObj(value) && (value.error ?? value.reason) ? (value.error ?? value.reason) : "tool-error";
        return { ok: false, reason: "memory-tool-error", detail: short(code, 200) };
      }
      return { ok: true, value };
    },
  };
}

async function readBodyText(res) {
  try {
    if (typeof res.text === "function") return String(await res.text());
  } catch { /* fall through to json() */ }
  try {
    if (typeof res.json === "function") return JSON.stringify(await res.json());
  } catch { /* nothing readable */ }
  return "";
}

/** 兼容三种 body：单条 JSON、JSON 数组（批量）、SSE（`data: {...}` 多行取最后一条）。 */
export function parseJsonRpcBody(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  const direct = tryJson(text);
  if (direct) return Array.isArray(direct) ? [...direct].reverse().find((m) => isObj(m)) ?? null : direct;
  if (/^(event|data):/m.test(text)) {
    const frames = text.split(/\r?\n\r?\n/);
    for (let i = frames.length - 1; i >= 0; i -= 1) {
      const data = frames[i]
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .join("");
      const parsed = tryJson(data);
      if (isObj(parsed)) return parsed;
    }
  }
  return null;
}

function tryJson(text) {
  try { return JSON.parse(text); } catch { return null; }
}

// ── 轮前 recall ────────────────────────────────────────────────────────────

function normalizeMemoryRow(row, leg) {
  if (!isObj(row)) return null;
  const title = trimmed(row.title) || trimmed(row.path);
  if (!title) return null;
  return {
    leg,
    title: short(title, 120),
    path: trimmed(row.path) || null,
    snippet: short(row.snippet ?? row.summary ?? row.body ?? "", 240),
  };
}

function dedupe(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const key = item.path || `${item.title}\u0000${item.snippet}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/**
 * 调用方的 client 也可能是注入的（测试 / 别的契约实现）。它抛出来的错同样只能
 * 变成一条 skipped ——「读不到记忆」永远不是「这一轮值守失败」的理由。
 */
async function safeCall(client, name, args) {
  try {
    return await client.call(name, args);
  } catch (err) {
    return { ok: false, reason: "memory-unreachable", detail: short(err?.message ?? err, 160) };
  }
}

/**
 * 轮前检索：fd-memory 两腿（关键词 + 本岗近期值守页）+ 知库一腿。
 *
 * 永忆两腿走两把不同的尺：`memory_query` 找的是「与本次 duty 相关的历史」，
 * `memory_recent` 按 `metadata.kind=steward-duty` 找的是「本岗前几天自己下的判词」。
 * 只有后者能回答「和昨天比有什么变化」，所以两条都要。
 *
 * 绝不抛出：每一腿失败各记一条 skipped，其余腿的结果照常返回。
 */
export async function recallDutyContext({
  duty,
  role,
  token,
  url,
  env = process.env,
  fetchImpl,
  client,
  knowledge,
  limit = RECALL_LIMIT,
  timeoutMs = MCP_TIMEOUT_MS,
} = {}) {
  const out = { memories: [], knowledge: [], skipped: [] };
  const dutyId = trimmed(duty) || "duty";
  const roleId = trimmed(role) || "role";

  if (!trimmed(token)) {
    out.skipped.push({ source: "fd-memory", reason: "no-role-token" });
  } else {
    const mem = client ?? createMemoryClient({ url: resolveMemoryUrl({ url, env }), token, fetchImpl, timeoutMs });
    const query = await safeCall(mem, "memory_query", { q: `${dutyId} 值守 ${roleId}`, limit });
    if (query.ok) {
      const rows = Array.isArray(query.value?.results) ? query.value.results : [];
      for (const row of rows) {
        const item = normalizeMemoryRow(row, "query");
        if (item) out.memories.push(item);
      }
      // 分母要真：搜索被截断时如实记下，读者才知道「还有更多」。
      if (query.value?.truncated === true) out.skipped.push({ source: "fd-memory", leg: "memory_query", reason: "truncated", detail: `total=${query.value?.total ?? "?"}` });
    } else {
      out.skipped.push({ source: "fd-memory", leg: "memory_query", reason: query.reason, detail: query.detail });
    }

    const recent = await safeCall(mem, "memory_recent", { limit, filter: { metadata: { kind: DUTY_PAGE_KIND } } });
    if (recent.ok) {
      const rows = Array.isArray(recent.value?.pages) ? recent.value.pages : [];
      for (const row of rows) {
        const item = normalizeMemoryRow(row, "recent");
        if (item) out.memories.push(item);
      }
    } else {
      out.skipped.push({ source: "fd-memory", leg: "memory_recent", reason: recent.reason, detail: recent.detail });
    }
    out.memories = dedupe(out.memories).slice(0, RECALL_MAX);
  }

  if (typeof knowledge?.search === "function") {
    try {
      const found = await knowledge.search(`${dutyId} 值守`, { limit });
      const rows = Array.isArray(found) ? found : Array.isArray(found?.results) ? found.results : [];
      for (const row of rows) {
        const item = normalizeMemoryRow(row, "knowledge");
        if (item) out.knowledge.push({ title: item.title, path: item.path, snippet: item.snippet });
      }
      out.knowledge = dedupe(out.knowledge).slice(0, RECALL_MAX);
    } catch (err) {
      out.skipped.push({ source: "fd-knowledge", reason: "knowledge-unreachable", detail: short(err?.message ?? err, 160) });
    }
  } else {
    // 知库没有 HTTP 检索面：本轮的知识访问由 ACP 会话里的 library 义务行承担，
    // 轮前检索这一腿如实写「没有 client」，而不是假装查过。
    out.skipped.push({ source: "fd-knowledge", reason: "no-knowledge-client" });
  }

  return out;
}

/**
 * 把 recall 结果压成有界的一段（≤ maxChars）。空内容返回空串——prompt 里不留
 * 一个空的「已有记忆」标题，那会让人以为查过且查到了空。
 */
export function formatMemoryContext({ memories = [], knowledge = [] } = {}, maxChars = DEFAULT_READ_BUDGET) {
  const budget = Number(maxChars) > 0 ? Number(maxChars) : DEFAULT_READ_BUDGET;
  const lines = [];
  let used = 0;
  let truncated = false;

  const push = (line) => {
    if (used + line.length + 1 > budget) { truncated = true; return false; }
    lines.push(line);
    used += line.length + 1;
    return true;
  };

  if (memories.length > 0) {
    if (!push("### 值守记忆（本岗近期结论）")) return "";
    for (const item of memories) {
      const ref = item.path ? `（${item.path}）` : "";
      if (!push(`- ${item.title}${item.snippet ? `：${item.snippet}` : ""}${ref}`)) break;
    }
  }
  if (!truncated && knowledge.length > 0) {
    if (!push("### 知库条目")) return "";
    for (const item of knowledge) {
      const ref = item.path ? `（${item.path}）` : "";
      if (!push(`- ${item.title}${item.snippet ? `：${item.snippet}` : ""}${ref}`)) break;
    }
  }
  if (lines.length === 0) return "";
  if (truncated) lines.push(`- 已按 read.budget=${budget} 截断`);
  return lines.join("\n");
}

// ── 轮后 record ────────────────────────────────────────────────────────────

/**
 * 「这条判词能不能归档」的判据，单独导出以便调用方在写之前就问一次。
 * `unknown` 不是结论、契约失败不是判词——两者都不写永忆。
 */
export function dutyReportIsRecordable(report) {
  if (!isObj(report)) return { ok: false, reason: "not-recordable", detail: "no report" };
  if (report.validated !== true) return { ok: false, reason: "not-recordable", detail: "contract not validated" };
  if (!RECORDABLE_STATUSES.includes(report.status)) return { ok: false, reason: "not-recordable", detail: `status=${report.status}` };
  return { ok: true };
}

function reportStamp(now) {
  const d = new Date(now);
  const p2 = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
}

/** 值守判词页的正文；标题与 metadata 分开构造，正文永远带得上报告路径。 */
export function buildDutyMemoryPage({ duty, role, report, reportPath, now = Date.now() }) {
  const status = String(report?.status ?? "unknown");
  const summary = shortened(report?.summary, 1200);
  const changes = Array.isArray(report?.changes) ? report.changes.map((c) => String(c)).filter(Boolean) : [];
  const evidence = Array.isArray(report?.evidence) ? report.evidence : [];
  const body = [
    `# 值守判词：${duty} / ${status}`,
    "",
    `- duties: ${duty}`,
    `- role: ${role}`,
    `- status: ${status}`,
    `- run_at: ${new Date(now).toISOString()}`,
    `- report: ${reportPath ?? "(未落盘)"}`,
    "",
    "## summary",
    summary || "(空)",
    "",
    "## changes",
    changes.length > 0 ? changes.map((c) => `- ${c}`).join("\n") : "- （本轮无变化）",
    "",
    "## evidence",
    evidence.length > 0
      ? evidence.slice(0, 8).map((e) => `- \`${short(e?.command ?? "", 160)}\` → ${short(e?.result ?? "", 240)}`).join("\n")
      : "- （无）",
  ].join("\n");
  return {
    title: `值守 ${duty} ${status} ${reportStamp(now)}`,
    body,
    args: {
      title: `值守 ${duty} ${status} ${reportStamp(now)}`,
      body,
      type: "note",
      tags: ["steward-duty", String(duty), status].slice(0, 5),
      metadata: {
        kind: DUTY_PAGE_KIND,
        duty: String(duty),
        role: String(role),
        status,
        report_path: reportPath ? String(reportPath) : null,
        run_at: new Date(now).toISOString(),
      },
    },
  };
}

function shortened(value, max) {
  const s = String(value ?? "").trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/**
 * 轮后写永忆页。
 *
 * 门：`validated === true && status ∈ {healthy, issue}`。其余一律 `written:false`
 * 并把原因写进 skipped —— 调用方据此把 report.memory.written 写成 false，
 * 不能把「没写」写成「写了」，更不能因此翻转判词。
 */
export async function recordDutyReport({
  duty,
  role,
  token,
  url,
  env = process.env,
  fetchImpl,
  client,
  report,
  reportPath = null,
  now = Date.now(),
  timeoutMs = MCP_TIMEOUT_MS,
} = {}) {
  const gate = dutyReportIsRecordable(report);
  if (!gate.ok) return { written: false, page: null, skipped: [{ source: "fd-memory", reason: gate.reason, detail: gate.detail }] };
  if (!trimmed(token)) return { written: false, page: null, skipped: [{ source: "fd-memory", reason: "no-role-token" }] };

  const page = buildDutyMemoryPage({ duty, role, report, reportPath, now });
  const mem = client ?? createMemoryClient({ url: resolveMemoryUrl({ url, env }), token, fetchImpl, timeoutMs });
  const res = await safeCall(mem, "memory_write_page", page.args);
  if (!res.ok) return { written: false, page: null, skipped: [{ source: "fd-memory", reason: res.reason, detail: res.detail }] };
  return { written: true, page: trimmed(res.value?.path) || null, skipped: [] };
}
