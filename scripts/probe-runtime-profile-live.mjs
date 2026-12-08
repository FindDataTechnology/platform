#!/usr/bin/env node
// probe-runtime-profile-live.mjs — runtime-profile 1.2 real-machine comparison.
//
// Run INSIDE a serving runner pod (node v25, /app/lib + /app/agent-runner
// materialization). Deploys two synthetic agents — same persona, same model,
// no skills / no declared MCP — differing only in the runtime tier:
//
//   std  : no runtimeProfile declaration (standard baseline)
//   min  : serving.runtimeProfile = "service-minimal"
//
// For each: wait for runner pickup, send ≥2 real turns, record:
//   - PID1 RSS (runner process — NOT the tier signal, kept separate per D-measure)
//   - dsh child RSS read from /proc/<pid>/status VmRSS, matched by the per-agent
//     home path in the child cmdline `--patch <home>/profiles/platform/*.patch.yml`
//     (DSH_HOME is the shared /opt/dsh-home and must NOT be used to identify a child)
//   - on-disk patch evidence: runtime-profile.patch.yml / tool-face.patch.yml /
//     mcp.patch.yml row counts
//   - first-touch turn latency (the runner path has no `[wake] profile=…/spawn+
//     handshake=` segment line; that decomposition lives on the cell bridge — we
//     do NOT synthesize a timer). Wake segments, if any, are read from the
//     platform pod logs by cell + key + timestamp after the run.
//
// Outputs one JSON report on stdout (`REPORT_JSON=…`). Cleanup disables both
// registry entries unless --keep.
//
// Env (already set in the runner pod):
//   AGENT_SERVING_REGISTRY_URL / AGENT_SERVING_REGISTRY_TOKEN /
//   AGENT_RUNNER_PACKS_URL / AGENT_RUNNER_BACKEND_TOKEN /
//   AGENT_RUNNER_FLEET_ID / AGENT_RUNNER_HOME / AGENT_RUNNER_MODEL /
//   AGENT_RUNNER_PORT_BASE / AGENT_RUNNER_PORT_SPAN
// Overrides: PROBE_RUNNER_ID, PROBE_RUNNER_BASE (backend origin recorded on
// the registry entry; default derived from the runner pod).

import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { hostname } from "node:os";
import { deployToRegistry } from "../lib/agent-serving.js";

const args = process.argv.slice(2);
const KEEP = args.includes("--keep");

const REGISTRY_URL = process.env.AGENT_SERVING_REGISTRY_URL;
const TOKEN = process.env.AGENT_SERVING_REGISTRY_TOKEN;
const PACKS = process.env.AGENT_RUNNER_PACKS_URL;
const BACKEND = process.env.AGENT_RUNNER_BACKEND_TOKEN;
const RUNNER_ID = process.env.PROBE_RUNNER_ID || process.env.AGENT_RUNNER_FLEET_ID || "runner-serving";
const HOME_ROOT = process.env.AGENT_RUNNER_HOME || "/data";
const MODEL = process.env.AGENT_RUNNER_MODEL || null;
const PORT_BASE = Number(process.env.AGENT_RUNNER_PORT_BASE || 8791);
const PORT_SPAN = Number(process.env.AGENT_RUNNER_PORT_SPAN || 32);
const RUNNER_BASE =
  process.env.PROBE_RUNNER_BASE ||
  (process.env.POD_IP ? `http://${process.env.POD_IP}:8790` : "http://127.0.0.1:8790");

const STAMP = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
const VERSION = Number(new Date().toISOString().slice(0, 12).replace(/[-T:]/g, ""));
const PERSONA = "你是运行时档位测量探针。收到问题只用一句话简短作答，不使用任何工具。";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function healthFetch() {
  const r = await fetch("http://127.0.0.1:8790/health", {
    headers: BACKEND ? { Authorization: `Bearer ${BACKEND}` } : {},
  });
  if (!r.ok) throw new Error(`health ${r.status}`);
  return r.json();
}

function agentPort(health, path) {
  return health.agents.find((a) => a.path === path)?.port;
}

async function listRegistryAgents() {
  const r = await fetch(`${REGISTRY_URL}/api/agents?limit=500`, {
    headers: TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {},
  });
  if (!r.ok) throw new Error(`registry list ${r.status}`);
  const doc = await r.json();
  return Array.isArray(doc) ? doc : (doc.agents ?? doc.items ?? []);
}

