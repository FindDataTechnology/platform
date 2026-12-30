// ── Facet 云端 remote provider（local-first 的云端供给源）────────────────────
//
// 本地是主产品壳；云端不是平行站点，而是一个可禁用、可替换的 remote provider：
//   provider = remote:facet-cloud（kind: "remote"）
//     → 只读 views（介绍 / 智能体市场 / 素材目录 / 领域方案 / 使用指南）
//
// 本地核心面（对话 / 基础层 / 看板 / 团队 / 权限）不依赖这个 provider；
// 禁用后 views 为空、壳层隐藏云端入口。连接状态来自对 `<endpoint>/api/health`
// 的轻量探测（1.2s 超时、30s 缓存），探测不到时如实标 unreachable，不伪装离线可用。

export const CLOUD_PROVIDER_ID = "remote:facet-cloud";
export const CLOUD_DEFAULT_ENDPOINT = "https://facet.finddatatech.cloud";
export const CLOUD_PROVIDER_STATUSES = Object.freeze(["connected", "configured", "unreachable", "disabled"]);

/** 云端只读视图声明（provider 声明的 capability；locale 标签仍由壳层按 view id 取）。 */
export const CLOUD_VIEW_DEFS = Object.freeze([
  Object.freeze({
    id: "intro",
    view: "intro",
    title: "介绍",
    description: "平台介绍：本地工作台与云端供给的关系",
    href: "#/",
  }),
  Object.freeze({
    id: "packs",
    view: "packs",
    title: "智能体市场",
    description: "浏览与订阅云端发布的智能体功能集",
    href: "#/packs",
  }),
  Object.freeze({
    id: "catalog",
    view: "catalog",
    title: "素材目录",
    description: "按物种浏览 MCP、技能与素材",
    href: "#/catalog",
  }),
  Object.freeze({
    id: "domains",
    view: "domains",
    title: "领域方案",
    description: "按领域查看可复用的方案与模板",
    href: "#/domains",
  }),
  Object.freeze({
    id: "objects",
    view: "objects",
    title: "方案对象",
    description: "查看可版本化、可迭代的方案对象与模板版本",
    href: "#/objects",
  }),
  Object.freeze({
    id: "docs",
    view: "docs",
    title: "使用指南",
    description: "命令、接口与操作说明",
    href: "#/docs",
  }),
]);

const trimBase = (value) => String(value || "").trim().replace(/\/+$/, "");
const errorText = (err) => String(err?.message ?? err ?? "unknown error").slice(0, 200);

export function cloudProviderConfig(env = process.env) {
  const disabledFlag = String(env?.FACET_CLOUD_DISABLED ?? "").trim().toLowerCase();
  const mode = String(env?.FACET_CLOUD_PROVIDER ?? "").trim().toLowerCase();
  const disabled =
    ["1", "true", "yes", "on", "off", "disabled"].includes(disabledFlag) ||
    ["off", "0", "false", "disabled", "none"].includes(mode);
  const endpoint = trimBase(env?.FACET_CLOUD_URL || env?.PLAZA_SITE_BASE || CLOUD_DEFAULT_ENDPOINT);
  return { enabled: !disabled, disabled, endpoint };
}

/**
 * 把探测结果 / 开关状态组装成 capability registry 的 remote provider 声明。
 * - disabled → 无 views（本地壳层据此隐藏云端入口）
 * - 未探测（probeResult=null）→ configured（只说明已配置，不冒充已连通）
 * - 探测成功 → connected；失败/超时 → unreachable
 */
export function buildCloudRemoteProvider({ env = process.env, endpoint = "", probeResult = null } = {}) {
  const cfg = cloudProviderConfig(env);
  const base = {
    id: CLOUD_PROVIDER_ID,
    kind: "remote",
    name: "Facet 云端",
    englishName: "Facet Cloud",
    description: "云端只读导览与生态市场（可作为插件禁用；本地核心功能不依赖它）",
    endpoint: trimBase(endpoint || cfg.endpoint),
    readOnly: true,
  };
  if (!cfg.enabled) {
    return { ...base, status: "disabled", checkedAt: null, latencyMs: null, error: null, views: [] };
  }
  const status = probeResult ? (probeResult.ok ? "connected" : "unreachable") : "configured";
  const checkedAt = probeResult?.checkedAt ?? null;
  return {
    ...base,
    status,
    checkedAt,
    latencyMs: Number.isFinite(probeResult?.latencyMs) ? probeResult.latencyMs : null,
    error: probeResult && !probeResult.ok ? (probeResult.error || `http_${probeResult.statusCode ?? "error"}`) : null,
    views: CLOUD_VIEW_DEFS.map((v) => ({ ...v, readOnly: true })),
  };
}

// 同一进程里 overview 与 /api/cloud-provider 共用一份探测缓存，避免每次调用
// 都去等云端；失败结果也缓存 30s，断网时不会把本地页面拖慢。
const probeCache = new Map();

export function clearCloudProbeCache() {
  probeCache.clear();
}

export async function probeCloudHealth(
  endpoint,
  { fetchImpl = fetch, timeoutMs = 1200, cacheTtlMs = 30_000, nowMs = () => Date.now() } = {},
) {
  const base = trimBase(endpoint);
  const startedWall = nowMs();
  if (!base) {
    return { ok: false, statusCode: null, error: "endpoint_not_configured", checkedAt: new Date(startedWall).toISOString(), latencyMs: 0 };
  }
  const cached = probeCache.get(base);
  if (cached && nowMs() - cached.fetchedAtMs < cacheTtlMs) return cached.result;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = nowMs();
  try {
    const res = await fetchImpl(`${base}/api/health`, {
      method: "GET",
      signal: controller.signal,
      headers: { accept: "application/json" },
    });
    const elapsed = Math.max(0, Math.round(nowMs() - started));
    const ok = Boolean(res?.ok);
    const result = {
      ok,
      statusCode: Number.isInteger(res?.status) ? res.status : null,
      error: ok ? null : `http_${res?.status ?? "error"}`,
      checkedAt: new Date(nowMs()).toISOString(),
      latencyMs: elapsed,
    };
    probeCache.set(base, { fetchedAtMs: nowMs(), result });
    return result;
  } catch (err) {
    const elapsed = Math.max(0, Math.round(nowMs() - started));
    const aborted = err?.name === "AbortError";
    const result = {
      ok: false,
      statusCode: null,
      error: aborted ? "timeout" : errorText(err),
      checkedAt: new Date(nowMs()).toISOString(),
      latencyMs: elapsed,
    };
    probeCache.set(base, { fetchedAtMs: nowMs(), result });
    return result;
  } finally {
    clearTimeout(timer);
  }
}

export function registerCloudProviderRoutes(app, { env = process.env, probeFn = probeCloudHealth } = {}) {
  app.get("/api/cloud-provider", async (_req, res) => {
    const cfg = cloudProviderConfig(env);
    let probeResult = null;
    if (cfg.enabled && typeof probeFn === "function") {
      try {
        probeResult = await probeFn(cfg.endpoint);
      } catch (err) {
        probeResult = { ok: false, error: errorText(err), checkedAt: null, latencyMs: null };
      }
    }
    const provider = buildCloudRemoteProvider({ env, probeResult });
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, provider });
  });
}