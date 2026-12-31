// Tide executable judge-gate adapter.
//
// A judge gate is declarative in `method.gates[]` (`type: "judge"`). This
// module turns it into an auditable reviewer run without pretending to be a
// model itself: the reviewer is either
//   - `judge.command`: an external command executed in the packet worktree
//     (context JSON on stdin + env TIDE_JUDGE_CONTEXT), or
//   - `judge.harness`: a local ACP harness invoked through `facet chat --json`.
//
// Both paths must return a strict JSON verdict; anything else fails closed and
// never approves the gate. `sprint judge` records a run synchronously; the
// sprint runner uses `runJudgeGateAsync` to auto-execute gates declared with
// `judge.auto: true` without blocking the event loop.

import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const JUDGE_CONTEXT_SCHEMA = "tide-judge-context/1";
export const JUDGE_VERDICT_SCHEMA = "tide-judge-verdict/1";
export const DEFAULT_JUDGE_TIMEOUT_MS = 600_000;

const MAX_FINDINGS = 50;
const MAX_TEXT = 16_000;

function tailText(value, max = 800) {
  const raw = String(value ?? "").trim();
  return raw.length > max ? raw.slice(-max) : raw;
}

function asText(value, max = MAX_TEXT) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

/** Normalized judge configuration declared on a `judge` gate. */
export function judgeConfigOf(gate) {
  const raw = gate?.judge && typeof gate.judge === "object" && !Array.isArray(gate.judge) ? gate.judge : {};
  return {
    command: asText(raw.command, 1000) || null,
    harness: asText(raw.harness, 64) || null,
    rubric: asText(raw.rubric, 4000) || asText(gate?.description, 2000) || "",
    timeoutMs: Number.isFinite(Number(raw.timeoutMs)) ? Number(raw.timeoutMs) : DEFAULT_JUDGE_TIMEOUT_MS,
    auto: raw.auto === true,
  };
}

function verdictToken(value) {
  if (typeof value !== "string") return null;
  const token = value.trim().toLowerCase();
  if (["approve", "approved", "pass", "passed", "accept", "accepted", "ok", "yes", "true"].includes(token)) return true;
  if (["reject", "rejected", "fail", "failed", "block", "blocked", "deny", "denied", "no", "false"].includes(token)) return false;
  return null;
}

function normalizeFindings(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw.slice(0, MAX_FINDINGS)) {
    if (typeof item === "string") {
      const message = asText(item, 500);
      if (message) out.push({ message });
      continue;
    }
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const message = asText(item.message ?? item.issue ?? item.summary ?? item.text, 500);
      if (!message) continue;
      const finding = { message };
      const severity = asText(item.severity ?? item.level, 40);
      if (severity) finding.severity = severity;
      const file = asText(item.file ?? item.path, 300);
      if (file) finding.file = file;
      if (Number.isFinite(Number(item.line))) finding.line = Number(item.line);
      out.push(finding);
    }
  }
  return out;
}

/** Validate/normalize an imperative verdict object (already parsed). */
export function normalizeJudgeVerdict(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: "judge verdict must be a JSON object" };
  }
  let approved = null;
  if (typeof value.approved === "boolean") approved = value.approved;
  else if (value.approved !== undefined) approved = verdictToken(String(value.approved));
  if (approved === null && value.decision !== undefined) approved = verdictToken(String(value.decision));
  if (approved === null && value.verdict !== undefined) approved = verdictToken(String(value.verdict));
  if (approved === null) {
    return { ok: false, error: "judge verdict requires boolean `approved` or `decision` in approve/reject" };
  }
  const summary = asText(value.summary ?? value.reason ?? value.rationale ?? value.message ?? value.explanation, 2000)
    || (approved ? "judge approved" : "judge rejected");
  const rawScore = value.score;
  const score = rawScore === undefined || rawScore === null || rawScore === "" ? null : Number(rawScore);
  const findings = normalizeFindings(value.findings ?? value.issues ?? value.problems);
  return {
    ok: true,
    verdict: {
      schema: JUDGE_VERDICT_SCHEMA,
      approved,
      summary,
      ...(score !== null && Number.isFinite(score) ? { score } : {}),
      findings,
    },
  };
}

