// ── Task thread AI replier (openspec: facet-task-conversations D4) ─────────
//
// One turn per message that asks for a reply. The turn runs the SAME primitive
// a human uses — `facet chat --json --resume <sid>` — against the worker
// session the task already recorded (task.session event → facetSessionId) in
// the worktree the dispatcher recorded (runCwd). No session / no runCwd is an
// HONEST refusal (`no_worker_session`): guessing a directory would start a
// different conversation, the exact failure tide's resolveAskWork prevents.
//
// The reply is captured from the single JSON line the CLI prints
// ({ok,text,stopReason,harness,model,sessionId,…}) and returned; the ROUTE
// writes it into the thread store — this module never touches the store, so a
// failing turn cannot half-write a message.
//
// Per-task single flight: two concurrent prompts against one ACP session
// corrupt its transcript (the tide-dispatch risk note). The route checks the
// running set and answers 409 turn_in_flight.
//
// Hosted fallback (openspec: task-conversation-surface D1/D2): a worker
// worktree only exists on the machine that dispatched the card, so in the pod
// the recorded runCwd never resolves. When it is recorded but missing here and
// a `runHostedTurn` seam is injected, the turn runs in-process in a NEW
// session whose prompt carries the task context (buildTaskContextPrompt).
// CLI first is deliberate: a resumable worker session has the history; the
// hosted turn starts fresh. Both paths return the same {ok,text,meta} shape.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sessionOfTask } from "./tide-intervention-routes.js";
import { runCwdOf } from "../server/tide-task-card.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Turn timeout — same bound `tide ask` uses (a conversation turn, not a job). */
export const TURN_TIMEOUT_MS = 180_000;
/** The captured stdout is one JSON line; keep the tail bounded for diagnostics. */
const STDERR_TAIL = 500;

export function facetBin({ bin = null, repoRoot = REPO_ROOT, exists = existsSync, env = process.env } = {}) {
  const explicit = String(bin ?? env?.FACET_BIN ?? "").trim();
  if (explicit) return explicit;
  const repoCli = path.join(repoRoot, "facet", "cli", "facet.js");
  return exists(repoCli) ? repoCli : "facet";
}

/**
 * Harness resolution, layered exactly like `tide ask`: explicit → FACET_HARNESS
 * → the configured priority order → doubao. Loss of config must not resurrect
 * an old alias, hence the hard fallback.
 */
export async function resolveHarness({ explicit = null, env = process.env } = {}) {
  if (typeof explicit === "string" && explicit.trim()) return explicit.trim();
  if (typeof env?.FACET_HARNESS === "string" && env.FACET_HARNESS.trim()) return env.FACET_HARNESS.trim();
  try {
    const { loadHarnessConfig, resolvePreferredHarness } = await import("./cli/harness-config.mjs");
    const { availableLocalHarnesses } = await import("../server/acp-local-harnesses.js");
    const cfg = loadHarnessConfig();
    return resolvePreferredHarness({ priority: cfg.priority, available: availableLocalHarnesses() }) || "doubao";
  } catch {
    return "doubao";
  }
}

/** Parse the CLI's single JSON line; tolerate leading noise lines. */
export function parseTurnOutput(stdout) {
  const lines = String(stdout ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].startsWith("{")) continue;
    try {
      const doc = JSON.parse(lines[i]);
      if (doc && typeof doc === "object") return doc;
    } catch {
      /* not this line */
    }
  }
  return null;
}

const PROMPT_EVENT_CHARS = 120;
const SESSION_FAILED_CHARS = 500;

/** One event → "kind · time · summary"; the summary field is a convention, not a schema. */
function summarizeEvent(e) {
  const detail = e?.detail ?? {};
  const summary = String(detail.reason ?? detail.summary ?? detail.code ?? detail.message ?? "").replace(/\s+/g, " ").trim();
  const at = Number(e?.at);
  const when = Number.isFinite(at) ? new Date(at).toISOString() : "-";
  const kind = String(e?.kind ?? "?");
  return summary ? `${kind} · ${when} · ${summary.slice(0, PROMPT_EVENT_CHARS)}` : `${kind} · ${when}`;
}

/**
 * The prompt a hosted turn starts from: a NEW session has none of the worker
 * session's history, so the card context must ride in the prompt (D3).
 * Pure; empty events and no acceptance have fixed outputs.
 */
export function buildTaskContextPrompt({ task = null, events = [], text = "", maxEvents = 10 } = {}) {
  const t = task ?? {};
  const acceptance = (Array.isArray(t.acceptance) ? t.acceptance : Array.isArray(t.card?.acceptance) ? t.card.acceptance : [])
    .map((a) => (typeof a === "string" ? a : a?.id))
    .filter((id) => typeof id === "string" && id.trim());
  const list = Array.isArray(events) ? events.filter(Boolean) : [];
  const recent = list.slice(-Math.max(1, Math.floor(Number(maxEvents) || 10)));
  const lines = [
    "你是任务对话助手。下面是 tide 任务卡的上下文与最近事件。",
    `任务: ${t.taskId ?? "?"}（${t.changeId ?? "?"}，状态 ${t.status ?? "?"}，角色 ${t.kind ?? "?"}）`,
    `验收: ${acceptance.length ? acceptance.join(", ") : "（无）"}`,
    `最近事件:`,
    ...(recent.length ? recent.map((e) => `- ${summarizeEvent(e)}`) : ["- （无）"]),
    `用户消息: ${String(text ?? "")}`,
    "只回答用户的问题；需要改代码时说明建议，不要直接改。",
  ];
  return lines.join("\n");
}

