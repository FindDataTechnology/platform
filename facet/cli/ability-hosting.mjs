// ── 能力放哪：一个能力，三种放法（ability-hosting/1）──────────────────────────
//
// 背景（2027-01-02 用户判断）：能力层（永忆 fd-memory、知库 library、主理人 steward、
// 蓝图构造师、团队架构师…）不是「装一个包就自带」的东西，它要有个地方跑、有个地方存。
// 用户明确要三块，不是一块：
//   ① 我们托管   —— 线上存储/记忆服务，客户零部署；因为存储重，必须有配额与计量
//   ② 客户本机   —— compose / 壹座，单用户，数据不出机器
//   ③ 客户服务器 —— 客户自己的服务器/集群，多用户，他来运维
//
// 三种放法在定义层是同一件事：pack manifest 只写逻辑名（`registryName: "fd-memory"`），
// 部署层把逻辑名解析成真实端点。这个「部署层」已经存在——`ability-endpoints/1`
// （facet/cli/ability-endpoints.mjs，ACP 会话启动时读它）。缺的是**给人用的入口**：
// 此前只能手改 `~/.facet/ability-endpoints.json`，而且没人告诉你「你写的这一条属于哪种放法」。
//
// 本模块只做三件事，全是纯函数：
//   · planAbilitySet   —— 把「我要把 X 放在 local/self/managed」翻译成对注册表的增/删；
//   · applyAbilitySet / removeAbility   —— 对文档做不可变改写；
//   · describeAbilityRows —— 列出每个能力当前落在哪、来源是什么。
//
// 纪律：
//   · **managed 必须带令牌**。门在能力与工具级：没登录的端点不给挂（用户的排序是「门 > 价值 > 钱」）。
//   · **local 就是把覆盖删掉**，回落到同机默认装配（永忆 127.0.0.1:49375 / 知库本机 stdio
//     脚本）。不能把 local 写成一条 http 覆盖，否则会顶掉 stdio 的知库。
//   · 不猜端点。缺 url / url 不是 http(s) / 非托管却没令牌 → 报错，不落盘。

import {
  ABILITY_ENDPOINTS_SCHEMA,
  normalizeAbilityEndpoint,
} from "./ability-endpoints.mjs";

export const ABILITY_MODES = Object.freeze(["local", "self", "managed"]);

export const ABILITY_MODE_LABEL = Object.freeze({
  local: "本机（同机进程 / 本机 stdio）",
  self: "客户自己的服务器（自建网关）",
  managed: "我们托管（线上端点 + 令牌）",
});

/** 平台义务能力的本机默认面：没有覆盖时它们就在这里。 */
export const LOCAL_DEFAULTS = Object.freeze({
  "fd-memory": { kind: "http", value: "http://127.0.0.1:49375/mcp" },
  library: { kind: "stdio", value: "server/library-mcp.js（本机脚本）" },
});

function trimmed(value) {
  return typeof value === "string" ? value.trim() : "";
}

function isHttpUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

export function isAbilityMode(value) {
  return ABILITY_MODES.includes(trimmed(value));
}

/**
 * 「把这个能力放在这个形态」→ 注册表变更计划。纯函数，不读盘不写盘。
 *
 * @returns {{ok:true, mode, name, remove:boolean, entry?:object, note?:string, warnings:string[]}
 *          |{ok:false, error:string}}
 */
export function planAbilitySet({ name, mode, url, token, tokenEnv, env = process.env } = {}) {
  const ability = trimmed(name);
  const shape = trimmed(mode);
  const warnings = [];
  if (!ability) return { ok: false, error: "需要能力名（例如 fd-memory）" };
  if (!isAbilityMode(shape)) {
    return { ok: false, error: `--mode 只接受 ${ABILITY_MODES.join("|")}（收到 ${shape || "空"}）` };
  }

  if (shape === "local") {
    const dflt = LOCAL_DEFAULTS[ability];
    if (trimmed(url) || trimmed(token) || trimmed(tokenEnv)) {
      warnings.push("local 形态不需要 --url/--key：这一形态就是删除覆盖、回落到同机默认装配。");
    }
    return {
      ok: true,
      name: ability,
      mode: shape,
      remove: true,
      note: dflt
        ? `回落到同机默认：${dflt.kind === "http" ? dflt.value : dflt.value}`
        : "本机默认装配里没有这个能力——删掉覆盖后它就没有端点了，装它的包会「技能在、工具不在」。",
      warnings,
    };
  }

  const rawUrl = trimmed(url);
  if (!rawUrl) {
    return {
      ok: false,
      error: shape === "managed"
        ? "托管形态需要 --url：托管端点上不上线是事实问题，不猜域名。先用 --mode self 指到你自己起的网关。"
        : "自建形态需要 --url（你服务器上网关的 MCP 地址，如 http://<host>:<port>/mcp/<name>）",
    };
  }
  if (!isHttpUrl(rawUrl)) return { ok: false, error: `--url 必须是 http/https MCP 地址（收到 ${rawUrl}）` };

  const tokenValue = trimmed(token);
  const tokenEnvName = trimmed(tokenEnv);
  if (shape === "managed" && !tokenValue && !tokenEnvName) {
    return { ok: false, error: "托管形态必须带令牌（--key <wgk-…> 或 --token-env <ENV>）：门在能力与工具级，没登录不挂端点。" };
  }
  if (tokenValue && tokenEnvName) warnings.push("同时给了 --key 与 --token-env：优先用环境变量，明文令牌不落盘。");

  const entry = { url: rawUrl };
  if (tokenEnvName) entry.tokenEnv = tokenEnvName;
  else if (tokenValue) entry.token = tokenValue;

  // 用同一套归一逻辑先验一遍，保证写进文件的形状和读回时的形状一致。
  const norm = normalizeAbilityEndpoint(entry, { env: env ?? {} });
  if (!norm.ok) return { ok: false, error: `端点不合法：${norm.reason}` };

  return {
    ok: true,
    name: ability,
    mode: shape,
    remove: false,
    entry,
    note:
      shape === "managed"
        ? "托管形态：客户机只连 URL + 令牌，数据落在托管侧。配额与计量在服务端，不在本机。"
        : "自建形态：端点由客户自己运维；我们不接触数据。",
    warnings,
  };
}

