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

  // volumes（磁盘压力）
  const df = sh("df", ["-k", "/"]);
  if (df) {
    const line = df.split("\n").find((l, i) => i > 0 && l.trim());
    const parts = (line ?? "").split(/\s+/).filter(Boolean);
    const usedPct = parts[4] ? Number(String(parts[4]).replace("%", "")) : null;
    if (Number.isFinite(usedPct)) {
      events.push({
        kind: "disk.pressure",
        subject: "/",
        severity: usedPct >= 90 ? "warn" : "info",
        payload: { usedPct, usedKB: Number(parts[2] ?? 0), availKB: Number(parts[3] ?? 0) },
      });
    }
  }

  // services：只看几个已登记的服务是否在跑（不扫全进程命令行）
  const ps = sh("ps", ["-axo", "pid,comm"]);
  if (ps) {
    const lines = ps.split("\n");
    for (const name of ["facet-service", "postgres"]) {
      const hit = lines.find((l) => l.includes(name));
      events.push({
        kind: "service.state",
        subject: name,
        severity: hit ? "info" : "warn",
        payload: { state: hit ? "running" : "missing", pid: hit ? Number(hit.trim().split(/\s+/)[0]) : null },
      });
    }
  }

  return events;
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

main().catch((error) => {
  console.error(`[ops-agent] 失败: ${error?.message ?? error}`);
  process.exit(1);
});
