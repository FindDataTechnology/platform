#!/usr/bin/env node
// bench-obs-local-service-check —— 只读核验本机 bench_obs 常驻服务
// （launchd + API + collector 新鲜度）。对应 facet-bench-observation-readface 2.2
// 的部署文档 docs/bench-observation-local-service.md 中的确定性验收命令。
//
// USAGE
//   node scripts/bench-obs-local-service-check.mjs [--json] [--max-age-min 90]
// 退出：0 无 fail 级缺口（可带 warnings）；1 有 fail 级缺口；2 用法错误。
// 只读：不启动/停止服务、不改 plist、不写任何状态文件。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createBenchObsClientFromEnv } from "../lib/bench-obs-client.js";

const DAY_MS = 86_400_000;
const SH_OFFSET_MS = 8 * 3600_000;

export const LOCAL_SERVICES = Object.freeze([
  { label: "cloud.finddata.bench-obs-api", kind: "api", plistName: "cloud.finddata.bench-obs-api.plist" },
  { label: "cloud.finddata.bench-obs-collect", kind: "collect", plistName: "cloud.finddata.bench-obs-collect.plist" },
  { label: "cloud.finddata.bench-obs-coverage-patrol", kind: "coverage-patrol", plistName: "cloud.finddata.bench-obs-coverage-patrol.plist" },
  { label: "cloud.finddata.bench-obs-retention", kind: "retention", plistName: "cloud.finddata.bench-obs-retention.plist" },
]);

export const DEFAULT_ENV_FILE = path.join(os.homedir(), ".facet", "bench-obs.env");
export const DEFAULT_LAUNCH_AGENTS_DIR = path.join(os.homedir(), "Library", "LaunchAgents");
export const DEFAULT_COLLECT_LOG = path.join(os.homedir(), ".facet", "logs", "bench-obs-collect.log");

export function shanghaiBucketOf(ms) {
  return new Date(ms + SH_OFFSET_MS).toISOString().slice(0, 10);
}

export function parseLaunchctlPrint(text) {
  const out = { loaded: false, state: null, runs: null, lastExitCode: null };
  if (!text) return out;
  out.loaded = /^\s*path = /m.test(text) || /^\s*state = /m.test(text);
  const state = /^\s*state = (.+)$/m.exec(text);
  if (state) out.state = state[1].trim();
  const runs = /^\s*runs = (\d+)/m.exec(text);
  if (runs) out.runs = Number(runs[1]);
  const exit = /^\s*last exit code = (.+)$/m.exec(text);
  if (exit) {
    const raw = exit[1].trim();
    out.lastExitCode = /^\d+$/.test(raw) ? Number(raw) : raw;
  }
  return out;
}

export function parsePlistFacts(xml) {
  const label = /<key>Label<\/key>\s*<string>([^<]+)<\/string>/.exec(xml || "")?.[1] ?? null;
  const interval = /<key>StartInterval<\/key>\s*<integer>(\d+)<\/integer>/.exec(xml || "");
  const keepAlive = /<key>KeepAlive<\/key>\s*<true\/>/.test(xml || "");
  const programArguments =
    /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(xml || "")?.[1]
      ?.split("<string>")
      .slice(1)
      .map((s) => s.split("</string>")[0])
      .filter(Boolean) ?? [];
  return { label, intervalSeconds: interval ? Number(interval[1]) : null, keepAlive, programArguments };
}

/**
 * Pure summary over already-collected facts. No IO — unit tested with fixtures.
 */
