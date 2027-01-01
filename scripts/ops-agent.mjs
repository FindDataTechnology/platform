#!/usr/bin/env node
// ── 节点代理（openspec: establish-tide-ops-capability, tasks 3.x）─────────────
//
// 常驻在机器上，只做三件事：采集、上报、按需轮换。它不监听端口、不接受入站连接，
// 所有请求都是出站到平台；私钥只在本机（0600），平台拿到的是公钥与短期凭据。
//
//   node scripts/ops-agent.mjs enroll --url http://127.0.0.1:4711 --token jt_xxx
//   node scripts/ops-agent.mjs once   --url http://127.0.0.1:4711
//   node scripts/ops-agent.mjs loop   --url http://127.0.0.1:4711 --interval 30000
//   node scripts/ops-agent.mjs status
//
// 采集面按 osquery 表语义对齐（processes / listening_ports / volumes / services），
// 明确不采集：环境变量、凭据与钥匙串、用户文档内容。采集面写在日志首行，便于审计。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  buildProof,
  generateHolderKey,
  holderSpkiFromPem,
  reportBodyHash,
  bodyHashOf,
} from "../lib/node-identity.js";

const HOME = process.env.FACET_HOME || os.homedir();
const STATE_DIR = path.join(HOME, ".facet", "ops-agent", "nodes");
const DEFAULT_NODE_ID = os.hostname().toLowerCase().replace(/[^a-z0-9._-]/g, "-").slice(0, 63);

function parseArgs(argv) {
  const [cmd = "once", ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const value = rest[i + 1] && !rest[i + 1].startsWith("--") ? rest[++i] : true;
    opts[key] = value;
  }
  return { cmd, opts };
}

function statePath(nodeId) {
  return path.join(STATE_DIR, `${nodeId}.json`);
}

function loadState(nodeId) {
  try {
    return JSON.parse(fs.readFileSync(statePath(nodeId), "utf8"));
  } catch {
    return null;
  }
}

function saveState(nodeId, state) {
  fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  const file = statePath(nodeId);
  fs.writeFileSync(file, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  if (state.privateKeyPem) {
    const keyFile = path.join(STATE_DIR, `${nodeId}.key.pem`);
    fs.writeFileSync(keyFile, state.privateKeyPem, { mode: 0o600 });
    fs.chmodSync(keyFile, 0o600);
  }
}

function sh(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", timeout: 5000 }).trim();
  } catch {
    return null;
  }
}

/** 采集面：与 osquery 表语义对齐，只取状态，不取敏感内容。 */
function collect() {
  const events = [];
  const now = Date.now();
  const platform = process.platform;

  events.push({
    kind: "heartbeat",
    subject: os.hostname(),
    payload: {
      platform,
      release: os.release(),
      uptimeSec: Math.round(os.uptime()),
      load1: Number(os.loadavg()[0].toFixed(2)),
      memFreePct: Math.round((os.freemem() / os.totalmem()) * 100),
      at: now,
    },
  });

  // volumes（磁盘压力）：POSIX 用 df，Windows 用 CIM。
  const disk = diskPressure();
  if (disk) {
    events.push({
      kind: "disk.pressure",
      subject: disk.subject,
      severity: disk.usedPct >= 90 ? "warn" : "info",
      payload: { usedPct: disk.usedPct, usedKB: disk.usedKB, availKB: disk.availKB },
    });
  }

  // services：只看几个已登记的服务是否在跑（不扫全进程命令行）
  for (const svc of serviceStates()) {
    events.push({
      kind: "service.state",
      subject: svc.name,
      severity: svc.running ? "info" : "warn",
      payload: { state: svc.running ? "running" : "missing", pid: svc.pid },
    });
  }

  return events;
}

const IS_WIN = process.platform === "win32";

function ps(command) {
  return sh("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command]);
}

/** Windows 版 df：只取第一个固定盘（系统盘），不猜其它盘。返回 null 表示"这次采不到"。 */
export function parseWindowsDisk(raw) {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw);
    const size = Number(d?.Size);
    const free = Number(d?.FreeSpace);
    if (!Number.isFinite(size) || !Number.isFinite(free) || size <= 0) return null;
    return {
      subject: String(d?.DeviceID ?? "C:"),
      usedPct: Math.round(((size - free) / size) * 100),
      usedKB: Math.round((size - free) / 1024),
      availKB: Math.round(free / 1024),
    };
  } catch {
    return null;
  }
}

function diskPressure() {
  if (IS_WIN) {
    return parseWindowsDisk(
      ps(
        'Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3 and DeviceID=\'C:\'" | Select-Object DeviceID,Size,FreeSpace | ConvertTo-Json -Compress',
      ),
    );
  }
  const df = sh("df", ["-k", "/"]);
  if (!df) return null;
  const line = df.split("\n").find((l, i) => i > 0 && l.trim());
  const parts = (line ?? "").split(/\s+/).filter(Boolean);
  const usedPct = parts[4] ? Number(String(parts[4]).replace("%", "")) : null;
  if (!Number.isFinite(usedPct)) return null;
  return { subject: "/", usedPct, usedKB: Number(parts[2] ?? 0), availKB: Number(parts[3] ?? 0) };
}

