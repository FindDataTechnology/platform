#!/usr/bin/env node
// ── steward-duty-run: one self-contained duty round for the steward team ────
// (openspec: steward-duty-workflow)
//
// The steward team takes over the recurring Tide/Facet duty rounds without a
// human in the loop for the read-only part:
//   1. collect read-only telemetry (tide-watch) or accept a --fixture input;
//   2. resolve which role holds the duty's capabilities (`planDutyRun` in
//      lib/steward-team-duty.js — capability based, never a default role);
//   3. run a real ACP turn with the pack + resolved role
//      (`facet chat --harness <h> --pack <manifest> --agent <role> --prompt ...`);
//   4. parse + validate the structured duty JSON contract and persist a report
//      under ~/.facet/data/steward-duty/reports/.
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
//        [--timeout-ms 240000] [--plan-only] [--no-write] [--json]

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { STEWARD_DUTIES, planDutyRun } from "../lib/steward-team-duty.js";
import {
  DUTY_REPORT_SCHEMA,
  collectTideWatchInput,
  dutyReportFileName,
  parseDutyJsonFromText,
  validateDutyOutput,
} from "../lib/steward-duty-workflow.js";
import { collectStewardInbox, agentMessagePgUrl } from "../lib/agent-message-store.js";
import { consumeStewardInbox } from "../lib/steward-inbox-consume.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const arg = (name, fallback = null) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : fallback;
};
const flag = (name) => process.argv.includes(`--${name}`);

const dutyId = arg("duty", "tide-watch");
const packPath = path.resolve(arg("pack", path.join(ROOT, "packs", "facet-steward-team", "manifest.json")));
const harness = arg("harness", process.env.STEWARD_DUTY_HARNESS || "doubao");
const fixturePath = arg("fixture", null);
const timeoutMs = Number(arg("timeout-ms", "240000"));
const unavailable = String(arg("unavailable", "")).split(",").map((s) => s.trim()).filter(Boolean);
const planOnly = flag("plan-only");
const noWrite = flag("no-write");
const noConsumeInbox = flag("no-consume-inbox");

function emit(obj, code) {
  process.stdout.write(`${JSON.stringify(obj, null, 2)}\n`);
  process.exit(code);
}

if (!STEWARD_DUTIES[dutyId]) {
  emit({ ok: false, stage: "args", error: { code: "UNKNOWN_DUTY", message: `unknown duty: ${dutyId}; known: ${Object.keys(STEWARD_DUTIES).join(", ")}` } }, 2);
}

let manifest;
try {
  manifest = JSON.parse(fs.readFileSync(packPath, "utf8"));
} catch (err) {
  emit({ ok: false, stage: "manifest", error: { code: "MANIFEST_UNREADABLE", message: `${packPath}: ${String(err?.message ?? err)}` } }, 2);
}

let input;
let inputSource;
try {
  if (fixturePath) {
    input = JSON.parse(fs.readFileSync(path.resolve(fixturePath), "utf8"));
    inputSource = { kind: "fixture", path: path.resolve(fixturePath) };
  } else if (dutyId === "tide-watch") {
    input = collectTideWatchInput({ now: Date.now(), home: os.homedir(), repoRoot: ROOT, env: process.env });
    inputSource = { kind: "collected", collector: "steward-duty-workflow.collectTideWatchInput" };
    // openspec: facet-agent-comm 2.2 — 值守即闭环：每轮 tide-watch 先扫一遍 Tide 收尾
    // 发言里的卡点（tide-blocker-scan，同 fp 合并 occurrences），再读 role:tide-steward
    // 未结收件箱随值守输入进 prompt；无 PG 目标 / 读失败不阻断值守。
    try {
      if (String(process.env.TIDE_BLOCKER_SCAN ?? "1") !== "0" && agentMessagePgUrl(process.env)) {
        const { scanMain } = await import("./tide-blocker-scan.mjs");
        let scanOut = "";
        const sink = { write: (chunk) => { scanOut += String(chunk); } };
        const rc = await scanMain(["--since", process.env.TIDE_BLOCKER_SINCE || "2h"], { stdout: sink, stderr: sink, env: process.env });
        let summary = null;
        try { summary = JSON.parse(scanOut.trim().split("\n").pop() || "null"); } catch { summary = null; }
        input.blockerScan = summary ? { rc, ...summary } : { rc };
      }
    } catch (err) {
      input.blockerScan = { ok: false, error: String(err?.message ?? err).slice(0, 200) };
    }
    try {
      input.agentInbox = collectStewardInbox({ env: process.env, now: Date.now() });
    } catch (err) {
      input.agentInbox = { ok: false, error: String(err?.message ?? err).slice(0, 200) };
    }
  } else {
    input = {};
    inputSource = { kind: "empty", note: "tide-diagnose expects caller-provided context via --fixture" };
  }
} catch (err) {
  emit({ ok: false, stage: "input", error: { code: "INPUT_FAILED", message: String(err?.message ?? err).slice(0, 300) } }, 1);
}

const plan = planDutyRun({ manifest, duty: dutyId, input, unavailable });
if (!plan.ok) {
  emit({ ok: false, stage: "resolve", duty: dutyId, error: plan.error }, 2);
}

const planned = {
  duty: plan.duty.id,
  title: plan.duty.title,
  ownerTeam: plan.ownerTeam,
  assignee: plan.assignee,
  capabilities: plan.capabilities,
  candidates: plan.candidates,
  escalation: plan.escalation,
  reason: plan.reason,
};

