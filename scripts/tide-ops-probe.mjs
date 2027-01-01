#!/usr/bin/env node
// ── External ops probe shell (ops-external-probe-operator-cards 1.2) ─────────
//
// Runs OUTSIDE the cluster (Mac LaunchAgent / cheap1 host). Probes TCP critical
// control-plane nodes + HTTPS public endpoints, then turns an incident into an
// operator card change skeleton under openspec/changes/ops-incident-.../.
// NEVER calls k8s API and never depends on a CronJob inside fd-prod.
//
//   node scripts/tide-ops-probe.mjs [--dry-run] [--fixture <json>]
//        [--state <path>] [--changes-dir <dir>] [--targets <json>]
//        [--timeout-ms 2000]

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classifyProbeRound, nextProbeState } from "../lib/ops-probe.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_STATE = path.join(os.homedir(), ".facet", "ops-probe-state.json");
const DEFAULT_TARGETS = path.join(ROOT, "lib", "ops-probe-targets.json");
const DEFAULT_CHANGES = path.join(ROOT, "openspec", "changes");

function parseArgs(argv) {
  const out = { dryRun: false, fixture: null, state: DEFAULT_STATE, changesDir: DEFAULT_CHANGES, targets: DEFAULT_TARGETS, timeoutMs: 2000 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--dry-run") out.dryRun = true;
    else if (a === "--fixture") out.fixture = argv[++i];
    else if (a === "--state") out.state = argv[++i];
    else if (a === "--changes-dir") out.changesDir = argv[++i];
    else if (a === "--targets") out.targets = argv[++i];
    else if (a === "--timeout-ms") out.timeoutMs = Number(argv[++i]) || 2000;
    else if (a === "--help" || a === "-h") { console.log("usage: tide-ops-probe.mjs [--dry-run] [--fixture <json>] [--state <path>] [--changes-dir <dir>]"); process.exit(0); }
  }
  return out;
}

const stamp = (ms) => {
  const d = new Date(ms);
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return { compact: `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`, iso: d.toISOString() };
};