async function messageSend(port, contextId, text) {
  const r = await fetch(`http://127.0.0.1:${port}/`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(BACKEND ? { Authorization: `Bearer ${BACKEND}` } : {}) },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: `rp-probe-${Date.now()}`,
      method: "message/send",
      params: { message: { role: "user", parts: [{ kind: "text", text }], context_id: contextId } },
    }),
  });
  return r.json().catch(() => ({}));
}

const replyText = (doc) => {
  const parts = doc?.result?.message?.parts ?? doc?.result?.parts ?? [];
  return (Array.isArray(parts) ? parts : []).map((p) => p?.text ?? "").join("");
};

// ── /proc readers (container ships no ps) ─────────────────────────────────────

function readPidStatus(pid) {
  const status = readFileSync(`/proc/${pid}/status`, "utf8");
  const rssKb = Number(/VmRSS:\s+(\d+)\s+kB/.exec(status)?.[1] ?? 0);
  const ppid = Number(/PPid:\s*(\d+)/.exec(status)?.[1] ?? 0);
  return { rssKb, ppid };
}

const mb = (rssKb) => Math.round((rssKb / 1024) * 10) / 10;

async function pid1RssMb() {
  // Two samples 1s apart; take the max (PID1 RSS is the runner supervisor,
  // NOT the tier signal — recorded separately per D-measure).
  const samples = [];
  for (let i = 0; i < 2; i++) {
    try {
      samples.push(mb(readPidStatus(1).rssKb));
    } catch { /* raced */ }
    if (i === 0) await sleep(1_000);
  }
  return samples.length ? Math.max(...samples) : null;
}

/**
 * Per-agent identity anchor: the child cmdline carries `--patch <home>/profiles/
 * platform/*.patch.yml`, so match the home path (or home key) in cmdline.
 * DSH_HOME env is the shared /opt/dsh-home and must NOT be used to identify a
 * child; cwd / AGENT_DATA_DIR are also unreliable. The runtime is the max-RSS
 * match among the processes that carry this home in cmdline.
 */
function dshChildrenFor(homeDir, key) {
  const all = [];
  const needle = homeDir || (key ? join(HOME_ROOT, key) : null);
  for (const ent of readdirSync("/proc")) {
    if (!/^\d+$/.test(ent)) continue;
    try {
      const cmd = readFileSync(`/proc/${ent}/cmdline`, "utf8").split("\0").filter(Boolean).join(" ");
      const matches = needle && (cmd.includes(needle) || (key && cmd.includes(key)));
      if (!matches) continue;
      const { rssKb, ppid } = readPidStatus(ent);
      all.push({ pid: Number(ent), ppid, rssMb: mb(rssKb), cmd: cmd.slice(0, 120) });
    } catch { /* raced away */ }
  }
  all.sort((a, b) => b.rssMb - a.rssMb);
  return all;
}

// ── on-disk patch evidence ───────────────────────────────────────────────────

function homeDirFor(key) {
  const candidate = join(HOME_ROOT, key);
  return existsSync(candidate) ? candidate : null;
}

function patchRowCount(home, file) {
  const p = home ? join(home, "profiles", "platform", file) : null;
  if (!p || !existsSync(p)) return { present: false, rows: [], count: 0, path: p ?? null };
  const text = readFileSync(p, "utf8");
  const rows = [...text.matchAll(/^\s*-?\s*id:\s*([a-z0-9][a-z0-9-]*)\s*$/gm)].map((m) => m[1]);
  return { present: true, rows, count: rows.length, path: p };
}

function summarizeHome(key) {
  const home = homeDirFor(key);
  if (!home) return { home: null };
  return {
    home,
    runtimeProfilePatch: patchRowCount(home, "runtime-profile.patch.yml"),
    toolFacePatch: patchRowCount(home, "tool-face.patch.yml"),
    mcpPatch: patchRowCount(home, "mcp.patch.yml"),
  };
}

async function waitPickup(paths, timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(5_000);
    try {
      const health = await healthFetch();
      if (paths.every((p) => health.agents.some((a) => a.path === p))) return health;
    } catch (e) {
      console.error(`[probe] health not ready: ${e.message}`);
    }
  }
  throw new Error(`runner never picked up ${paths.join(", ")}`);
}

