// ── 网关目录源（fd-mcp-gateway，openspec: facet-gateway-catalog）──────────────
//
// 本地优先组合源的「第 ③ 层远程」多了一个来源：不再只能是 fd-mcp-registry，
// 也可以是自有的本地优先 MCP 网关 fd-mcp-gateway 的 HTTP API：
//
//   GET <gatewayUrl>/api/servers → { servers: [{name, description, transport, url,
//                                           enabled, tags, …}], total }
//
// 为什么是网关：registry 是为人造的多库控制台，用户本地起不了；网关是单进程
// + 单库，本地和云端同码同命令（见 fd-mcp-gateway/README.md）。facet 的目录面
// 因此可以在「本地起 gateway」时直接读它。
//
// 纪律（与 mcp-catalog-local 同一条）：
//   · 投影必须走 speciesEntry（唯一字段出口）→ 18 键物种形状与 registry mapServer 同形，
//     消费方（卡片/搜索/深度视图）不感知来源差异；origin 标 "gateway"；
//   · 端点一律 `<gatewayUrl>/mcp/<name>`（单 server 直通，工具名不加前缀）；
//     http 后端 = deployment "remote"，stdio 后端 = "local"；
//   · **last-good**：拉失败保留上一次成功的条目（state=unavailable + reason），
//     从没成功过才是空；空目录（0 条）记 unavailable，不算成功；
//   · 未配置 gatewayUrl 时**不发请求**（state=skipped），与零依赖判据一致。

import { speciesEntry, MCP_SPECIES_FIELDS } from "./mcp-catalog-local.js";

export const GATEWAY_ORIGIN = "gateway";
export const SOURCE_GATEWAY = "gateway";

/** 单 server 直通端点：`<gatewayUrl>/mcp/<name>`（与 fd-mcp-gateway 的 /mcp/<server> 一致）。 */
export function gatewayServerEndpoint(gatewayUrl, name) {
  return `${String(gatewayUrl || "").replace(/\/+$/, "")}/mcp/${encodeURIComponent(name)}`;
}

/** 网关 /api/servers 行 → catalog mcp 物种条目（18 键，走 speciesEntry）。 */
export function projectGatewayServers(servers = [], { gatewayUrl = "" } = {}) {
  const out = [];
  for (const s of Array.isArray(servers) ? servers : []) {
    if (!s || typeof s !== "object" || typeof s.name !== "string" || !s.name) continue;
    if (s.enabled === false) continue;
    const tags = Array.isArray(s.tags) ? s.tags.map((t) => String(t)) : [];
    out.push(
      speciesEntry({
        name: s.name,
        displayName: s.name,
        description: typeof s.description === "string" ? s.description : "",
        category: tags[0] || "Gateway",
        endpoint: gatewayServerEndpoint(gatewayUrl, s.name),
        installInstructions: "Served through fd-mcp-gateway. Fill in your gateway access token.",
        origin: GATEWAY_ORIGIN,
        tags,
        deployment: s.transport === "http" ? "remote" : s.transport === "stdio" ? "local" : null,
      }),
    );
  }
  return out;
}

/**
 * 网关目录源的 last-good 快照缓存。
 *
 * 目录读面是同步的（composeCatalogSources 的 remoteEntriesFn 同步调用），
 * 所以拉取（async）与读（sync）分开：`refresh()` 拉一次，`entries()`/`state()` 读缓存；
 * `ensureFresh()` 在超过 ttl 时顺手触发一次刷新（不阻塞读面）。
 */
export function createGatewayCatalogSource({
  gatewayUrl = "",
  token = "",
  fetchImpl = (...args) => fetch(...args),
  ttlMs = 30_000,
  timeoutMs = 8_000,
  now = () => Date.now(),
} = {}) {
  const base = String(gatewayUrl || "").trim().replace(/\/+$/, "");
  let state = {
    entries: [],
    status: base ? "idle" : "skipped",
    reason: base ? null : "FD_GATEWAY_URL not configured",
    at: null,
    count: 0,
  };
  let inflight = null;

  async function refresh() {
    if (!base) return state;
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        const headers = { Accept: "application/json" };
        if (token) headers.Authorization = `Bearer ${token}`;
        const res = await fetchImpl(`${base}/api/servers`, {
          headers,
          signal: typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(timeoutMs) : undefined,
        });
        if (!res || !res.ok) throw new Error(`HTTP ${res?.status ?? "?"} for /api/servers`);
        const doc = await res.json();
        const servers = Array.isArray(doc?.servers) ? doc.servers : Array.isArray(doc) ? doc : [];
        const entries = projectGatewayServers(servers, { gatewayUrl: base });
        state = {
          entries,
          status: entries.length > 0 ? "ok" : "unavailable",
          reason: entries.length > 0 ? null : "gateway /api/servers is empty",
          at: now(),
          count: entries.length,
        };
      } catch (err) {
        // last-good：失败不清掉上一次成功的条目，只把状态标 unavailable + 原因。
        state = {
          entries: state.entries ?? [],
          status: "unavailable",
          reason: String(err?.message ?? err),
          at: state.at,
          count: state.entries?.length ?? 0,
        };
      } finally {
        inflight = null;
      }
      return state;
    })();
    return inflight;
  }

  function ensureFresh() {
    if (base && !inflight && now() - (state.at ?? 0) >= ttlMs) void refresh();
    return state;
  }

  return {
    configured: Boolean(base),
    refresh,
    ensureFresh,
    entries: () => state.entries,
    state: () => ({ ...state }),
  };
}

/** 物种契约自检：网关投影的字段集必须 == MCP_SPECIES_FIELDS（测试与探针共用）。 */
export function gatewaySpeciesFieldSet() {
  return [...MCP_SPECIES_FIELDS].sort();
}