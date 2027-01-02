// ── 端口被占时，说清楚是谁占着 ───────────────────────────────────────────────
//
// 2027-01-02 本机实证：broker 起不来，日志只有一句
// `[gateway] uncaught exception: listen EADDRINUSE 0.0.0.0:3155`，
// 既没说是谁占着，也没说 127.0.0.1 上有没有人在听——tailnet 上
// `tailscale serve` 把尾网地址上的同一个端口也占着，从这句里完全看不出来。
//
// 这里只回答一个运维问题："占着我这个端口的，是不是另一个 FACET？"
//   · 回环上 /api/health 答 service=facet  → 另一个 FACET 实例（带 buildSha）
//   · 端口连得上但不像 FACET              → 别的进程/端口转发（例如 tailscale serve）
//   · 回环上根本连不上                    → 只是别的地址被占了（很可能就是尾网监听）
//
// 只做诊断，不改绑定策略：真正该不该绑全网卡由 HOST 决定。

const DEFAULT_TIMEOUT_MS = 800;

/**
 * @param {number} port
 * @param {{host?: string, timeoutMs?: number, fetchImpl?: typeof fetch}} [opts]
 * @returns {Promise<{kind:"facet"|"listening"|"closed", detail:string}>}
 */
export async function describePortHolder(port, opts = {}) {
  const host = opts.host && opts.host !== "0.0.0.0" ? opts.host : "127.0.0.1";
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const doFetch = opts.fetchImpl ?? globalThis.fetch;
  if (typeof doFetch !== "function") return { kind: "closed", detail: `端口 ${port}：无 fetch，无法探测` };
  const url = `http://${host.includes(":") ? `[${host}]` : host}:${port}/api/health`;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await doFetch(url, { signal: ac.signal });
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (body && body.service === "facet") {
      const sha = typeof body.buildSha === "string" ? body.buildSha.slice(0, 12) : "unknown";
      return { kind: "facet", detail: `端口 ${port} 上是另一个 FACET 实例（buildSha=${sha}）——先停掉它，或换 PORT` };
    }
    return { kind: "listening", detail: `端口 ${port} 上有进程在听但不是 FACET（HTTP ${res.status}）——可能是端口转发或别的服务` };
  } catch {
    return { kind: "closed", detail: `回环 ${host}:${port} 没人在听——端口是被别的地址占着（本机有 tailscale serve 时，尾网地址也会听同一个端口）` };
  } finally {
    clearTimeout(timer);
  }
}

/** 把诊断结果压成一行，供 onFatal / 启动日志复用。 */
export async function explainBindFailure(err, { port, host, ...rest } = {}) {
  const base = `[facet] bind ${host ?? "0.0.0.0"}:${port} 失败：${err?.message ?? err}`;
  if (!err || err.code !== "EADDRINUSE") return base;
  const holder = await describePortHolder(port, { host, ...rest });
  const hint = host ? "" : "；未设 HOST 时会绑全网卡，建议设 HOST=127.0.0.1";
  return `${base}\n[facet] 占用诊断：${holder.detail}${hint}`;
}
