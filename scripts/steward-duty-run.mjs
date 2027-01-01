#!/usr/bin/env node
// ── steward-duty-run: one self-contained duty round for the steward team ────
// (openspec: steward-duty-workflow, facet-work-duty-executor 1.1)
//
// THIN CALLER. The round itself — collection, `planDutyRun` capability-based
// role selection, memory recall/write-back, the duty prompt, the ACP turn, the
// JSON contract, inbox consumption and the report — lives once in
// `lib/steward-duty-workflow.js::runStewardDutyRound` so this runner and the
// `facet work` duty executor cannot drift apart. This file only contributes
// what is genuinely CLI/process specific:
//   · argv parsing, the pack manifest file read;
//   · the ACP seam: `facet chat --harness <h> --pack <manifest> --agent <role>`
//     spawned once, its final JSON line parsed;
//   · the JSON envelope on stdout + the process exit code.
//
// 记忆接线（openspec: steward-team-memory-wiring）：默认开。轮前按本次 assignee
// 解析岗位令牌（STEWARD_ROLE_TOKEN_<ROLE> → role-tokens.json），把 recall 到的
// 记忆有界拼进 prompt，并把令牌注入 chat 子进程 env（acp-obligations 据此挂上
// fd-memory + library）；轮后在报告落盘之后写一条永忆页。缺令牌/服务不可达
// 一律降级成报告里的 memory.wired=false 或 memory.skipped，不阻断只读值守。
// `--no-memory` 显式关闭整条链（报告写 reason="disabled-by-flag"）。
//
// Exit codes (never conflate unknown with pass):
//   0  contract-valid verdict with status=healthy
//   3  contract-valid verdict with status=issue (escalation fields in output)
//   4  contract-valid verdict with status=unknown (evidence missing/unreadable)
//   1  run failed or the answer broke the JSON contract (not a verdict)
//   2  resolve/config error (unknown duty, no eligible role, bad manifest)
//
// Usage:
//   node scripts/steward-duty-run.mjs --duty tide-watch [--harness doubao]
//        [--pack packs/facet-steward-team/manifest.json] [--fixture input.json]
//        [--work-dir dir] [--out-dir dir] [--unavailable scout,scribe]
//        [--timeout-ms 840000] [--plan-only] [--no-write]
//        [--no-consume-inbox] [--no-memory] [--memory-url URL]
//        [--act] [--policy path/to/act-policy.json] [--json]

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runStewardDutyRound } from "../lib/steward-duty-workflow.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const arg = (name, fallback = null) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : fallback;
};
const flag = (name) => process.argv.includes(`--${name}`);

const dutyId = arg("duty", "tide-watch");
const packPath = path.resolve(arg("pack", path.join(ROOT, "packs", "facet-steward-team", "manifest.json")));
const harness = arg("harness", process.env.STEWARD_DUTY_HARNESS || "doubao");
const fixtureArg = arg("fixture", null);
const timeoutMs = Number(arg("timeout-ms", "840000"));
const unavailable = String(arg("unavailable", "")).split(",").map((s) => s.trim()).filter(Boolean);
const planOnly = flag("plan-only");
const noWrite = flag("no-write");
const noConsumeInbox = flag("no-consume-inbox");
const noMemory = flag("no-memory");
const noEscalation = flag("no-escalation");
const memoryUrl = arg("memory-url", null);
const workDirArg = arg("work-dir", null);
const outDirArg = arg("out-dir", null);
// openspec: steward-watch-act — 运行门默认关闭：不传 --act 时连策略文件都不读。
const actMode = flag("act");
const actPolicyPath = arg("policy", process.env.STEWARD_ACT_POLICY_PATH || null);

function emit(obj, code) {
  process.stdout.write(`${JSON.stringify(obj, null, 2)}\n`);
  process.exit(code);
}

let manifest;
try {
  manifest = JSON.parse(fs.readFileSync(packPath, "utf8"));
} catch (err) {
  emit({ ok: false, stage: "manifest", error: { code: "MANIFEST_UNREADABLE", message: `${packPath}: ${String(err?.message ?? err)}` } }, 2);
}

let fixture = null;
let fixturePath = null;
if (fixtureArg) {
  fixturePath = path.resolve(fixtureArg);
  try {
    fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
  } catch (err) {
    emit({ ok: false, stage: "input", error: { code: "INPUT_FAILED", message: `${fixturePath}: ${String(err?.message ?? err)}` } }, 1);
  }
}

const facetBin = process.env.FACET_BIN || "facet";