function parseJsonMaybe(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

function balancedObjects(text) {
  const out = [];
  const source = String(text ?? "");
  for (let i = 0; i < source.length; i += 1) {
    if (source[i] !== "{") continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let j = i; j < source.length; j += 1) {
      const ch = source[j];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          const parsed = parseJsonMaybe(source.slice(i, j + 1));
          if (parsed.ok) out.push(parsed.value);
          break;
        }
      }
    }
  }
  return out;
}

/**
 * Extract and validate a judge verdict from model/command text.
 * Accepts a bare JSON object, fenced JSON, or the last JSON object embedded in
 * surrounding prose. Malformed/unrecognized output fails closed.
 */
export function parseJudgeVerdict(raw) {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return normalizeJudgeVerdict(raw);
  const text = String(raw ?? "").trim();
  if (!text) return { ok: false, error: "judge output is empty" };
  const candidates = [];
  const direct = parseJsonMaybe(text);
  if (direct.ok) candidates.push(direct.value);
  for (const match of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    const fenced = parseJsonMaybe(match[1].trim());
    if (fenced.ok) candidates.push(fenced.value);
  }
  candidates.push(...balancedObjects(text));
  const verdictCandidates = candidates.filter((value) => value && typeof value === "object" && !Array.isArray(value)
    && (value.approved !== undefined || value.decision !== undefined || value.verdict !== undefined));
  const picked = verdictCandidates.length ? verdictCandidates[verdictCandidates.length - 1] : null;
  if (!picked) return { ok: false, error: "judge output does not contain a JSON verdict object", rawTail: tailText(text) };
  const normalized = normalizeJudgeVerdict(picked);
  if (!normalized.ok) return { ...normalized, rawTail: tailText(text) };
  return normalized;
}

/** Build the JSON evidence package passed to an external judge. */
export function buildJudgeContext({ sprint = null, packet = {}, gate = {}, worktree = null } = {}) {
  return {
    schema: JUDGE_CONTEXT_SCHEMA,
    generatedAt: new Date().toISOString(),
    sprint: {
      sprintId: sprint?.sprintId ?? null,
      name: sprint?.name ?? null,
      status: sprint?.status ?? null,
      mode: sprint?.mode ?? sprint?.modeSnapshot?.id ?? null,
      integrationBranch: sprint?.integration?.branch ?? null,
      integrationHead: sprint?.integration?.head ?? null,
    },
    packet: {
      id: packet?.id ?? null,
      title: packet?.title ?? null,
      objective: packet?.objective ?? null,
      scope: packet?.scope ?? null,
      acceptance: packet?.acceptance ?? null,
      conditions: packet?.conditions ?? null,
      storyId: packet?.storyId ?? null,
      changeId: packet?.changeId ?? null,
      blueprint: packet?.blueprint ?? null,
      status: packet?.status ?? null,
      resultMarker: packet?.resultMarker ?? null,
      summary: packet?.summary ?? null,
      branch: packet?.branch ?? null,
      commitSha: packet?.commitSha ?? null,
      changedFiles: Array.isArray(packet?.changedFiles) ? packet.changedFiles : [],
      worktree,
    },
    gate: {
      id: gate?.id ?? null,
      stage: gate?.stage ?? null,
      title: gate?.title ?? null,
      type: gate?.type ?? null,
      required: Boolean(gate?.required),
      description: gate?.description ?? "",
    },
    documents: Array.isArray(packet?.documentResults) ? packet.documentResults : [],
    gates: Array.isArray(packet?.gateResults) ? packet.gateResults : [],
  };
}