function probeTcp(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let done = false;
    const finish = (ok) => { if (done) return; done = true; socket.destroy(); resolve(ok); };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

function probeHttps(host, timeoutMs) {
  return new Promise((resolve) => {
    const req = https.request({ host, port: 443, method: "GET", path: "/", timeout: timeoutMs, rejectUnauthorized: false }, (res) => {
      res.resume();
      resolve(Number(res.statusCode) || 0);
    });
    req.on("timeout", () => { req.destroy(); resolve(0); });
    req.on("error", () => resolve(0));
    req.end();
  });
}

async function realRound(targets, timeoutMs) {
  const nodes = await Promise.all((targets.criticalNodes ?? []).map(async (n) => {
    const host = n.host ?? n.name;
    const port = n.port ?? 6443;
    return {
      host,
      port,
      target: n.target ?? `${host}:${port}`,
      ok: await probeTcp(host, port, timeoutMs),
    };
  }));
  const endpoints = await Promise.all((targets.publicEndpoints ?? []).map(async (d) => {
    const domain = typeof d === "string" ? d : d.url ?? d.host ?? d.domain;
    return { url: domain, status: await probeHttps(domain, timeoutMs) };
  }));
  return { nodes, endpoints };
}

function roundFromFixture(fx) {
  return {
    nodes: Array.isArray(fx?.nodes) ? fx.nodes : [],
    endpoints: Array.isArray(fx?.endpoints) ? fx.endpoints : [],
    prev: fx?.prev ?? null,
    now: fx?.now ? new Date(fx.now).getTime() : undefined,
  };
}

function writeCard({ changesDir, verdict, state, ts, results, dryRun }) {
  const id = `ops-incident-${ts.compact}-${verdict.slug}`;
  const dir = path.join(changesDir, id);
  if (dryRun) return { id, dir, written: false };
  const notesDir = path.join(dir, "notes");
  mkdirSync(notesDir, { recursive: true });
  const reasonLines = verdict.reasons.map((r) => `- ${r}`).join("\n");
  const nodeLines = results.nodes.map((n) => `- ${n.target ?? `${n.host}:${n.port}`}: ${n.ok || n.reachable ? "OK" : "不可达"}`).join("\n") || "- (none)";
  const endpointLines = results.endpoints.map((e) => `- ${e.url ?? e.domain ?? e.host}: ${e.status ?? 0}`).join("\n") || "- (none)";
  writeFileSync(path.join(dir, "proposal.md"), `---
story: none
story_exempt_reason: "自动事故卡：集群外探针 ops-external-probe 发现控制面/公网入口故障自动落盘（us-external-probe-operator-card）"
---

# Proposal: ${id}

## Why

集群外探针检测到故障（key=${verdict.key}，severity=${verdict.severity}）：

${reasonLines}

故障不依赖 k8s 控制面即可被发现；本 change 是给运维岗的可执行卡，不是自动修复。

## What Changes

1. 运维岗按 \`notes/probe-${ts.compact}.md\` 的证据接手排查与处置。
2. 处置完成后写 \`notes/op-${ts.compact}.md\`，记录根因、操作与验证。

## 判据

- \`notes/op-*.md\` 存在且包含真实处置证据与恢复确认。
- 不自动重启/不改并发/不绕过 gate；所有动作按运维 playbook 留痕。
`);
  writeFileSync(path.join(dir, "tasks.yaml"), `tasks:
  - id: "1.1"
    kind: operate
    role: tide-operator
    change: ${id}
    files: []
    acceptance:
      - id: operator-evidence
        kind: file-contains
        target: openspec/changes/${id}/notes/op-${ts.compact}.md
        expect: "恢复"
    cls: codeable
`);
  writeFileSync(path.join(dir, "tasks.md"), `# Tasks: ${id}\n\n- [ ] 1.1 [operate / tide-operator] 按 notes/probe-${ts.compact}.md 处置并写 notes/op-${ts.compact}.md\n`);
  writeFileSync(path.join(notesDir, `probe-${ts.compact}.md`), `# probe ${ts.iso}\n\n## 判据命令\n\n\`\`\`bash\nnode scripts/tide-ops-probe.mjs --dry-run --fixture <fixture>\n\`\`\`\n\n## 真实输出\n\n- incident: ${verdict.incident}\n- key: ${verdict.key}\n- severity: ${verdict.severity}\n- reasons:\n${reasonLines}\n\n### nodes\n${nodeLines}\n\n### endpoints\n${endpointLines}\n\n## 判定\n\nincident=${verdict.incident}（故障 key ${verdict.key}）\n`);
  return { id, dir, written: true };
}

function writeRecovered({ changesDir, state, ts, dryRun }) {
  if (!state.changeDir) return null;
  const file = path.join(state.changeDir, "notes", `recovered-${ts.compact}.md`);
  if (dryRun) return file;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `# recovered ${ts.iso}\n\n故障 key ${state.key ?? "(unknown)"} 连续 2 轮探测通过，标记恢复；既有 change 目录保留不删。\n`);
  return file;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  let state = null;
  if (existsSync(args.state)) {
    try { state = JSON.parse(readFileSync(args.state, "utf8")); } catch { state = null; }
  }
  let rounds;
  if (args.fixture) {
    const fx = JSON.parse(readFileSync(args.fixture, "utf8"));
    rounds = Array.isArray(fx.rounds) ? fx.rounds.map(roundFromFixture) : [roundFromFixture(fx)];
  } else {
    const targets = JSON.parse(readFileSync(args.targets, "utf8"));
    rounds = [await realRound(targets, args.timeoutMs)];
  }
  const outcomes = [];
  for (let i = 0; i < rounds.length; i += 1) {
    const r = rounds[i];
    const prevForClassify = r.prev ?? state;
    const verdict = classifyProbeRound({ nodes: r.nodes, endpoints: r.endpoints, prev: prevForClassify });
    const now = r.now ?? Date.now();
    const next = nextProbeState(state, { ...verdict, now });
    const ts = stamp(now);
    let change = null;
    if (next.action === "open") {
      change = writeCard({ changesDir: args.changesDir, verdict, state: next, ts, results: r, dryRun: args.dryRun });
      next.changeDir = concatIfCommit(state?.changeDir, change.dir);
    } else if (next.action === "recovered") {
      const file = writeRecovered({ changesDir: args.changesDir, state: next, ts, dryRun: args.dryRun });
      next.recoveredNote = file;
    }
    state = next;
    outcomes.push({ action: next.action, key: verdict.key, reasons: verdict.reasons, severity: verdict.severity, changeDir: next.changeDir ?? null, recoveredNote: next.recoveredNote ?? null });
  }
  if (!args.dryRun) {
    mkdirSync(path.dirname(args.state), { recursive: true });
    writeFileSync(args.state, JSON.stringify(state, null, 2));
  }
  console.log(JSON.stringify({ ok: true, dryRun: args.dryRun, state: { phase: state?.phase ?? "ok", key: state?.key ?? null, consecutiveRounds: state?.consecutiveRounds ?? 0 }, outcomes }, null, 2));
}

function concatIfCommit(prevDir, dir) {
  return dir ?? prevDir ?? null;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(`[tide-ops-probe] ${e?.stack || e}`); process.exit(1); });
}