export function summarizeLocalServiceStatus({
  now = Date.now(),
  envFile = { path: DEFAULT_ENV_FILE, exists: false, mode: null },
  services = [],
  api = {},
  collectLog = {},
  maxAgeMinutes = 90,
} = {}) {
  const gaps = [];
  const warnings = [];
  const addGap = (code, detail, extra = {}) => gaps.push({ code, detail, ...extra });
  const addWarn = (code, detail, extra = {}) => warnings.push({ code, detail, ...extra });

  if (!envFile.exists) {
    addGap("env_file_missing", `${envFile.path} 不存在`);
  } else if (envFile.mode !== "600") {
    addGap("env_file_mode", `${envFile.path} 权限 ${envFile.mode}（应为 600）`, { mode: envFile.mode });
  }

  for (const svc of services) {
    if (!svc.plistExists) {
      addGap("launchd_plist_missing", svc.plistPath || svc.plistName || svc.label, { label: svc.label });
      continue;
    }
    if (!svc.loaded) {
      addGap("launchd_not_loaded", svc.label, { label: svc.label });
      continue;
    }
    if (svc.kind === "api") {
      if (svc.state !== "running") {
        addGap("launchd_api_not_running", `${svc.label} state=${svc.state}`, { label: svc.label });
      }
      continue;
    }
    if (svc.state === "running") continue; // a scheduled run is currently in flight
    if (svc.lastExitCode !== 0) {
      if (svc.kind === "collect") {
        addGap("collector_last_exit", `${svc.label} last exit=${svc.lastExitCode}`, { label: svc.label, lastExitCode: svc.lastExitCode });
      } else {
        addWarn("scheduled_job_last_exit", `${svc.label} last exit=${svc.lastExitCode}（查看 ~/.facet/logs/${String(svc.label).replace("cloud.finddata.", "")}.err.log）`, {
          label: svc.label,
          lastExitCode: svc.lastExitCode,
        });
      }
    }
  }

  if (!api.available) {
    addGap("bench_obs_api_unavailable", api.error || "bench_obs API 不可用");
  } else {
    if (!api.definitionsAvailable) {
      addGap("bench_obs_definitions_unavailable", api.definitionsError || "GET /api/v1/obs/definitions 失败");
    } else if (!(Number(api.definitionCount) > 0)) {
      addGap("bench_obs_definitions_empty", "definitions 为空");
    }
    if (!api.healthAvailable) {
      addGap("bench_obs_health_unavailable", api.healthError || "GET /api/v1/obs/health 失败");
    } else if (api.healthStatus && !["ok", "degraded"].includes(api.healthStatus)) {
      addWarn("bench_obs_health_status", `health.status=${api.healthStatus}`);
    }
    if (api.healthStatus === "degraded") {
      const degraded = (api.degradedCollectors || []).map((c) => `${c.collector_id}:${(c.gaps || []).map((g) => g.code).join("+") || "degraded"}`);
      addWarn("collector_degraded", `health=degraded ${degraded.join(", ")}`, { collectors: api.degradedCollectors || [] });
    }
    if (!api.snapshotsAvailable) {
      addGap("bench_obs_snapshots_unavailable", api.snapshotsError || "GET /api/v1/obs/snapshots 失败");
    } else if (api.expectedLatestBucket && api.latestBucket !== api.expectedLatestBucket) {
      addWarn("bench_obs_latest_bucket_stale", `latest bucket=${api.latestBucket ?? "—"} (want ${api.expectedLatestBucket})`, {
        latestBucket: api.latestBucket ?? null,
        expectedLatestBucket: api.expectedLatestBucket,
      });
    }
  }

  if (!collectLog.exists) {
    addGap("collect_log_missing", collectLog.path || DEFAULT_COLLECT_LOG);
  } else if (typeof collectLog.ageMinutes === "number" && collectLog.ageMinutes > maxAgeMinutes) {
    addWarn("collect_log_stale", `最后写入 ${Math.round(collectLog.ageMinutes)} 分钟前（阈值 ${maxAgeMinutes} 分钟）`, {
      ageMinutes: Math.round(collectLog.ageMinutes),
      maxAgeMinutes,
    });
  }

  return {
    ok: gaps.length === 0,
    checkedAt: new Date(now).toISOString(),
    gaps,
    warnings,
  };
}