export function buildJudgePrompt({ context, gate, rubric = "" } = {}) {
  const lines = [
    "你是 Tide 的独立 judge，只做只读评审，不修改工作树，不提交代码。",
    `你正在裁决门禁 ${gate?.id ?? "unknown"}（${gate?.title ?? "judge"}，阶段 ${gate?.stage ?? "-"}）。`,
    "评审目标：",
    gate?.description ? `- ${gate.description}` : "- 根据工作包目标、产出文档与变更证据判断门禁是否通过。",
  ];
  if (rubric) {
    lines.push("评审标准（rubric）：", rubric);
  }
  lines.push(
    "证据上下文（tide-judge-context/1）：",
    "```json",
    JSON.stringify(context, null, 2),
    "```",
    "要求：",
    "1. 只依据真实文件、变更与证据；缺少关键证据时不要放行。",
    "2. 只输出一个 JSON 对象，不要 Markdown 解释文字。",
    '3. JSON schema：{"approved": true|false, "summary": "一句话裁决理由", "score": 0-100, "findings": [{"severity": "high|medium|low", "message": "...", "file": "..."}]}',
  );
  return lines.join("\n");
}

function defaultExecuteCommand({ command, cwd, input, env, timeoutMs }) {
  return spawnSync("/bin/sh", ["-c", command], {
    cwd,
    input,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
    env,
  });
}

function facetCliPath() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "facet", "cli", "facet.js");
}

function defaultExecuteHarness({ harness, prompt, cwd, env, timeoutMs }) {
  return spawnSync(process.execPath, [facetCliPath(), "chat", "--prompt", prompt, "--work", cwd, "--harness", harness, "--json"], {
    cwd,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
    env,
  });
}

function parseChatJsonOutput(stdout) {
  const lines = String(stdout ?? "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const parsed = parseJsonMaybe(lines[i]);
    if (!parsed.ok || !parsed.value || typeof parsed.value !== "object") continue;
    if (parsed.value.ok === false) {
      return { ok: false, error: parsed.value.error?.message || parsed.value.error || "facet chat returned ok=false" };
    }
    if (typeof parsed.value.text === "string" || typeof parsed.value.output === "string") {
      return { ok: true, text: parsed.value.text ?? parsed.value.output };
    }
  }
  return { ok: false, error: "facet chat --json produced no parseable result line" };
}

/**
 * Execute a judge reviewer and parse its verdict. Never mutates packet state.
 * Returns `{ ok: true, approved, verdict, runner }` or a fail-closed
 * `{ ok: false, code, message, runner, rawTail? }`.
 */
