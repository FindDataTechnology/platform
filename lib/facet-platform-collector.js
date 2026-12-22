// ── Facet platform (L1) runtime collector: broker liveness, HTTP QPS/error rate/latency, RSS, error-log counts ──
//
// Collects from the local facet broker: GET /api/health, GET /api/metrics
// (in-process recorder added in facet/request-metrics.js), plus OS probes for
// the listening PID and the broker error log. Every dependency is injectable
// so tests stay hermetic (no network, no broker, no subprocess).

import http from "node:http";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const round = (n, d = 2) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null);

function httpGetJson(url, timeoutMs = 1500) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const latencyMs = Date.now() - started;
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { /* non-JSON body */ }
        resolve({ status: res.statusCode, json, latencyMs });
      });
    });
    req.on("timeout", () => req.destroy(new Error(`timeout after ${timeoutMs}ms: ${url}`)));
    req.on("error", reject);
  });
}

function defaultLookupPid(port) {
  try {
    const out = execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] });
    const pid = Number(String(out).trim().split(/\s+/)[0]);
    return Number.isFinite(pid) && pid > 0 ? pid : null;
  } catch { return null; }
}

function parseEtime(s) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(String(s ?? "").trim());
  if (!m) return null;
  return (Number(m[1] ?? 0) * 86400) + (Number(m[2] ?? 0) * 3600) + (Number(m[3]) * 60) + Number(m[4]);
}

function defaultReadProc(pid) {
  try {
    const out = execFileSync("ps", ["-o", "rss=,etime=", "-p", String(pid)], { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }).trim();
    const [rssKb, etime] = out.split(/\s+/);
    const rss = Number(rssKb);
    return { rssBytes: Number.isFinite(rss) && rss > 0 ? rss * 1024 : null, uptimeSec: parseEtime(etime) };
  } catch { return null; }
}

function defaultReadLog(path) {
  try { return readFileSync(path, "utf8"); } catch { return null; }
}

const ERROR_LINE = /error|exception|fatal|unhandled|enoent/i;

export function facetPlatformCollector({
  env = process.env,
  probe = httpGetJson,
  lookupPid = defaultLookupPid,
  readProc = defaultReadProc,
  readLog = defaultReadLog,
  timeoutMs = 1500,
} = {}) {
  const port = Number(env.FACET_BROKER_PORT || env.PORT || 3155) || 3155;
  const baseUrl = String(env.FACET_BROKER_URL || `http://127.0.0.1:${port}`).replace(/\/+$/, "");
  const errLogPath = env.FACET_BROKER_ERR_LOG || "/tmp/facet-broker.err.log";

  return {
    id: "facet-platform",
    layer: "L1-platform",
    title: "Facet 平台服务运行时",
    description: "broker 存活/健康延迟、HTTP QPS/错误率/延迟、进程 RSS/uptime、错误日志计数（经 /api/health + /api/metrics）",
    async collect() {
      const metrics = {};
      let health = null;
      try { health = await probe(`${baseUrl}/api/health`, timeoutMs); } catch { health = null; }
      const up = health && health.status === 200 && health.json?.ok !== false;
      metrics["facet.broker_up"] = { value: up ? 1 : 0, unit: "bool", direction: "up", label: "facet broker 存活（/api/health 200）" };
      if (up && Number.isFinite(health.latencyMs)) {
        metrics["facet.broker_health_latency_ms"] = { value: round(health.latencyMs), unit: "ms", direction: "down", label: "facet broker 健康探测延迟" };
      }

      let mjson = null;
      try {
        const r = await probe(`${baseUrl}/api/metrics`, timeoutMs);
        if (r && r.status === 200 && r.json && r.json.ok !== false) mjson = r.json;
      } catch { mjson = null; }

      if (mjson) {
        const add = (id, v, unit, direction, label) => { if (v !== null && v !== undefined && Number.isFinite(Number(v))) metrics[id] = { value: Number(v), unit, direction, label }; };
        add("facet.broker_requests_1m", mjson.requests1m, "req", "info", "近 1 分钟 /api 请求数");
        add("facet.broker_qps_1m", mjson.qps1m, "req/s", "info", "近 1 分钟 /api QPS");
        add("facet.broker_error_rate_5m", mjson.errorRate5m, "ratio", "down", "近 5 分钟 5xx 错误率");
        add("facet.broker_latency_p50_ms", mjson.latencyP50Ms, "ms", "down", "近 5 分钟 /api 延迟 P50");
        add("facet.broker_latency_p95_ms", mjson.latencyP95Ms, "ms", "down", "近 5 分钟 /api 延迟 P95");
        add("facet.broker_rss_bytes", mjson.rssBytes, "bytes", "info", "facet broker 进程 RSS");
        add("facet.broker_uptime_sec", mjson.uptimeSec, "s", "info", "facet broker 进程运行时长");
      }

      if (up && (!mjson || mjson.rssBytes == null || mjson.uptimeSec == null)) {
        try {
          const pid = lookupPid(port);
          const proc = pid ? readProc(pid) : null;
          if (proc?.rssBytes != null && metrics["facet.broker_rss_bytes"] == null) {
            metrics["facet.broker_rss_bytes"] = { value: proc.rssBytes, unit: "bytes", direction: "info", label: "facet broker 进程 RSS（ps）" };
          }
          if (proc?.uptimeSec != null && metrics["facet.broker_uptime_sec"] == null) {
            metrics["facet.broker_uptime_sec"] = { value: proc.uptimeSec, unit: "s", direction: "info", label: "facet broker 进程运行时长（ps）" };
          }
        } catch { /* optional probe */ }
      }

      const logText = readLog(errLogPath);
      if (typeof logText === "string") {
        const lines = logText.split(/\r?\n/).filter((l) => l.trim().length > 0);
        metrics["facet.broker_err_log_bytes"] = { value: Buffer.byteLength(logText), unit: "bytes", direction: "down", label: "broker 错误日志字节数" };
        metrics["facet.broker_err_log_lines"] = { value: lines.length, unit: "lines", direction: "down", label: "broker 错误日志非空行数" };
        metrics["facet.broker_err_log_error_lines"] = { value: lines.filter((l) => ERROR_LINE.test(l)).length, unit: "lines", direction: "down", label: "broker 错误日志命中 error 关键字的行数" };
      }

      return { metrics };
    },
  };
}