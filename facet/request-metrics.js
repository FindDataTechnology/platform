// In-process request metrics recorder for the facet broker (L1-platform).
//
// Pure Node builtins, no deps: a tiny ring buffer of finished /api/* responses
// (excluding the health/metrics probes themselves and SSE streams), exposed
// via GET /api/metrics and consumed by lib/facet-platform-collector.js.

const round = (n, d = 2) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null);

export function createRequestMetrics({
  now = () => Date.now(),
  windowMs = 5 * 60_000,
  maxSamples = 5000,
  ignorePaths = ["/api/health", "/api/metrics"],
} = {}) {
  const samples = [];
  let total = 0;

  function record({ at, ms, status, path, contentType }) {
    if (String(contentType ?? "").includes("text/event-stream")) return false;
    total += 1;
    samples.push({ at, ms: Math.max(0, Number(ms) || 0), status: Number(status) || 0, path: String(path ?? "") });
    if (samples.length > maxSamples) samples.splice(0, samples.length - maxSamples);
    return true;
  }

  function middleware() {
    return (req, res, next) => {
      const p = String(req.path ?? req.url ?? "").split("?")[0];
      if (!p.startsWith("/api/") || ignorePaths.includes(p)) return next();
      const started = now();
      res.on("finish", () => {
        record({ at: now(), ms: now() - started, status: res.statusCode, path: p, contentType: typeof res.getHeader === "function" ? res.getHeader("content-type") : null });
      });
      next();
    };
  }

  function snapshot(at = now()) {
    const cut5 = at - windowMs;
    const cut1 = at - 60_000;
    const win5 = samples.filter((s) => s.at >= cut5);
    const win1 = win5.filter((s) => s.at >= cut1);
    const errors5m = win5.filter((s) => s.status >= 500).length;
    const durs = win5.map((s) => s.ms).sort((a, b) => a - b);
    const pct = (q) => (durs.length ? round(durs[Math.min(durs.length - 1, Math.floor(q * durs.length))]) : null);
    return {
      requestsTotal: total,
      requests1m: win1.length,
      qps1m: round(win1.length / 60),
      requests5m: win5.length,
      errors5m,
      errorRate5m: win5.length ? round(errors5m / win5.length, 4) : null,
      latencyP50Ms: pct(0.5),
      latencyP95Ms: pct(0.95),
      latencyAvgMs: durs.length ? round(durs.reduce((a, b) => a + b, 0) / durs.length) : null,
      windowMs,
      maxSamples,
    };
  }

  return { middleware, snapshot, record, size: () => samples.length };
}