async function measureAgent({ tier, packId, agentId, path, health }) {
  const key = health.agents.find((a) => a.path === path)?.key;
  const port = agentPort(health, path);
  if (!port) throw new Error(`no listener port for ${path}`);
  const home = key ? homeDirFor(key) : null;

  const turns = [];
  for (let i = 0; i < 2; i++) {
    const t0 = Date.now();
    const doc = await messageSend(port, `rp-${tier}-${i}`, `测量探针第 ${i + 1} 轮：请用一句话说明你收到了消息。`);
    const latencyMs = Date.now() - t0;
    const reply = replyText(doc);
    const err = doc?.error ?? null;

    // Poll the /proc window around the turn: idle children exit between turns,
    // so a single post-reply sample can miss the runtime entirely. Collect at
    // 0.5s / 2s / 5s / 10s after the reply; peak = max, steady = last seen.
    const samples = [];
    const waits = [500, 1_500, 3_000, 5_000]; // cumulative → 0.5 / 2 / 5 / 10s
    for (const wait of waits) {
      await sleep(wait);
      const matches = home ? dshChildrenFor(home, key) : [];
      if (matches[0]) samples.push({ atMs: samples.length ? samples[samples.length - 1].atMs + wait : wait, pid: matches[0].pid, ppid: matches[0].ppid, rssMb: matches[0].rssMb, helpers: matches.slice(1).map((h) => ({ pid: h.pid, rssMb: h.rssMb })) });
    }
    const peak = samples.reduce((a, b) => (b.rssMb > (a?.rssMb ?? -1) ? b : a), null);
    const steady = samples[samples.length - 1] ?? null;
    turns.push({
      turn: i + 1,
      latencyMs,
      replyChars: reply.length,
      replyHead: reply.slice(0, 100).replace(/\n/g, " "),
      error: err,
      child: peak
        ? { pid: peak.pid, ppid: peak.ppid, peakRssMb: peak.rssMb, steadyRssMb: steady?.rssMb ?? null, cmd: null, samples, note: "runtime = max-RSS process carrying this home in cmdline" }
        : { pid: null, rssMb: null, note: "no dsh child matched this home in cmdline across the turn window" },
    });
  }

  const peakValues = turns.map((t) => t.child?.peakRssMb).filter((v) => typeof v === "number");
  const steadyValues = turns.map((t) => t.child?.steadyRssMb).filter((v) => typeof v === "number");
  return {
    tier,
    packId,
    agentId,
    path,
    key,
    home,
    model: MODEL,
    pid1RssMb: await pid1RssMb(),
    dshChildPeakRssMb: peakValues.length ? Math.round(Math.max(...peakValues) * 10) / 10 : null,
    dshChildSteadyRssMb: steadyValues.length ? Math.round(Math.max(...steadyValues) * 10) / 10 : null,
    dshChildPeakSamplesMb: peakValues,
    homeEvidence: summarizeHome(key),
    turns,
  };
}