// 2026-12-24 用户决定「全部走 doubao-cdp」：doubao 系 harness 一律注入桌面 CDP 桥
// （与 tide-run-backlog 同一接缝 FACET_ACP_BIN=scripts/acp-cdp-bridge.mjs）——
// 原生 `doubao acp serve` 在高负载下 spawnSync ETIMEDOUT（04:56 值守首跑 rc=1）。
// 关闸沿用 TIDE_DOUBAO_CDP_BRIDGE=0；非 doubao harness 不动。
const chatEnv = { ...process.env };
if (["doubao", "doubao-cdp", "doubao-acp"].includes(String(harness ?? "").trim().toLowerCase())) {
  const rawBridge = process.env.TIDE_DOUBAO_CDP_BRIDGE;
  const bridgePath = rawBridge === "0" ? "" : (rawBridge || path.join(ROOT, "scripts", "acp-cdp-bridge.mjs"));
  if (bridgePath && fs.existsSync(bridgePath)) chatEnv.FACET_ACP_BIN = bridgePath;
}

// facet chat prints human progress lines before its final JSON payload.
function lastJsonLine(raw) {
  const lines = String(raw ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].startsWith("{")) continue;
    try { return JSON.parse(lines[i]); } catch { /* keep scanning */ }
  }
  return null;
}

// The ACP seam: one `facet chat` turn in the round's work dir. A chat that
// cannot run (spawn error / non-zero exit / no JSON envelope) THROWS — the
// round then settles it as a failed run with `validated:false`, never as a
// verdict.
function openSession(ctx) {
  const res = spawnSync(
    facetBin,
    [
      "chat",
      "--harness", harness,
      "--pack", packPath,
      "--agent", ctx.planned.assignee.id,
      "--work", ctx.workDir,
      "--prompt", ctx.prompt,
      "--json",
    ],
    {
      encoding: "utf8",
      timeout: ctx.timeoutMs,
      maxBuffer: 32 * 1024 * 1024,
      // ctx.env carries the round's memory role-token patch; keep the bridge
      // selection from chatEnv without clobbering it.
      env: { ...chatEnv, ...(ctx.env ?? {}) },
    },
  );
  const stdout = String(res.stdout ?? "");
  const stderr = String(res.stderr ?? "");
  try { fs.writeFileSync(path.join(ctx.workDir, "chat.stdout.log"), stdout); } catch { /* best-effort */ }
  try { fs.writeFileSync(path.join(ctx.workDir, "chat.stderr.log"), stderr); } catch { /* best-effort */ }

  const chat = res.error ? null : lastJsonLine(stdout);
  const chatMeta = {
    ok: Boolean(chat) && res.status === 0,
    exitCode: res.status ?? null,
    signal: res.signal ?? null,
    elapsedMs: chat?.elapsedMs ?? null,
    stopReason: chat?.stopReason ?? null,
    harness: chat?.harness ?? null,
    error: res.error ? String(res.error.message ?? res.error).slice(0, 200) : null,
  };
  if (!chatMeta.ok) {
    const err = new Error(`facet chat failed (exit=${res.status ?? "null"}${res.error ? `, error=${String(res.error.message ?? res.error).slice(0, 120)}` : ""})`);
    err.code = "CHAT_FAILED";
    err.chat = chatMeta;
    throw err;
  }
  return {
    chat: chatMeta,
    session: {
      async turn() {
        return { text: chat.text ?? "", stopReason: chat.stopReason ?? null, chat: chatMeta };
      },
    },
  };
}

const result = await runStewardDutyRound({
  duty: dutyId,
  manifest,
  fixture,
  fixturePath: fixturePath,
  packPath,
  harness,
  unavailable,
  openSession,
  workDir: workDirArg,
  outDir: outDirArg,
  noWrite,
  planOnly,
  consumeInbox: !noConsumeInbox,
  noMemory,
  memoryUrl: memoryUrl ?? undefined,
  escalation: !noEscalation,
  act: actMode,
  actPolicyPath,
  timeoutMs,
  env: process.env,
  repoRoot: ROOT,
});

if (result.stage === "plan") {
  emit({
    ok: true,
    stage: "plan",
    planned: result.planned,
    inputSource: result.inputSource,
    input: result.input,
    promptChars: result.promptChars,
    prompt: result.prompt,
  }, 0);
}

if (result.stage === "done") {
  emit({
    ok: result.ok,
    stage: "done",
    duty: result.duty,
    assignee: result.assignee,
    escalation: result.escalation,
    harness: result.harness,
    status: result.status,
    validated: result.validated,
    errors: result.errors,
    chatOk: result.chatOk,
    chatElapsedMs: result.chatElapsedMs ?? null,
    output: result.output,
    watchAct: result.watchAct ?? null,
    memory: result.memory ?? null,
    ...(result.escalationDelivery ? { escalationDelivery: result.escalationDelivery } : {}),
    report: result.report,
    workDir: result.workDir,
    ...(result.inboxConsume ? { inboxConsume: result.inboxConsume } : {}),
  }, result.exitCode);
}

// args / input / resolve / session config failures keep their historic shapes.
const failure = { ok: false, stage: result.stage };
if (result.stage === "resolve") failure.duty = result.duty;
failure.error = result.error;
if (result.workDir) failure.workDir = result.workDir;
if (result.chat) failure.chatOk = false;
emit(failure, result.exitCode ?? 1);