export function runJudgeGate({
  gate,
  context,
  command = null,
  harness = null,
  rubric = null,
  timeoutMs = DEFAULT_JUDGE_TIMEOUT_MS,
  env = process.env,
  executeCommand = null,
  executeHarness = null,
} = {}) {
  const resolved = judgeConfigOf(gate);
  const cmd = asText(command, 1000) || resolved.command;
  const hrn = asText(harness, 64) || resolved.harness;
  const effectiveRubric = rubric !== null && rubric !== undefined ? String(rubric) : resolved.rubric;
  const effectiveTimeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : resolved.timeoutMs;
  if (cmd && hrn) {
    return { ok: false, code: "JUDGE_CONFIG_CONFLICT", message: "judge command and harness are mutually exclusive", runner: null };
  }
  if (!cmd && !hrn) {
    return {
      ok: false,
      code: "JUDGE_NOT_CONFIGURED",
      message: "judge gate has no command/harness; configure method.gates[].judge or pass --command/--harness",
      runner: null,
    };
  }
  const cwd = context?.packet?.worktree ?? null;
  if (!cwd) {
    return { ok: false, code: "JUDGE_WORKTREE_MISSING", message: "packet worktree is required to run a judge", runner: null };
  }
  const contextJson = JSON.stringify(context, null, 2);
  const startedAt = Date.now();
  let res;
  let outputText = "";
  let runner;
  if (cmd) {
    runner = { kind: "command", command: cmd };
    res = (executeCommand ?? defaultExecuteCommand)({
      command: cmd,
      cwd,
      input: contextJson,
      timeoutMs: effectiveTimeout,
      env: {
        ...env,
        TIDE_JUDGE_GATE: String(gate?.id ?? ""),
        TIDE_JUDGE_CONTEXT: contextJson,
      },
    });
    outputText = String(res?.stdout ?? "");
    if (res?.error || res?.status !== 0) {
      return {
        ok: false,
        code: res?.error ? "JUDGE_COMMAND_TIMEOUT" : "JUDGE_COMMAND_FAILED",
        message: res?.error
          ? `judge command failed: ${res.error.message ?? res.error}`
          : `judge command exited ${res?.status ?? "?"}: ${tailText((res?.stderr ?? "") + "\n" + (res?.stdout ?? ""))}`,
        runner: { ...runner, exitCode: res?.status ?? null, elapsedMs: Date.now() - startedAt },
        rawTail: tailText(outputText),
      };
    }
  } else {
    runner = { kind: "harness", harness: hrn };
    const prompt = buildJudgePrompt({ context, gate, rubric: effectiveRubric });
    res = (executeHarness ?? defaultExecuteHarness)({
      harness: hrn,
      prompt,
      cwd,
      timeoutMs: effectiveTimeout,
      env,
    });
    if (res?.error || res?.status !== 0) {
      return {
        ok: false,
        code: res?.error ? "JUDGE_HARNESS_TIMEOUT" : "JUDGE_HARNESS_FAILED",
        message: res?.error
          ? `judge harness failed: ${res.error.message ?? res.error}`
          : `judge harness exited ${res?.status ?? "?"}: ${tailText((res?.stderr ?? "") + "\n" + (res?.stdout ?? ""))}`,
        runner: { ...runner, exitCode: res?.status ?? null, elapsedMs: Date.now() - startedAt },
        rawTail: tailText(res?.stdout),
      };
    }
    const chat = parseChatJsonOutput(res.stdout);
    if (!chat.ok) {
      return {
        ok: false,
        code: "JUDGE_HARNESS_OUTPUT_INVALID",
        message: chat.error,
        runner: { ...runner, exitCode: res?.status ?? null, elapsedMs: Date.now() - startedAt },
        rawTail: tailText(res.stdout),
      };
    }
    outputText = chat.text;
  }

  const parsed = parseJudgeVerdict(outputText);
  const elapsedMs = Date.now() - startedAt;
  if (!parsed.ok) {
    return {
      ok: false,
      code: "JUDGE_VERDICT_INVALID",
      message: parsed.error,
      runner: { ...runner, exitCode: 0, elapsedMs },
      rawTail: parsed.rawTail ?? tailText(outputText),
    };
  }
  return {
    ok: true,
    approved: parsed.verdict.approved,
    verdict: parsed.verdict,
    runner: { ...runner, exitCode: 0, elapsedMs },
  };
}

function spawnCapture({ command, args, cwd, input = null, env, timeoutMs }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    } catch (error) {
      resolve({ status: null, error, stdout: "", stderr: "" });
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {}
      finish({ status: null, error: new Error(`timed out after ${timeoutMs}ms`), stdout, stderr });
    }, Math.max(1, Number(timeoutMs) || DEFAULT_JUDGE_TIMEOUT_MS));
    child.on("error", (error) => finish({ status: null, error, stdout, stderr }));
    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.length > 16 * 1024 * 1024) stdout = stdout.slice(-16 * 1024 * 1024);
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
      if (stderr.length > 16 * 1024 * 1024) stderr = stderr.slice(-16 * 1024 * 1024);
    });
    child.on("close", (code, signal) => {
      finish({ status: code ?? (signal ? 1 : 0), error: null, stdout, stderr });
    });
    try {
      if (input !== null && input !== undefined) child.stdin.end(input);
      else child.stdin.end();
    } catch {}
  });
}

function defaultExecuteCommandAsync({ command, cwd, input, env, timeoutMs }) {
  return spawnCapture({ command: "/bin/sh", args: ["-c", command], cwd, input, env, timeoutMs });
}

function defaultExecuteHarnessAsync({ harness, prompt, cwd, env, timeoutMs }) {
  return spawnCapture({
    command: process.execPath,
    args: [facetCliPath(), "chat", "--prompt", prompt, "--work", cwd, "--harness", harness, "--json"],
    cwd,
    env,
    timeoutMs,
  });
}

/**
 * Async twin of `runJudgeGate` for the sprint runner: never blocks the event
 * loop while a judge command or ACP harness is running.
 */