/**
 * Run one reply turn. Pure-ish: every side-effect seam (exec, hosted) is
 * injectable so tests never spawn a real agent.
 */
export async function runThreadTurn({
  task = null,
  events = [],
  text = "",
  harness = null,
  bin = null,
  execFileImpl = execFile,
  timeoutMs = TURN_TIMEOUT_MS,
  env = process.env,
  runHostedTurn = null,
} = {}) {
  const sessionId = sessionOfTask(task, events);
  const work = runCwdOf(task);
  if (!sessionId || !work) {
    return {
      ok: false,
      code: "no_worker_session",
      reason: sessionId ? "任务无 runCwd 记录：不猜目录" : "任务没有记录 sessionId：不能续话",
    };
  }
  if (!existsSync(work)) {
    if (typeof runHostedTurn !== "function") {
      return {
        ok: false,
        code: "work_missing",
        reason: `会话目录不存在：${work}；且无 hosted 回退（未注入 runHostedTurn / 进程无 provider）`,
      };
    }
    return runThreadTurnHosted({ task, events, text, runHostedTurn });
  }
  return runThreadTurnCli({ text, harness, bin, execFileImpl, timeoutMs, env, sessionId, work });
}

/** The original CLI path, unchanged: resume the worker session in its worktree. */
async function runThreadTurnCli({ text, harness, bin, execFileImpl, timeoutMs, env, sessionId, work }) {
  const h = await resolveHarness({ explicit: harness, env });
  const command = facetBin({ bin, env });
  const args = ["chat", "--harness", h, "--json", "--work", String(work), "--resume", String(sessionId), "--prompt", String(text ?? "")];
  const startedAt = Date.now();
  const result = await new Promise((resolve) => {
    try {
      execFileImpl(
        command,
        args,
        { cwd: work, timeout: timeoutMs, env, maxBuffer: 8 * 1024 * 1024 },
        (err, stdout, stderr) => resolve({ err, stdout, stderr }),
      );
    } catch (err) {
      resolve({ err, stdout: "", stderr: "" });
    }
  });
  const durationMs = Date.now() - startedAt;
  const { err, stdout, stderr } = result;
  if (err?.killed || err?.signal === "SIGTERM" || /timed out/i.test(String(err?.message ?? ""))) {
    return { ok: false, code: "turn_timeout", reason: `回合超过 ${Math.round(timeoutMs / 1000)}s 未返回`, durationMs };
  }
  const doc = parseTurnOutput(stdout);
  if (!doc) {
    const tail = String(stderr ?? "").trim().slice(-STDERR_TAIL);
    return { ok: false, code: err ? "turn_failed" : "bad_output", reason: tail || `exit=${err?.code ?? 0}`, durationMs };
  }
  if (doc.ok === false || (err && !doc.text)) {
    return {
      ok: false,
      code: "turn_failed",
      reason: String(doc.error ?? err?.message ?? "回合未产出回复").slice(0, STDERR_TAIL),
      durationMs,
    };
  }
  return {
    ok: true,
    state: "done",
    text: String(doc.text ?? ""),
    meta: {
      harness: doc.harness ?? h,
      sessionId: doc.sessionId ?? sessionId,
      stopReason: doc.stopReason ?? null,
      model: doc.model ?? null,
      durationMs,
    },
  };
}

/**
 * Hosted fallback (D2/D4): no worktree here, so run a NEW in-process session
 * whose prompt carries the task context. `runHostedTurn` is the injected seam
 * ({task,events,text,prompt,timeoutMs} → {ok,text,sessionId,harness} | {ok:false,code,reason}).
 * Its failure codes pass through as `session_failed` unless it names its own
 * (e.g. `no_provider`) — the route records the code on the system row.
 */
async function runThreadTurnHosted({ task, events, text, runHostedTurn }) {
  const startedAt = Date.now();
  const prompt = buildTaskContextPrompt({ task, events, text });
  let r;
  try {
    r = await runHostedTurn({ task, events, text, prompt });
  } catch (err) {
    return { ok: false, code: "session_failed", reason: String(err?.message ?? err).slice(0, SESSION_FAILED_CHARS), durationMs: Date.now() - startedAt };
  }
  const durationMs = Date.now() - startedAt;
  if (!r || r.ok !== true) {
    return {
      ok: false,
      code: r?.code ?? "session_failed",
      reason: String(r?.reason ?? "#").slice(0, SESSION_FAILED_CHARS),
      durationMs,
    };
  }
  return {
    ok: true,
    state: "done",
    text: String(r.text ?? ""),
    meta: { path: "hosted", sessionId: r.sessionId ?? null, harness: r.harness ?? null, durationMs },
  };
}

/** Per-task single flight. */
export function createTurnGate() {
  const running = new Set();
  return {
    tryStart(taskId) {
      const id = String(taskId ?? "").trim();
      if (!id || running.has(id)) return false;
      running.add(id);
      return true;
    },
    finish(taskId) {
      running.delete(String(taskId ?? "").trim());
    },
    isRunning(taskId) {
      return running.has(String(taskId ?? "").trim());
    },
  };
}