async function main() {
  const RESUME = args.includes("--resume");
  if (!REGISTRY_URL || !TOKEN || !PACKS) throw new Error("registry env required");

  let stdPath, minPath;
  if (RESUME) {
    // Recover the two probe paths from the registry directly (the runner list
    // hides entries that a prior reassurance scan disabled), re-enable them,
    // then wait for local pickup.
    const rows = await listRegistryAgents();
    const std = rows.find((a) => /\/rp-std-/.test(a.path));
    const min = rows.find((a) => /\/rp-min-/.test(a.path));
    if (!std || !min) throw new Error(`resume: probe entries not in registry (std=${!!std}, min=${!!min})`);
    stdPath = std.path;
    minPath = min.path;
    for (const p of [stdPath, minPath]) {
      await fetch(`${REGISTRY_URL}/api/agents${p}/toggle?enabled=true`, { method: "POST", headers: { Authorization: `Bearer ${TOKEN}` } });
    }
    console.error(`[probe resume] re-enabled ${stdPath} / ${minPath}`);
  }

  const baseManifest = {
    name: `runtime-profile probe ${STAMP}`,
    description: "1.2 tier comparison probe (auto-cleanup)",
    visibility: "private",
    tags: ["probe"],
    skills: [],
    mcpServers: [],
  };

  if (!RESUME) {
    const stdDeploy = await deployToRegistry({
      packId: `rp-std-${STAMP}`,
      version: VERSION,
      manifest: { ...baseManifest, agents: [{ id: "std", name: "standard 基线", persona: PERSONA, serving: {} }] },
      runnerBaseUrl: RUNNER_BASE,
      packsPublicBase: PACKS,
      registryUrl: REGISTRY_URL,
      token: TOKEN,
      runnerId: RUNNER_ID,
      runnerPortBase: PORT_BASE,
      runnerPortSpan: PORT_SPAN,
    });
    const minDeploy = await deployToRegistry({
      packId: `rp-min-${STAMP}`,
      version: VERSION,
      manifest: {
        ...baseManifest,
        agents: [{ id: "min", name: "service-minimal 档", persona: PERSONA, serving: { runtimeProfile: "service-minimal" } }],
      },
      runnerBaseUrl: RUNNER_BASE,
      packsPublicBase: PACKS,
      registryUrl: REGISTRY_URL,
      token: TOKEN,
      runnerId: RUNNER_ID,
      runnerPortBase: PORT_BASE,
      runnerPortSpan: PORT_SPAN,
    });

    stdPath = stdDeploy.deployed.map((d) => d.agentPath)[0];
    minPath = minDeploy.deployed.map((d) => d.agentPath)[0];
    console.error(`[probe] deployed ${stdPath} / ${minPath} on runner ${RUNNER_ID} (base ${RUNNER_BASE})`);
  }

  const cleanup = async () => {
    if (KEEP) return;
    for (const p of [stdPath, minPath]) {
      try {
        await fetch(`${REGISTRY_URL}/api/agents${p}/toggle?enabled=false`, {
          method: "POST",
          headers: { Authorization: `Bearer ${TOKEN}` },
        });
        console.error(`[probe] disabled ${p}`);
      } catch (e) {
        console.error(`[probe] disable failed ${p}: ${e.message}`);
      }
    }
  };

  try {
    const health = await waitPickup([stdPath, minPath]);
    const stdPack = stdPath.match(/rp-std-[^/]+/)?.[0] ?? `rp-std-${STAMP}`;
    const minPack = minPath.match(/rp-min-[^/]+/)?.[0] ?? `rp-min-${STAMP}`;
    const std = await measureAgent({ tier: "standard", packId: stdPack, agentId: "std", path: stdPath, health });
    const min = await measureAgent({ tier: "service-minimal", packId: minPack, agentId: "min", path: minPath, health });

    const report = {
      probe: "runtime-profile-1.2",
      ts: new Date().toISOString(),
      pod: hostname(),
      runnerId: RUNNER_ID,
      runnerBase: RUNNER_BASE,
      model: MODEL,
      portGeometry: { base: PORT_BASE, span: PORT_SPAN },
      envNote: "runner path has no [wake] profile=/spawn+handshake= segment line (cell bridge only); turn latency recorded instead, no synthesized timer. Wake segments read from platform pod logs post-run by key+timestamp. Probe manifest declares no MCP servers, so the live MCP roster delta is NOT observed; MCP startup-set comparison rests on the offline patch fingerprint (mcp.patch.yml rows), not a live roster read.",
      pid1RssMb: await pid1RssMb(),
      tiers: { standard: std, "service-minimal": min },
      deltas: {
        dshChildPeakRssMb: min.dshChildPeakRssMb != null && std.dshChildPeakRssMb != null
          ? Math.round((std.dshChildPeakRssMb - min.dshChildPeakRssMb) * 10) / 10
          : null,
        dshChildSteadyRssMb: min.dshChildSteadyRssMb != null && std.dshChildSteadyRssMb != null
          ? Math.round((std.dshChildSteadyRssMb - min.dshChildSteadyRssMb) * 10) / 10
          : null,
      },
    };
    console.log("REPORT_JSON=" + JSON.stringify(report, null, 2));
  } finally {
    await cleanup();
  }
}

try {
  await main();
} catch (e) {
  console.error(`\nPROBE FAILED: ${e?.message || e}`);
  process.exitCode = 1;
}