const DEFAULT_SERVICES = IS_WIN ? ["node", "postgres"] : ["facet-service", "postgres"];

// 一个"服务"在进程表里可能不叫这个名字：本机的 facet 是 `node facet-service.mjs facet/index.js`，
// 按进程名匹配会得到 missing —— 假 warn 比没有告警更糟（会训练人不看告警）。
const SERVICE_HINTS = {
  "facet-service": ["facet-service.mjs", "facet/index.js"],
  postgres: ["postgres"],
};

function serviceStates(names = (process.env.OPS_SERVICE_NAMES ? process.env.OPS_SERVICE_NAMES.split(",") : DEFAULT_SERVICES)) {
  if (IS_WIN) {
    return names.map((name) => {
      const out = ps(
        `$p = Get-Process -Name '${String(name).replace(/'/g, "''")}' -ErrorAction SilentlyContinue | Select-Object -First 1; if ($p) { "$($p.Id)" }`,
      );
      const pid = out ? Number(out.trim()) : null;
      return { name, running: Number.isFinite(pid) && pid > 0, pid: Number.isFinite(pid) ? pid : null };
    });
  }
  // 用 command 而不是 comm：要在完整命令行里命中 "facet-service.mjs" / postgres
  const table = sh("ps", ["-axo", "pid,command"]);
  if (!table) return [];
  const lines = table.split("\n");
  return names.map((name) => {
    const hints = SERVICE_HINTS[name] ?? [name];
    // 排除自身与 tide-launch 包装器：它们的命令行里也带着 facet/index.js，会冒充 pid
    const hit = lines.find(
      (l) => hints.some((h) => l.includes(h)) && !l.includes("ops-agent.mjs") && !l.includes("tide-launch"),
    );
    return { name, running: Boolean(hit), pid: hit ? Number(hit.trim().split(/\s+/)[0]) : null };
  });
}

async function post(url, payload) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

async function cmdEnroll({ url, token, "node-id": nodeFlag, platform }) {
  const nodeId = nodeFlag || DEFAULT_NODE_ID;
  if (!token) throw new Error("enroll 需要 --token");
  const holder = generateHolderKey();
  const out = await post(`${url}/api/ops/enroll`, {
    joinToken: token,
    holderSpki: holder.holderSpki,
    platform: platform || process.platform,
  });
  if (!out.body?.ok) {
    console.error("enroll 失败", out.status, out.body);
    process.exit(1);
  }
  saveState(nodeId, {
    nodeId,
    platform: platform || process.platform,
    holderSpki: holder.holderSpki,
    privateKeyPem: holder.privateKeyPem,
    credential: out.body.credential,
    expiresAt: out.body.expiresAt,
    enrolledAt: Date.now(),
  });
  console.log(JSON.stringify({ ok: true, nodeId, expiresAt: new Date(out.body.expiresAt).toISOString() }));
}

async function maybeRotate({ nodeId, state, url }) {
  const left = Number(state.expiresAt ?? 0) - Date.now();
  if (left > 2 * 3600 * 1000) return state;
  const privateKey = crypto.createPrivateKey(state.privateKeyPem);
  const bodyHash = bodyHashOf({ nodeId, newHolderSpki: null });
  const proof = buildProof({ privateKey, method: "POST", path: "/api/ops/rotate", bodyHash });
  const out = await post(`${url}/api/ops/rotate`, { nodeId, credential: state.credential, proof, newHolderSpki: null });
  if (!out.body?.ok) {
    // 轮换失败不能让代理假装没事：把错误抛出去，由调用方标记 error 事件
    throw new Error(`rotate ${out.status} ${out.body?.code}: ${out.body?.reason}`);
  }
  const next = { ...state, credential: out.body.credential, expiresAt: out.body.expiresAt, rotatedAt: Date.now() };
  saveState(nodeId, next);
  console.log(JSON.stringify({ rotated: true, nodeId, expiresAt: new Date(out.body.expiresAt).toISOString() }));
  return next;
}

/** runDiagnostic：只读采集（不改机器状态）。Windows 上 df/ps 不存在就少那几项，不假装。 */
function runDiagnostic() {
  const events = collect();
  return {
    host: os.hostname(),
    platform: `${process.platform}-${process.arch}`,
    release: os.release(),
    uptimeSec: Math.round(os.uptime()),
    loadavg: os.loadavg().map((n) => Number(n.toFixed(2))),
    cpuCount: os.cpus()?.length ?? null,
    memTotalMB: Math.round(os.totalmem() / 1048576),
    memFreeMB: Math.round(os.freemem() / 1048576),
    volumes: events.filter((e) => e.kind === "disk.pressure").map((e) => ({ subject: e.subject, ...e.payload })),
    services: events.filter((e) => e.kind === "service.state").map((e) => ({ subject: e.subject, ...e.payload })),
    collectedAt: Date.now(),
  };
}