if (planOnly) {
  emit({ ok: true, stage: "plan", planned, inputSource, input, promptChars: String(plan.prompt ?? "").length, prompt: plan.prompt }, 0);
}

const workDir = path.resolve(arg("work-dir", fs.mkdtempSync(path.join(os.tmpdir(), "steward-duty-run-"))));
fs.mkdirSync(workDir, { recursive: true });
const outDir = path.resolve(arg("out-dir", path.join(os.homedir(), ".facet", "data", "steward-duty", "reports")));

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
const res = spawnSync(
  facetBin,
  [
    "chat",
    "--harness", harness,
    "--pack", packPath,
    "--agent", plan.assignee.id,
    "--work", workDir,
    "--prompt", plan.prompt,
    "--json",
  ],
  { encoding: "utf8", timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, env: chatEnv },
);

const stdout = String(res.stdout ?? "");
const stderr = String(res.stderr ?? "");
try { fs.writeFileSync(path.join(workDir, "chat.stdout.log"), stdout); } catch { /* best-effort */ }
try { fs.writeFileSync(path.join(workDir, "chat.stderr.log"), stderr); } catch { /* best-effort */ }

// facet chat prints human progress lines before its final JSON payload.
function lastJsonLine(raw) {
  const lines = String(raw ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].startsWith("{")) continue;
    try { return JSON.parse(lines[i]); } catch { /* keep scanning */ }
  }
  return null;
}

const chat = res.error ? null : lastJsonLine(stdout);
const runAt = Date.now();

const finish = ({ exitCode, status, validated, errors, output }) => {
  // facet-agent-comm 值守闭环（2026-12-25）：真机 tide-watch 轮次用 Tide 台账事实消费
  // 一批 role:tide-steward 收件箱（archived/done → resolve；仍 in-flight → ack 认领）。
  // fixture / --no-consume-inbox / STEWARD_INBOX_CONSUME=0 跳过，一条都不写。
  let inboxConsume = null;
  if (
    !fixturePath &&
    plan.duty.id === "tide-watch" &&
    inputSource?.kind === "collected" &&
    !noConsumeInbox &&
    String(process.env.STEWARD_INBOX_CONSUME ?? "1") !== "0" &&
    agentMessagePgUrl(process.env)
  ) {
    try {
      const lim = Number(process.env.STEWARD_INBOX_CONSUME_LIMIT ?? "") || 40;
      inboxConsume = consumeStewardInbox({ env: process.env, limit: lim, apply: true, now: runAt });
    } catch (err) {
      inboxConsume = { ok: false, error: String(err?.message ?? err).slice(0, 200) };
    }
  }
  const report = {
    schema: DUTY_REPORT_SCHEMA,
    duty: plan.duty.id,
    runAt: new Date(runAt).toISOString(),
    harness,
    planned,
    inputSource,
    input,
    chat: {
      ok: Boolean(chat) && res.status === 0,
      exitCode: res.status ?? null,
      signal: res.signal ?? null,
      elapsedMs: chat?.elapsedMs ?? null,
      stopReason: chat?.stopReason ?? null,
      harness: chat?.harness ?? null,
      error: res.error ? String(res.error.message ?? res.error).slice(0, 200) : null,
    },
    verdict: { status, validated, errors, output },
    workDir,
    ...(inboxConsume ? { inboxConsume } : {}),
  };
  let saved = null;
  if (!noWrite && validated) {
    try {
      fs.mkdirSync(outDir, { recursive: true });
      saved = path.join(outDir, dutyReportFileName({ duty: plan.duty.id, status, now: runAt }));
      fs.writeFileSync(saved, `${JSON.stringify(report, null, 2)}\n`);
    } catch (err) {
      saved = null;
      report.reportWriteError = String(err?.message ?? err).slice(0, 200);
    }
  }
  emit({
    ok: exitCode === 0 || exitCode === 3,
    stage: "done",
    duty: plan.duty.id,
    assignee: plan.assignee,
    escalation: plan.escalation,
    harness,
    status,
    validated,
    errors,
    chatOk: report.chat.ok,
    chatElapsedMs: report.chat.elapsedMs ?? null,
    output,
    report: saved,
    workDir,
    ...(inboxConsume ? { inboxConsume } : {}),
  }, exitCode);
};

if (!chat || res.status !== 0) {
  finish({
    exitCode: 1,
    status: "invalid",
    validated: false,
    errors: [`facet chat failed (exit=${res.status ?? "null"}${res.error ? `, error=${String(res.error.message ?? res.error).slice(0, 120)}` : ""})`],
    output: null,
  });
}

const parsedJson = parseDutyJsonFromText(chat.text ?? "");
if (!parsedJson.ok) {
  finish({ exitCode: 1, status: "invalid", validated: false, errors: [parsedJson.error], output: null });
}
const validation = validateDutyOutput(parsedJson.value);
if (!validation.ok) {
  finish({ exitCode: 1, status: "invalid", validated: false, errors: validation.errors, output: parsedJson.value });
}
const status = parsedJson.value.status;
finish({
  exitCode: status === "healthy" ? 0 : status === "issue" ? 3 : 4,
  status,
  validated: true,
  errors: [],
  output: parsedJson.value,
});