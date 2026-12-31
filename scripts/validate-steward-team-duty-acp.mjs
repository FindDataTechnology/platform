#!/usr/bin/env node
// Manual ACP validation for steward-team-duty (not part of unit-test gates).
// Resolves a duty by capability, then runs a real ACP turn with
// `facet chat --harness doubao --pack <manifest> --agent <resolved role> --json`.
// Verifies: pack skill/persona materialize for the resolved role, and the agent
// answers with the structured duty JSON contract (status/evidence/changes/...).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { planDutyRun } from "../lib/steward-team-duty.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name, fallback = null) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const packPath = path.resolve(arg("pack", path.join(ROOT, "packs/facet-steward-team/manifest.json")));
const dutyId = arg("duty", "tide-watch");
const harness = arg("harness", "doubao");
const fixturePath = arg("fixture", null);
const manifest = JSON.parse(fs.readFileSync(packPath, "utf8"));
const input = fixturePath
  ? JSON.parse(fs.readFileSync(path.resolve(fixturePath), "utf8"))
  : {
      heartbeatAgeMs: 120,
      diskFreeGb: 14,
      diskUsedPercent: 94,
      note: "本地合成读数，仅用于验证值守输出契约",
    };

const plan = planDutyRun({ manifest, duty: dutyId, input });
if (!plan.ok) {
  console.error("resolve failed:", JSON.stringify(plan.error));
  process.exit(2);
}

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "steward-duty-acp-"));
console.log(JSON.stringify({
  step: "resolved",
  duty: plan.duty.id,
  ownerTeam: plan.ownerTeam,
  assignee: plan.assignee,
  capabilities: plan.capabilities,
  escalation: plan.escalation,
  workDir,
}));

const validationPrompt = [
  plan.prompt,
  "",
  "## 本次验证约束",
  "以上输入是调用方已采集好的只读工具结果（合成 fixture），不需要调用任何工具、不要读取文件、不要执行命令；直接依据输入返回 JSON，evidence 中逐条引用输入字段与数值即可。只输出 JSON，不要附加解释。",
].join("\n");

const res = spawnSync(
  "facet",
  [
    "chat",
    "--harness", harness,
    "--pack", packPath,
    "--agent", plan.assignee.id,
    "--work", workDir,
    "--prompt", validationPrompt,
    "--json",
  ],
  { encoding: "utf8", timeout: 260000, maxBuffer: 16 * 1024 * 1024 },
);

const stdout = (res.stdout || "").trim();
const stderr = (res.stderr || "").trim();
fs.writeFileSync(path.join(workDir, "chat.stdout.log"), res.stdout || "");
fs.writeFileSync(path.join(workDir, "chat.stderr.log"), res.stderr || "");

// facet chat prints human progress lines on stdout before its final JSON
// payload, so take the last JSON object line (or the whole stdout if pure JSON).
const parseChatJson = (raw) => {
  try { return JSON.parse(raw); } catch {}
  const lines = raw.split("\n").map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].startsWith("{")) continue;
    try { return JSON.parse(lines[i]); } catch {}
  }
  return null;
};

const chat = parseChatJson(stdout);
if (res.status !== 0 || !chat) {
  console.error(JSON.stringify({
    step: "facet-chat",
    exitCode: res.status,
    signal: res.signal,
    parsed: Boolean(chat),
    workDir,
    stderr: stderr.slice(0, 2000),
    stdoutTail: stdout.slice(-2000),
  }));
  process.exit(1);
}

const text = String(chat.text ?? "").trim();
const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
const jsonText = fenced ? fenced[1].trim() : text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
let dutyOutput = null;
try {
  dutyOutput = JSON.parse(jsonText);
} catch (err) {
  console.error(JSON.stringify({ step: "parse-duty-json", error: String(err), text: text.slice(0, 2000) }));
  process.exit(1);
}

const errors = [];
if (!["healthy", "issue", "unknown"].includes(dutyOutput.status)) errors.push(`invalid status: ${JSON.stringify(dutyOutput.status)}`);
if (typeof dutyOutput.summary !== "string" || !dutyOutput.summary.trim()) errors.push("missing summary");
if (!Array.isArray(dutyOutput.evidence)) errors.push("evidence must be an array");
if (!Array.isArray(dutyOutput.changes)) errors.push("changes must be an array");
if (!(dutyOutput.escalate === null || typeof dutyOutput.escalate === "object")) errors.push("escalate must be null or object");
if (typeof dutyOutput.needsUserDecision !== "boolean") errors.push("needsUserDecision must be boolean");

const packDir = path.join(workDir, ".facet", "pack", "facet-steward-team", plan.assignee.id);
const skillFiles = [];
const collect = (dir) => {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collect(full);
    else skillFiles.push(path.relative(workDir, full));
  }
};
collect(packDir);
const skillMaterialized = skillFiles.some((f) => f.includes("steward-duty"));
if (!skillMaterialized) errors.push("steward-duty skill was not materialized under .facet/pack");

console.log(JSON.stringify({
  step: "validated",
  harness: chat.harness,
  pack: chat.pack,
  elapsedMs: chat.elapsedMs,
  stopReason: chat.stopReason,
  dutyOutput,
  packFiles: skillFiles,
  skillMaterialized,
  errors,
  ok: errors.length === 0,
}, null, 2));
process.exit(errors.length === 0 ? 0 : 1);