function emptyDoc() {
  return { schema: ABILITY_ENDPOINTS_SCHEMA, endpoints: {} };
}

/** 不可变写入：返回新文档（顺带保留文档里我们不懂的其它键）。 */
export function applyAbilitySet(doc, plan) {
  const base = doc && typeof doc === "object" && !Array.isArray(doc) ? { ...doc } : emptyDoc();
  const endpoints = { ...(base.endpoints && typeof base.endpoints === "object" ? base.endpoints : {}) };
  if (plan.remove) delete endpoints[plan.name];
  else endpoints[plan.name] = { ...plan.entry, mode: plan.mode };
  return { ...base, schema: base.schema || ABILITY_ENDPOINTS_SCHEMA, endpoints };
}

/** 空文档时不要留下 `{"schema":…,"endpoints":{}}` 这种看起来像配过的东西。 */
export function isDocEmpty(doc) {
  return !doc || typeof doc !== "object" || Object.keys(doc.endpoints ?? {}).length === 0;
}

/**
 * 列出每个能力现在落在哪。
 * 行来源优先级：注册表覆盖（带 mode）> 同机默认。
 */
export function describeAbilityRows({ endpoints = {}, names = [] } = {}) {
  const wanted = new Set([...Object.keys(endpoints ?? {}), ...names]);
  const rows = [];
  for (const name of wanted) {
    const entry = endpoints?.[name];
    if (entry && typeof entry === "object" && trimmed(entry.url)) {
      rows.push({
        name,
        source: "override",
        mode: isAbilityMode(entry.mode) ? entry.mode : "self",
        url: trimmed(entry.url),
        auth: entry.token || entry.tokenEnv || entry.headerEnv ? "yes" : "no",
      });
      continue;
    }
    const dflt = LOCAL_DEFAULTS[name];
    rows.push({
      name,
      source: dflt ? "local-default" : "none",
      mode: dflt ? "local" : null,
      url: dflt ? dflt.value : null,
      auth: "no",
    });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * 探测一个 MCP 端点的真实健康状况。
 *
 * 为什么不能只看 initialize：2027-01-02 实测 `https://mcp.finddatatech.cloud/<任意名字>/mcp`
 * 的 initialize 一律 200（serverInfo 里还带着你给的名字），但 `tools/list` 立刻报
 * 「未知 server：xxx」。只看握手会把「门开了但屋里没人」当成连上了。
 *
 * @param {{url:string, headers?:object, fetchImpl?:Function, timeoutMs?:number}} input
 * @returns {Promise<{state:"ok"|"empty"|"auth"|"unreachable"|"fake-handshake"|"malformed",
 *                    serverInfo?:object, toolCount?:number, httpStatus?:number, detail:string}>}
 */
export async function probeAbilityEndpoint({ url, headers = {}, fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  const target = trimmed(url);
  if (!target) return { state: "malformed", detail: "没有端点地址" };
  const headerMap = { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers };
  const call = async (body) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      return await fetchImpl(target, { method: "POST", headers: headerMap, body: JSON.stringify(body), signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
  };
  let initRes;
  try {
    initRes = await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "facet-ability-probe", version: "1" } } });
  } catch (err) {
    return { state: "unreachable", detail: `连不上：${err?.name === "AbortError" ? "超时" : err?.message ?? "unknown"}` };
  }
  if (initRes.status === 401 || initRes.status === 403) return { state: "auth", httpStatus: initRes.status, detail: "端点要求认证（没带令牌或令牌无效）" };
  if (!initRes.ok) return { state: "unreachable", httpStatus: initRes.status, detail: `初始化返回 HTTP ${initRes.status}` };
  const initJson = await initRes.json().catch(() => null);
  const serverInfo = initJson?.result?.serverInfo ?? null;
  if (!serverInfo) return { state: "malformed", httpStatus: initRes.status, detail: "初始化没有返回 serverInfo" };

  let listRes;
  try {
    listRes = await call({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
  } catch (err) {
    return { state: "unreachable", serverInfo, detail: `工具面不可达：${err?.message ?? "unknown"}` };
  }
  const listJson = await listRes.json().catch(() => null);
  if (listJson?.error) {
    return { state: "fake-handshake", serverInfo, httpStatus: listRes.status, detail: `握手成功但工具面报错：${listJson.error.message ?? listJson.error.code}` };
  }
  const tools = listJson?.result?.tools;
  if (!Array.isArray(tools)) return { state: "malformed", serverInfo, detail: "tools/list 没有返回 tools 数组" };
  return { state: tools.length > 0 ? "ok" : "empty", serverInfo, toolCount: tools.length, detail: tools.length > 0 ? `可用，${tools.length} 个工具` : "连着但没有工具" };
}