async function collectLocalStatus({ env = process.env, now = Date.now(), maxAgeMinutes = 90, tenant = "finddata" } = {}) {
  const envFilePath = env.BENCH_OBS_ENV_FILE || DEFAULT_ENV_FILE;
  let envFile = { path: envFilePath, exists: false, mode: null };
  try {
    const st = fs.statSync(envFilePath);
    envFile = { path: envFilePath, exists: true, mode: (st.mode & 0o777).toString(8) };
  } catch {
    // keep not-exists
  }

  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  const services = LOCAL_SERVICES.map((svc) => {
    const plistPath = path.join(DEFAULT_LAUNCH_AGENTS_DIR, svc.plistName);
    const plistExists = fs.existsSync(plistPath);
    let facts = { loaded: false, state: null, runs: null, lastExitCode: null };
    if (uid != null) {
      try {
        const text = execFileSync("/bin/launchctl", ["print", `gui/${uid}/${svc.label}`], { encoding: "utf8", timeout: 10_000 });
        facts = parseLaunchctlPrint(text);
      } catch {
        facts = { loaded: false, state: null, runs: null, lastExitCode: null };
      }
    }
    let plist = null;
    if (plistExists) {
      try { plist = parsePlistFacts(fs.readFileSync(plistPath, "utf8")); } catch { plist = null; }
    }
    return { label: svc.label, kind: svc.kind, plistPath, plistExists, plist, ...facts };
  });

  const yesterdayBucket = shanghaiBucketOf(now - DAY_MS);
  const fromBucket = shanghaiBucketOf(now - 7 * DAY_MS);
  const api = {
    available: false,
    error: null,
    baseUrl: env.BENCH_OBS_API_URL || "http://127.0.0.1:8110",
    definitionsAvailable: false,
    definitionCount: 0,
    definitionDomains: {},
    catalogs: [],
    healthAvailable: false,
    healthStatus: null,
    degradedCollectors: [],
    snapshotsAvailable: false,
    latestBucket: null,
    snapshotCount: 0,
    expectedLatestBucket: yesterdayBucket,
  };
  let client = null;
  try {
    client = createBenchObsClientFromEnv(env);
    api.baseUrl = client.baseUrl;
    // 任何一次成功调用即视为 API 可达。
    try {
      const defs = await client.definitions({});
      api.available = true;
      api.definitionsAvailable = true;
      api.definitionCount = Array.isArray(defs.definitions) ? defs.definitions.length : 0;
      api.catalogs = Array.isArray(defs.catalogs)
        ? defs.catalogs.map((c) => ({ catalog_id: c.catalog_id, digest: c.digest, definition_count: c.definition_count }))
        : [];
      const byDomain = {};
      for (const d of defs.definitions || []) {
        const key = d?.owner?.domain_id ?? String(d?.id ?? "unknown").split(".")[0];
        byDomain[key] = (byDomain[key] || 0) + 1;
      }
      api.definitionDomains = byDomain;
    } catch (err) {
      api.error = String(err?.message ?? err).slice(0, 300);
    }
    if (api.available) {
      try {
        const h = await client.health({ tenant });
        api.healthAvailable = true;
        api.healthStatus = h?.status ?? null;
        api.degradedCollectors = (h?.collectors || [])
          .filter((c) => c.status && c.status !== "ok")
          .map((c) => ({ collector_id: c.collector_id, status: c.status, gaps: c.gaps || [], fresh: c.fresh ?? null }));
      } catch (err) {
        api.healthError = String(err?.message ?? err).slice(0, 300);
      }
      const snap = await client.snapshotsSafe({ from: fromBucket, to: yesterdayBucket, tenant });
      if (snap.available) {
        api.snapshotsAvailable = true;
        api.snapshotCount = (snap.snapshots || []).length;
        const buckets = (snap.snapshots || []).map((s) => s.bucket).filter(Boolean).sort();
        api.latestBucket = buckets.length ? buckets[buckets.length - 1] : null;
      } else {
        api.snapshotsError = JSON.stringify(snap.quality?.gaps ?? []).slice(0, 300);
      }
    }
  } catch (err) {
    api.error = String(err?.message ?? err).slice(0, 300);
  }

  let collectLog = { path: DEFAULT_COLLECT_LOG, exists: false, ageMinutes: null };
  try {
    const st = fs.statSync(DEFAULT_COLLECT_LOG);
    collectLog = { path: DEFAULT_COLLECT_LOG, exists: true, ageMinutes: (now - st.mtimeMs) / 60_000 };
  } catch {
    // keep not-exists
  }

  const summary = summarizeLocalServiceStatus({ now, envFile, services, api, collectLog, maxAgeMinutes });
  return {
    ...summary,
    envFile,
    services,
    api,
    collectLog: { ...collectLog, ageMinutes: collectLog.ageMinutes == null ? null : Math.round(collectLog.ageMinutes) },
  };
}

function parseArgs(argv) {
  const flags = new Set();
  const values = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    if (key === "json") flags.add("json");
    else {
      values[key] = argv[i + 1];
      i += 1;
    }
  }
  return { flags, values };
}

function renderHuman(status) {
  const lines = [];
  lines.push(`bench_obs 本机常驻服务核验 @ ${status.checkedAt} → ${status.ok ? "OK" : "FAIL"}`);
  for (const svc of status.services) {
    const state = svc.kind === "api" ? `state=${svc.state ?? "—"}` : `state=${svc.state ?? "—"} runs=${svc.runs ?? "—"} lastExit=${svc.lastExitCode ?? "—"}`;
    lines.push(`  - ${svc.label}: plist=${svc.plistExists ? "yes" : "NO"} loaded=${svc.loaded ? "yes" : "NO"} ${state}`);
  }
  lines.push(`  - bench_obs API ${status.api.baseUrl}: ${status.api.available ? "up" : "DOWN"} definitions=${status.api.definitionCount} catalogs=${status.api.catalogs.length} health=${status.api.healthStatus ?? "—"} latestBucket=${status.api.latestBucket ?? "—"} snapshots=${status.api.snapshotCount}`);
  if (status.api.definitionDomains && Object.keys(status.api.definitionDomains).length) {
    lines.push(`  - definitions by domain: ${JSON.stringify(status.api.definitionDomains)}`);
  }
  lines.push(`  - collect log age: ${status.collectLog.exists ? `${status.collectLog.ageMinutes}m` : "missing"}`);
  for (const g of status.gaps) lines.push(`  ✗ [gap] ${g.code}: ${g.detail}`);
  for (const w of status.warnings) lines.push(`  ⚠ [warn] ${w.code}: ${w.detail}`);
  return lines.join("\n");
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (invokedDirectly) {
  const { flags, values } = parseArgs(process.argv.slice(2));
  const maxAgeMinutes = Math.max(5, Number(values["max-age-min"]) || 90);
  const status = await collectLocalStatus({ env: process.env, now: Date.now(), maxAgeMinutes });
  if (flags.has("json")) process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
  else process.stdout.write(`${renderHuman(status)}\n`);
  process.exitCode = status.ok ? 0 : 1;
}