/**
 * 执行一条下发动作并回执。白名单之外的动作用 failed 回执——"代理不认识"必须让
 * 平台看见（否则动作会静默挂到 expired，看起来像网络问题）。
 */
async function executeAction({ url, nodeId, state, action }) {
  const privateKey = crypto.createPrivateKey(state.privateKeyPem);
  let outcome = "done";
  let result = null;
  if (action?.action === "runDiagnostic") {
    try {
      result = runDiagnostic();
    } catch (error) {
      outcome = "failed";
      result = { error: String(error?.message ?? error) };
    }
  } else {
    outcome = "failed";
    result = { error: `本机代理不认识动作 ${action?.action}` };
  }
  const bodyHash = bodyHashOf({ nodeId, actionId: action.actionId, state: outcome, result });
  const proof = buildProof({ privateKey, method: "POST", path: "/api/ops/act-result", bodyHash });
  const out = await post(`${url}/api/ops/act-result`, {
    nodeId,
    credential: state.credential,
    proof,
    bodyHash,
    actionId: action.actionId,
    state: outcome,
    result,
  });
  return { actionId: action.actionId, action: action.action, outcome, status: out.status, ok: Boolean(out.body?.ok), code: out.body?.code ?? null };
}

async function cmdOnce({ url, "node-id": nodeFlag }) {
  const nodeId = nodeFlag || DEFAULT_NODE_ID;
  let state = loadState(nodeId);
  if (!state) throw new Error(`没有 ${nodeId} 的本地状态，先 enroll`);
  state = await maybeRotate({ nodeId, state, url });
  const privateKey = crypto.createPrivateKey(state.privateKeyPem);
  const events = collect();
  const bodyHash = reportBodyHash({ nodeId, events });
  const proof = buildProof({ privateKey, method: "POST", path: "/api/ops/report", bodyHash });
  const out = await post(`${url}/api/ops/report`, { nodeId, credential: state.credential, proof, bodyHash, events });
  console.log(JSON.stringify({ status: out.status, ok: Boolean(out.body?.ok), accepted: out.body?.accepted, code: out.body?.code, events: events.length }));
  // 上报的响应顺带带回待执行动作：动作只有一个入口，机器不需要另开常驻轮询。
  const pending = Array.isArray(out.body?.pendingActions) ? out.body.pendingActions : [];
  for (const action of pending) {
    const receipt = await executeAction({ url, nodeId, state, action });
    console.log(JSON.stringify({ receipt }));
  }
  if (!out.body?.ok) process.exitCode = 2;
}

async function cmdStatus({ "node-id": nodeFlag }) {
  const nodeId = nodeFlag || DEFAULT_NODE_ID;
  const state = loadState(nodeId);
  if (!state) {
    console.log(JSON.stringify({ nodeId, enrolled: false }));
    return;
  }
  console.log(
    JSON.stringify({
      nodeId,
      enrolled: true,
      platform: state.platform,
      holderFingerprint: holderSpkiFromPem(state.privateKeyPem).slice(0, 16),
      expiresAt: new Date(state.expiresAt).toISOString(),
      expiresInHours: Number(((state.expiresAt - Date.now()) / 3600000).toFixed(2)),
    }),
  );
}

async function main() {
  const { cmd, opts } = parseArgs(process.argv.slice(2));
  const url = String(opts.url || "http://127.0.0.1:4711").replace(/\/$/, "");
  // 采集面自述：便于事后审计"这台机器到底被采了什么"
  console.error(`[ops-agent] 采集面=processes/listening_ports(no)/volumes/services；不采环境变量/凭据/用户文档`);
  if (cmd === "enroll") return cmdEnroll({ ...opts, url });
  if (cmd === "once") return cmdOnce({ ...opts, url });
  if (cmd === "status") return cmdStatus(opts);
  if (cmd === "loop") {
    const interval = Math.max(5000, Number(opts.interval) || 30000);
    for (;;) {
      try {
        await cmdOnce({ ...opts, url });
      } catch (error) {
        console.error(`[ops-agent] ${error?.message ?? error}`);
      }
      await new Promise((r) => setTimeout(r, interval));
    }
  }
  console.error(`未知命令: ${cmd}`);
  process.exit(1);
}

// 只有被直接执行才跑 CLI；被测试 import 时不得触发 main（否则一条 import 就会去连平台）。
const isEntry = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntry) {
  main().catch((error) => {
    console.error(`[ops-agent] 失败: ${error?.message ?? error}`);
    process.exit(1);
  });
}