export async function runJudgeGateAsync({
  gate,
  context,
  command = null,
  harness = null,
  rubric = null,
  timeoutMs = DEFAULT_JUDGE_TIMEOUT_MS,
  env = process.env,
  executeCommand = null,
  executeHarness = null,
} = {}) {
  const resolved = judgeConfigOf(gate);
  const cmd = asText(command, 1000) || resolved.command;
  const hrn = asText(harness, 64) || resolved.harness;
  const effectiveRubric = rubric !== null && rubric !== undefined ? String(rubric) : resolved.rubric;
  const effectiveTimeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : resolved.timeoutMs;
  if (cmd && hrn) {
    return { ok: false, code: "JUDGE_CONFIG_CONFLICT", message: "judge command and harness are mutually exclusive", runner: null };
  }
  if (!cmd && !hrn) {
    return {
      ok: false,
      code: "JUDGE_NOT_CONFIGURED",
      message: "judge gate has no command/harness; configure method.gates[].judge or pass --command/--harness",
      runner: null,
    };
  }
  const cwd = context?.packet?.worktree ?? null;
  if (!cwd) {
    return { ok: false, code: "JUDGE_WORKTREE_MISSING", message: "packet worktree is required to run a judge", runner: null };
  }
  const contextJson = JSON.stringify(context, null, 2);
  const startedAt = Date.now();
  let res;
  let outputText = "";
  let runner;
  if (cmd) {
    runner = { kind: "command", command: cmd };
    res = await (executeCommand ?? defaultExecuteCommandAsync)({
      command: cmd,
      cwd,
      input: contextJson,
      timeoutMs: effectiveTimeout,
      env: {
        ...env,
        TIDE_JUDGE_GATE: String(gate?.id ?? ""),
        TIDE_JUDGE_CONTEXT: contextJson,
      },
    });
    outputText = String(res?.stdout ?? "");
    if (res?.error || res?.status !== 0) {
      return {
        ok: false,
        code: res?.error ? "JUDGE_COMMAND_TIMEOUT" : "JUDGE_COMMAND_FAILED",
        message: res?.error
          ? `judge command failed: ${res.error.message ?? res.error}`
          : `judge command exited ${res?.status ?? "?"}: ${tailText((res?.stderr ?? "") + "\n" + (res?.stdout ?? ""))}`,
        runner: { ...runner, exitCode: res?.status ?? null, elapsedMs: Date.now() - startedAt },
        rawTail: tailText(outputText),
      };
    }
  } else {
    runner = { kind: "harness", harness: hrn };
    const prompt = buildJudgePrompt({ context, gate, rubric: effectiveRubric });
    res = await (executeHarness ?? defaultExecuteHarnessAsync)({
      harness: hrn,
      prompt,
      cwd,
      timeoutMs: effectiveTimeout,
      env,
    });
    if (res?.error || res?.status !== 0) {
      return {
        ok: false,
        code: res?.error ? "JUDGE_HARNESS_TIMEOUT" : "JUDGE_HARNESS_FAILED",
        message: res?.error
          ? `judge harness failed: ${res.error.message ?? res.error}`
          : `judge harness exited ${res?.status ?? "?"}: ${tailText((res?.stderr ?? "") + "\n" + (res?.stdout ?? ""))}`,
        runner: { ...runner, exitCode: res?.status ?? null, elapsedMs: Date.now() - startedAt },
        rawTail: tailText(res?.stdout),
      };
    }
    const chat = parseChatJsonOutput(res.stdout);
    if (!chat.ok) {
      return {
        ok: false,
        code: "JUDGE_HARNESS_OUTPUT_INVALID",
        message: chat.error,
        runner: { ...runner, exitCode: res?.status ?? null, elapsedMs: Date.now() - startedAt },
        rawTail: tailText(res.stdout),
      };
    }
    outputText = chat.text;
  }

  const parsed = parseJudgeVerdict(outputText);
  const elapsedMs = Date.now() - startedAt;
  if (!parsed.ok) {
    return {
      ok: false,
      code: "JUDGE_VERDICT_INVALID",
      message: parsed.error,
      runner: { ...runner, exitCode: 0, elapsedMs },
      rawTail: parsed.rawTail ?? tailText(outputText),
    };
  }
  return {
    ok: true,
    approved: parsed.verdict.approved,
    verdict: parsed.verdict,
    runner: { ...runner, exitCode: 0, elapsedMs },
  };
}