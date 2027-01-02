// ── AcpHarnessAdapter (add-harness-adapter D3/D4) ────────────────────────────
//
// Drives ANY ACP-speaking agent binary (Agent Client Protocol over stdio) as a
// harness: the second implementation of the adapter contract, and the seam
// that makes 万星's serving substrate harness-independent (dsh today,
// claude-code-acp / codex-acp next — both npm-published stdio ACP agents).
//
// The wire is hand-rolled newline-delimited JSON-RPC — the same shape the
// contracts suite's mini client and the fake agent use — deliberately NOT the
// @agentclientprotocol/sdk package: that SDK sits in the dsh tree as a
// transitive dependency, and making it a direct production dependency would
// put a second version-discipline surface into the runner image. Contract ⑰
// pins this mapping against a local fake agent, so drift is caught by the
// suite, not by an outage.
//
// Mapping (design D4):
//   start        → spawn + `initialize` handshake
//   session      → lazy `session/new {cwd (absolute), mcpServers: {}}` per context
//   model        → `session/set_config_option {configId:"model"}`; candidate
//                  values tried in order — JSON [provider,model] tuple (dsh /
//                  claude-code-acp), then the bare model id (qwen accepts only
//                  the latter). The accepted shape is reported on the turn.
//   turn         → `session/prompt` → settle on the response's stopReason
//   onDelta      → `session/update` → agent_message_chunk content deltas
//   usage        → billing tokens: `session/prompt` response `usage` when present,
//                  else the last `agent_message_chunk._meta.usage` carried on
//                  `session/update` (qwen bridge shape). `usage_update` stays a
//                  context-window signal, never billing tokens.
//   cancel       → `session/cancel` notification + the prompt's `cancelled` stopReason
//   stop         → close stdin → SIGTERM → SIGKILL ladder
//   resume       → `session/resume` when the agent advertises loadSession;
//                  otherwise the context starts a fresh session (never mixed)
//
// Error families stay uniform with the dsh path so metering/billing semantics
// are harness-independent: an empty turn settles -32005, a runtime that cannot
// start fails the spawn (-32004 at the manager layer), a cancelled turn
// settles -32001 through the manager's budget path.

import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { isAbsolute, join, dirname } from "node:path";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { unsupportedCapability } from "./adapter.js";
import { normalizePermissionRequest } from "../acp-permission-policy.js";
import { registerChildProcess } from "../../lib/temp-registry.mjs";
import { acquireAcpInitSlot } from "../../lib/acp-init-gate.js";
import { DEFAULT_LIMITS } from "../../packages/facet-kernel/src/session-supervise.js";
import { homedir } from "node:os";
// The flotilla session layer (openspec: flotilla-multi-device-session-layer).
// acp.js stays the legacy lane; when FLOTILLA_ENABLED=1 it becomes the SAME
// wire implementation with a durable, task-addressed session journal behind it,
// so a restarted (or replaced) process can resume the ACP conversation instead
// of losing the in-memory map. Rollback is the env switch, not a code revert.
import {
  SessionResumeRequiredError,
  createSessionJournal,
  flotillaLane,
  openFlotillaStore,
  sessionKey,
} from "../flotilla/index.mjs";

const STOP_GRACE_MS = 3_000;

// The flotilla lane's identity is explicit or absent — never inferred from cwd
// (that inference is exactly what the change removes: a session keyed by the
// working directory follows the machine, not the task).
function flotillaJournalFor(env, spawnSpec, log) {
  if (flotillaLane(env) !== "flotilla") return null;
  const identity = spawnSpec?.flotilla ?? null;
  if (!identity?.taskAddress) {
    throw Object.assign(
      new Error("FLOTILLA_SESSION_IDENTITY_REQUIRED: FLOTILLA_ENABLED=1 needs spawnSpec.flotilla {tenantId, cellId, taskAddress}; the adapter will not key a session on cwd"),
      { code: "FLOTILLA_SESSION_IDENTITY_REQUIRED" },
    );
  }
  try {
    const store = openFlotillaStore({ env });
    if (!store) throw new Error("no flotilla store (FLOTILLA_DB unset)");
    return createSessionJournal({
      store,
      key: sessionKey({ tenantId: identity.tenantId, cellId: identity.cellId, taskAddress: identity.taskAddress }),
      log,
    });
  } catch (e) {
    throw Object.assign(new Error(`FLOTILLA_LANE_UNAVAILABLE: ${e?.message || e}`), { code: "FLOTILLA_LANE_UNAVAILABLE", cause: e });
  }
}

// Configurable startup timeout/failure thresholds (tide-acp-driver-reliability)
// Measured 2026-12-30: a doubao ACP cold start plus first turn takes ~59s on a
// healthy Mac, so the old 30s default failed the initialize handshake on every
// fresh process ("ACP initialize timed out after 30000ms") while succeeding the
// moment the variable was raised. The default must cover the real cold path;
// the env var stays the override for slower hosts.
export const ACP_STARTUP_TIMEOUT_MS_DEFAULT = 120_000;
export const ACP_MAX_STARTUP_FAILURES_DEFAULT = 3;
// Env-tunable at use time (D1: ACP_STARTUP_TIMEOUT_MS / ACP_MAX_STARTUP_FAILURES).
const envInt = (name, fallback) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
export const ACP_STARTUP_TIMEOUT_MS = () => envInt("ACP_STARTUP_TIMEOUT_MS", ACP_STARTUP_TIMEOUT_MS_DEFAULT);
export const ACP_MAX_STARTUP_FAILURES = () => envInt("ACP_MAX_STARTUP_FAILURES", ACP_MAX_STARTUP_FAILURES_DEFAULT);
// session/new 没有协议超时：MCP 起得慢时它就一直挂着不回（CLI 侧 15s 只是
// mcp_start_timeout 那条分支）。而 #ensureSession 此刻正攥着 ACP 闸名额 ——
// 挂死的 session/new 会把同 harness 的其它会话全堵在闸外，所以给它一个上限。
export const ACP_SESSION_NEW_TIMEOUT_MS_DEFAULT = 90_000;
export const ACP_SESSION_NEW_TIMEOUT_MS = () => envInt("ACP_SESSION_NEW_TIMEOUT_MS", ACP_SESSION_NEW_TIMEOUT_MS_DEFAULT);

// ── Turn liveness clocks (add-acp-turn-watchdog 1.1) ─────────────────────────
// A session/prompt has no protocol deadline. These clocks sit in the adapter
// for the UNSUPERVISED lanes (facet chat / default tide runner); the supervised
// lane (AcpTaskRunner) disables them via stallMs/hardCapMs=0 and owns its own
// tiered clocks in session-supervise.
export const ACP_TURN_CLOCK_DEFAULTS = Object.freeze({
  stallMs: DEFAULT_LIMITS.stallMs,
  toolStallMs: DEFAULT_LIMITS.toolStallMs,
  maxMs: DEFAULT_LIMITS.totalBudgetMs,
  cancelGraceMs: DEFAULT_LIMITS.cancelGraceMs,
});

const parseClockEnv = (raw, fallback) => {
  if (raw === undefined || raw === null) return fallback;
  const s = String(raw).trim().toLowerCase();
  if (s === "" || s === "off") return 0; // explicit off
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return n;
};

export function turnClockFromEnv(env = process.env) {
  return {
    stallMs: parseClockEnv(env?.ACP_TURN_STALL_MS, ACP_TURN_CLOCK_DEFAULTS.stallMs),
    toolStallMs: parseClockEnv(env?.ACP_TURN_TOOL_STALL_MS, ACP_TURN_CLOCK_DEFAULTS.toolStallMs),
    maxMs: parseClockEnv(env?.ACP_TURN_MAX_MS, ACP_TURN_CLOCK_DEFAULTS.maxMs),
    cancelGraceMs: parseClockEnv(env?.ACP_TURN_CANCEL_GRACE_MS, ACP_TURN_CLOCK_DEFAULTS.cancelGraceMs),
  };
}

export function resolveTurnClock(opts = {}, env = process.env) {
  const clock = turnClockFromEnv(env);
  const num = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;
  if (num(opts.stallMs)) clock.stallMs = opts.stallMs;
  if (num(opts.toolStallMs)) clock.toolStallMs = opts.toolStallMs;
  const hard = opts.hardCapMs !== undefined ? opts.hardCapMs : opts.maxMs;
  if (num(hard)) clock.maxMs = hard;
  if (num(opts.cancelGraceMs)) clock.cancelGraceMs = opts.cancelGraceMs;
  return clock;
}

export function classifyTurnProgress({ now, startedAt, lastUpdateAt, openTools = 0, clock }) {
  if (clock?.maxMs > 0 && now - startedAt >= clock.maxMs) {
    return { fire: true, reason: "hard-cap", thresholdMs: clock.maxMs };
  }
  const toolWide = openTools > 0 && clock?.toolStallMs > 0;
  const thresholdMs = toolWide ? clock.toolStallMs : clock?.stallMs ?? 0;
  if (thresholdMs > 0 && now - lastUpdateAt >= thresholdMs) {
    return { fire: true, reason: toolWide ? "tool-stall" : "stall", thresholdMs };
  }
  return { fire: false, reason: null, thresholdMs };
}
export const ACP_TRANSCRIPTS_INDEX_PATH = join(homedir(), ".facet", "acp-transcripts.json");

// Text of one ACP tool-call content list, in either shape seen on the wire
// (fix-memory-capture-p0 4.1, verified against the vendored dsh-acp bridge):
// the bridge wraps every block — content: [{type:"content", content:<block>}] —
// while spec-native agents (claude-code-acp) emit the blocks directly.
function acpToolText(content) {
  if (!Array.isArray(content)) return "";
  const out = [];
  for (const b of content) {
    const inner = b?.type === "content" && b?.content && typeof b.content === "object" ? b.content : b;
    if (inner?.type === "text" && typeof inner.text === "string") out.push(inner.text);
  }
  return out.join("");
}

// The session/update kinds this adapter consumes or knowingly ignores (tide-
// turn-convergence 3.1). The wire is additive by design — a newer agent may
// emit a kind nobody here has heard of (thinking_tokens, session_info_update,
// …), and that is not a turn failure, not a log line, and not a reason to
// stall: the update is counted and skipped. The set exists so "unknown" is an
// explicit decision rather than a silent fall-through in the collector.
const KNOWN_SESSION_UPDATES = new Set([
  "user_message_chunk",
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "tool_call_update",
  "plan",
  "available_commands_update",
  "current_mode_update",
  "config_option_update",
  "session_info_update",
  "usage_update",
]);

// agent 进程自身对「未知 stream-json 子类型」的告警一行（claude-code-acp 的
// `unreachable()` 形状，`@zed-industries/claude-code-acp/dist/utils.js:81`）：
//   Unexpected case: {"type":"system","subtype":"thinking_tokens",...}
// `thinking_tokens` 是 SDK 的元数据消息，桥接器记一行后**继续跑**；把它按
// 行转发等于让适配器把别人的缺陷放大成日志洪水。只认 system 消息这一类已知
// 良性噪声，其余 stderr 原样转发——真实错误不静默。返回 { kind } 或 null。
export function acpStderrNoise(line) {
  const text = String(line ?? "");
  const pivot = "Unexpected case: ";
  const at = text.indexOf(pivot);
  if (at < 0) return null;
  const payload = text.slice(at + pivot.length).trim();
  if (!payload.startsWith("{")) return null;
  let msg;
  try {
    msg = JSON.parse(payload);
  } catch {
    return null;
  }
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return null;
  if (msg.type === "system") return { kind: `system.${msg.subtype ?? "unknown"}` };
  return null;
}

// One ACP session/update (tool_call | tool_call_update) → the adapter's
// normalized memory-event shape (fix-memory-capture-p0 D2). Exported so the
// collector tests exercise the exact mapping the turn path uses. `toolNames`
// is the turn-local toolCallId→title map — result updates carry no tool name.
// Returns null for other update kinds. Only terminal results (completed /
// failed) map; "pending"/"in_progress" statuses are not observations.
export function acpToolEvent(update, toolNames) {
  if (update?.sessionUpdate === "tool_call") {
    const callId = update.toolCallId ?? null;
    const name = update.title ?? update.kind ?? null;
    if (callId && name && toolNames) toolNames.set(callId, name);
    return { type: "tool_call", callId, toolName: name, args: update.rawInput ?? null };
  }
  if (update?.sessionUpdate === "tool_call_update" &&
      (update.status === "completed" || update.status === "failed")) {
    let text = acpToolText(update.content);
    if (!text && update.rawOutput != null) {
      text = typeof update.rawOutput === "string" ? update.rawOutput : (() => {
        try { return JSON.stringify(update.rawOutput); } catch { return String(update.rawOutput); }
      })();
    }
    return {
      type: "tool_result",
      callId: update.toolCallId ?? null,
      toolName: (toolNames?.get(update.toolCallId)) ?? null,
      resultText: text,
      isError: update.status === "failed",
    };
  }
  return null;
}

// `session/new` `_meta`: the host-side knobs a claude-backed ACP agent reads.
//   claudeCode.options.model → the BOOT model (without it the SDK boots on its
//     built-in default, which a gateway-backed account cannot resolve — live
//     E2E finding, 2026-10-14).
//   systemPrompt.append → a persona appended NEXT TO the Claude Code preset,
//     never replacing it (claude-code-acp maps a bare string to a full replace).
// Returns null when neither applies, so a plain agent sees the legacy shape.
export function acpCreateMeta(spawnSpec) {
  const meta = {};
  if (spawnSpec?.model) meta.claudeCode = { options: { model: spawnSpec.model } };
  const append = typeof spawnSpec?.acpSystemPrompt === "string" ? spawnSpec.acpSystemPrompt.trim() : "";
  if (append) meta.systemPrompt = { append };
  return Object.keys(meta).length ? meta : null;
}

// Global transcript index helpers (tide-acp-driver-reliability D3)
//
// Resolve the path at CALL time: the index is a single file under the
// operator's home, and tests that want a temp copy must be able to redirect
// it (FACET_ACP_TRANSCRIPTS_INDEX) without touching the real one. A bare
// module-level const made `acp-reliability.test.mjs` delete the operator's
// real index (2027-01-01: its beforeEach rmSync'd the real path because HOME
// was overridden only after the import).
export function acpTranscriptsIndexPath() {
  const override = process.env.FACET_ACP_TRANSCRIPTS_INDEX;
  return typeof override === "string" && override.trim() ? override.trim() : ACP_TRANSCRIPTS_INDEX_PATH;
}

export function readTranscriptIndex() {
  try {
    const file = acpTranscriptsIndexPath();
    if (!existsSync(file)) return {};
    const raw = JSON.parse(readFileSync(file, "utf8"));
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

export function writeTranscriptIndex(index) {
  try {
    const file = acpTranscriptsIndexPath();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(index, null, 2));
  } catch {
    // Non-blocking: index persistence failure must not break the turn
  }
}

export function recordTranscript(sessionId, cwd, jsonlPath) {
  const index = readTranscriptIndex();
  index[sessionId] = { cwd, jsonlPath, at: new Date().toISOString() };
  writeTranscriptIndex(index);
}

export function lookupTranscript(sessionId) {
  const index = readTranscriptIndex();
  return index[sessionId] ?? null;
}

// Drop the global transcript mapping when a context session is explicitly
// released. Without this, releasing a per-task session only clears the
// per-cwd store; the next turn under the same context id hits the stale
// global index and resumes the released agent session instead of starting a
// new one (agent-runner/acp-task-runner.test.js ⑤).
export function forgetTranscript(sessionId) {
  const index = readTranscriptIndex();
  if (index[sessionId] === undefined) return;
  delete index[sessionId];
  writeTranscriptIndex(index);
}

// "250,900" → [250, 900]; empty string → [] (retries disabled). Invalid input
// returns undefined so the constructor keeps its default.
export function parseRetryDelays(raw) {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const values = trimmed.split(",").map((part) => Number(part.trim()));
  if (values.length === 0 || values.some((n) => !Number.isFinite(n) || n < 0)) return undefined;
  return values;
}

export class AcpHarnessAdapter {
  #proc = null;
  #initSlotRelease = null; // ACP init/session 闸名额的释放函数（见 #acquireInitSlot）
  #rl = null;
  #rlErr = null;
  #pending = new Map(); // request id → {resolve, reject}
  #nextId = 1;
  #sessions = new Map(); // our sessionId (context) → { acpSessionId, model }
  #activeTurns = 0;
  #budgetKilled = false;
  #loadSession = true; // whether the agent advertised session/resume support
  #exited = null; // { code, signal } once the process ends
  // Permission policy injected by the manager (acp-permission-policy). When
  // null, the adapter falls back to the legacy global env check.
  #permissionPolicy = null;
  // Policy context for permission decisions (publicFacing, mcpTools, etc.)
  #policyCtx = null;
  // Whether any session/request_permission was received this session
  #permissionRequestSeen = false;
  // Startup failure tracking (tide-acp-driver-reliability D1)
  #startupFailures = 0;
  #startupTimer = null;
  #degraded = false;
  // Durable session journal (flotilla lane only; null on the legacy path).
  #sessionJournal = null;
  // How long to wait between transient `session/new` retries. Doubao 2.41.1
  // intermittently answers session/new with -32603 "invalid argument" (native
  // ShellError from its account dbStorage when several CLI services fight for
  // the file) or "Unable to obtain the device ID: getDeviceInfo did not respond
  // within 2000 ms" when 18 ACP processes boot at once. Both clear on their own.
  #sessionNewRetryDelaysMs = [250, 900];

  constructor({ key, spawnSpec, log = console, onExit = null, permissionPolicy = null, policyContext = null, sessionJournal = null, env = process.env, sessionNewRetryDelaysMs = undefined }) {
    this.name = "acp";
    this.key = key;
    this.spawnSpec = spawnSpec; // { command, args, cwd, env, provider, model, acpMcpServers? }
    this.log = log;
    this.onExit = onExit;
    this.#permissionPolicy = permissionPolicy;
    this.#policyCtx = policyContext;
    this.#sessionJournal = sessionJournal ?? flotillaJournalFor(env, spawnSpec, log);
    const retryOverride = sessionNewRetryDelaysMs ?? parseRetryDelays(env?.FACET_ACP_SESSION_NEW_RETRY_MS);
    if (Array.isArray(retryOverride)) this.#sessionNewRetryDelaysMs = retryOverride;
  }

  /**
   * The session-layer facts a turn record carries (spec: "回合证据含 flotilla
   * session id"). Null on the legacy lane — absence is the honest answer, never
   * a synthesized id.
   */
  flotillaRef() {
    if (!this.#sessionJournal) return null;
    return {
      sessionId: this.#sessionJournal.flotillaSessionId,
      taskAddress: this.#sessionJournal.key.taskAddress,
      tenantId: this.#sessionJournal.key.tenantId,
      cellId: this.#sessionJournal.key.cellId,
    };
  }

  capabilities() {
    // Honest depth: the ACP wire carries model selection, cancellation, and
    // streaming deltas — and none of dsh's platform depth (no persona parking,
    // no co-hosting). Callers degrade open on absence, so `false` here is the
    // explicit "not supported" that structured refusals name.
    // 3.4: `reset` is true because releaseSession exists. `resume` is true
    // because this adapter CAN resume (session/resume|load) — but only when the
    // agent DECLARES it; the runtime degrades to session/new otherwise and
    // reports resumed:"new" honestly (3.3).
    return {
      liveModel: true,
      cancel: true,
      stream: true,
      perSessionPreset: false,
      cohost: false,
      asks: false,
      resume: true,
      reset: true,
      sessionLayer: this.#sessionJournal ? "flotilla" : "legacy",
    };
  }

  get ready() {
    return this.#proc !== null && this.#exited === null;
  }

  get activeTurns() {
    return this.#activeTurns;
  }

  get budgetKilled() {
    return this.#budgetKilled;
  }

  pid() {
    return this.#proc?.pid ?? null;
  }

  // ACP is one-session-per-context: our context id IS the session key. The
  // wire-session namespace is a dsh concern and never appears here (a member
  // key passed by a co-hosting caller is ignored — cohost: false).
  isActive(sessionId) {
    return this.#activeTurns > 0 && this.#sessions.has(sessionId);
  }

  agentActiveTurns() {
    return this.#activeTurns;
  }

  get degraded() {
    return this.#degraded;
  }

  async start() {
    if (this.#proc) return;
    const { command, args = [], cwd, env } = this.spawnSpec;
    if (!command) throw new Error("AcpHarnessAdapter requires spawnSpec.command (the runner's harness-command allowlist resolves it)");
    if (!cwd || !isAbsolute(cwd)) {
      throw new Error(`AcpHarnessAdapter requires an absolute cwd (got ${JSON.stringify(cwd)})`);
    }
    // ACP 闸（lib/acp-init-gate.js）：同一个 harness 同时只放 limit 个
    // 会话去「拉起子进程 + initialize 握手 + 第一次会话建立（session/new|load）」
    // ——doubao CLI 背后是本机共享 js-service（18 路同时 initialize 时
    // `ACP agent exited (code 3)`），而且 session/new 会把 3 个 stdio MCP server
    // （永忆/知库/core mcp）拉起来等它们 READY，CLI 侧 15s 硬上限
    // （native: mcp_start_timeout "MCP servers did not become ready in time."）。
    // 18 路同时建会话 → 大面积 15s 超时 → systemic requeue 死循环。
    // 所以名额从 spawn 前拿，一直留到第一次会话建立完成（#ensureSession 的
    // finally 里放；initialize 成功不再放）；任何失败/子进程先退都立刻放行下一个。
    // 会话起来之后并发不受影响。
    this.#initSlotRelease = await this.#acquireInitSlot();
    // stderr is OURS to own (tide-turn-convergence 3.1). Inheriting it forwards
    // every agent-side log line straight into the runner log; claude-code-acp
    // prints one `Unexpected case: {…"type":"system"…}` per `thinking_tokens` message,
    // so a single turn can flood thousands of identical lines. Piped + filtered
    // keeps real errors visible and counts the known-benign class instead.
    let proc;
    try {
      proc = spawn(command, args, { cwd, env: { ...env }, stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32" });
    } catch (e) {
      this.#releaseInitSlot();
      throw e;
    }
    this.#proc = proc;
    // 注册到进程级清理面：父 facet 被 SIGTERM/异常退出时，temp-registry 的
    // exit/signal 钩子会 kill 整个 ACP 进程组，避免它拉起的 vitest/openclaw-acp
    // 被 launchd 收养成 PPID=1 孤儿（2026-12-22 巡检实测 4+2 个）。正常 exit 会
    // 由 registry 的 once("exit") 自动摘除，不积累旧 pid。
    registerChildProcess(proc, { group: process.platform !== "win32" });
    this.#rl = createInterface({ input: proc.stdout });
    this.#rl.on("line", (line) => this.#onLine(line));
    this.#rlErr = createInterface({ input: proc.stderr });
    this.#rlErr.on("line", (line) => this.#onStderr(line));
    proc.once("exit", (code, signal) => {
      this.#releaseInitSlot(); // 还没握手完就退了（多半就是 initialize 抢不到共享服务）→ 立刻让下一个来
      this.#exited = { code, signal };
      // Fail every parked request: a dead runtime must never hang a turn.
      for (const [, p] of this.#pending) p.reject(new Error(`ACP agent exited (code ${code}, signal ${signal})`));
      this.#pending.clear();
      this.log.warn?.(`[agent-runner:${this.key}] acp agent exited (code ${code}, signal ${signal})`);
      try {
        this.onExit?.();
      } catch { /* a broken hook must never break the pump */ }
    });

    // Startup timeout watchdog (tide-acp-driver-reliability D1)
    this.#startupTimer = setTimeout(() => {
      this.#handleStartupFailure("timeout");
    }, ACP_STARTUP_TIMEOUT_MS());

    try {
      const res = await this.#request("initialize", {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        // doubao's ACP agent refuses initialize without a non-empty clientInfo.name
        // (-32602); spec-native agents ignore it, so this is additive.
        clientInfo: { name: "facet-agent-runner", version: "1.0.0" },
      }, ACP_STARTUP_TIMEOUT_MS());
      // 握手成功不再放行：名额留到 #ensureSession 第一次会话建立完成（session/new|load
      // 会把 MCP scope 拉起来，那才是 doubao 侧最挤的一段）。见 #ensureSession 的 finally。
      clearTimeout(this.#startupTimer);
      this.#startupTimer = null;
      this.#loadSession = res?.agentCapabilities?.loadSession !== false;
      this.#startupFailures = 0; // Reset on success
      this.#degraded = false;
    } catch (e) {
      // A failed handshake must not leave the process behind (the dsh path's
      // orphan rule, same reasoning: an unowned 100MB+ runtime).
      this.#releaseInitSlot(); // 握手失败 → 也要放行下一个（幂等）
      clearTimeout(this.#startupTimer);
      this.#startupTimer = null;
      await this.stop().catch(() => {});
      this.#handleStartupFailure("initialize_failed");
      throw new Error(`ACP initialize failed: ${e?.message || e}`);
    }
  }

  /** 拿 ACP 闸名额（画像 initGate.limit）；没有闸门/闸门故障一律直通。 */
  async #acquireInitSlot() {
    const gate = this.spawnSpec?.acpInitGate;
    const limit = Math.floor(Number(gate?.limit));
    if (!gate || !Number.isFinite(limit) || limit <= 0) return () => {};
    try {
      return await acquireAcpInitSlot({ key: gate.key || this.key, limit });
    } catch {
      return () => {};
    }
  }

  /** 放掉当前持有的 ACP 闸名额（幂等；没拿过就是空操作）。 */
  #releaseInitSlot() {
    const release = this.#initSlotRelease;
    this.#initSlotRelease = null;
    try {
      release?.();
    } catch { /* ignore */ }
  }

  #handleStartupFailure(reason) {
    this.#startupFailures += 1;
    this.log.warn?.(`[agent-runner:${this.key}] acp startup failure ${this.#startupFailures}/${ACP_MAX_STARTUP_FAILURES()}: ${reason}`);
    if (this.#startupFailures >= ACP_MAX_STARTUP_FAILURES()) {
      this.#degraded = true;
      this.log.error?.(`[agent-runner:${this.key}] acp marked DEGRADED after ${this.#startupFailures} failures — retaining tool registrations, will retry`);
    } else {
      // Exponential backoff retry (handled by caller via restart)
      this.log.warn?.(`[agent-runner:${this.key}] acp will retry (attempt ${this.#startupFailures + 1})`);
    }
  }

  #onLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return; // non-JSON noise on stdout is not ours to interpret
    }
    if (msg.id !== undefined && this.#pending.has(msg.id)) {
      const p = this.#pending.get(msg.id);
      this.#pending.delete(msg.id);
      if (msg.error) {
        const reason = msg.error.message || "error";
        p.reject(Object.assign(new Error(`ACP ${p.method || "request"} ${reason}`), {
          code: msg.error.code,
          data: msg.error.data,
          acpMethod: p.method || null,
        }));
      } else {
        p.resolve(msg.result);
      }
      return;
    }
    if (msg.method === "session/update") return this.#onUpdate(msg.params);
    // ── Inbound REQUESTS from the agent (has both `method` and `id`) ─────────
    // Until 2026-11-12 these were silently dropped, which made every ACP tool
    // call hang forever: claude-code-acp runs with permissionMode "default", so
    // its canUseTool() issues `session/request_permission` to the CLIENT and
    // blocks on the verdict. Nobody answered ⇒ no verdict ⇒ the tool never ran
    // (observed: a turn that asks the agent to call request_input returned no
    // response at all for 200+s, with zero rows created on the platform side).
    // Not a card-specific bug: it applies to Bash/Read/Edit and every MCP tool
    // alike, so ACP agents could not use ANY tool.
    if (msg.method !== undefined && msg.id !== undefined) return this.#answerAgentRequest(msg);
  }

  // Answer one inbound agent → client request. Unknown methods get a real
  // JSON-RPC error so the harness degrades instead of waiting out its own
  // timeout.
  #answerAgentRequest(msg) {
    const reply = (result, error) => {
      const body = error
        ? { jsonrpc: "2.0", id: msg.id, error }
        : { jsonrpc: "2.0", id: msg.id, result };
      try {
        this.#proc?.stdin.write(JSON.stringify(body) + "\n");
      } catch { /* child gone — its exit path settles the turn */ }
    };
    if (msg.method === "session/request_permission") {
      const options = Array.isArray(msg.params?.options) ? msg.params.options : [];
      this.#permissionRequestSeen = true;
      const toolCall = msg.params?.toolCall ?? {};
      // claude-code-acp 0.16.2 sends only { toolCallId, rawInput, title } here —
      // no `name`, no `kind` (verified on runner sha-1f90c40: a public-facing
      // `printf hi` arrived as title "`printf hi`" and the policy, which keys on
      // name/kind, answered allow_always). Recover the structured identity from
      // the `session/update` tool_call we already saw for this id, then from the
      // title format. Without this the gate is present but can never fire.
      const remembered = toolCall.toolCallId ? this.#toolMeta.get(toolCall.toolCallId) : null;
      const req = normalizePermissionRequest(
        { name: toolCall.name, kind: toolCall.kind, title: toolCall.title },
        remembered ?? null,
      );
      // Policy-driven decision: agent's own strategy, not a global env switch.
      // When no policy is injected, fall back to the legacy behavior.
      let verdict;
      if (this.#permissionPolicy) {
        verdict = this.#permissionPolicy.decide(req, { publicFacing: this.#policyCtx?.publicFacing, mcpTools: this.#policyCtx?.mcpTools, legacyMode: this.#policyCtx?.legacyMode, deniedTools: this.#policyCtx?.deniedTools });
      } else {
        const allow = String(process.env.AGENT_RUNNER_ACP_PERMISSION ?? "allow").toLowerCase() !== "deny";
        verdict = { allow, reason: allow ? null : "legacy-env:deny" };
      }
      if (verdict.allow) {
        const pick = options.find((o) => String(o?.kind || "").startsWith("allow"));
        if (pick) {
          this.log.log?.(`[agent-runner:${this.key}] ACP permission allow: ${pick.optionId} (${toolCall.title ?? "tool"})`);
          return reply({ outcome: { outcome: "selected", optionId: pick.optionId } });
        }
      }
      this.log.log?.(`[agent-runner:${this.key}] ACP permission deny: ${toolCall.title ?? "tool"} (${verdict.reason ?? "policy"} )`);
      return reply({ outcome: { outcome: "cancelled" } });
    }
    reply(null, { code: -32601, message: `"Method not found": ${msg.method}` });
  }


  // Streaming deltas ride here; the per-turn collector (registered in turn())
  // consumes them. Unknown update kinds are ignored — the wire is additive by
  // design (compaction/plan/mode updates exist and are not this adapter's).
  #onUpdate(params) {
    const sessionId = params?.sessionId;
    const update = params?.update;
    // Remember tool-call identity: the ACP permission request for the same
    // toolCallId often omits name/kind, but the tool_call notification carries
    // them (kind: execute / read / edit / search).
    if (update && (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update")) {
      const id = update.toolCallId;
      if (id) {
        this.#toolMeta.set(id, {
          name: update.name ?? this.#toolMeta.get(id)?.name ?? null,
          kind: update.kind ?? this.#toolMeta.get(id)?.kind ?? null,
          title: update.title ?? this.#toolMeta.get(id)?.title ?? null,
        });
        if (this.#toolMeta.size > 200) {
          const oldest = this.#toolMeta.keys().next().value;
          if (oldest !== undefined) this.#toolMeta.delete(oldest);
        }
      }
    }
    // Unknown kinds are a no-op (see KNOWN_SESSION_UPDATES), never an error.
    if (update?.sessionUpdate !== undefined && !KNOWN_SESSION_UPDATES.has(update.sessionUpdate)) {
      const kind = String(update.sessionUpdate);
      this.#ignoredUpdates.set(kind, (this.#ignoredUpdates.get(kind) ?? 0) + 1);
      return;
    }
    const collector = sessionId ? this.#turnCollectors?.get(sessionId) : null;
    collector?.(update);
  }

  // One stderr line from the agent. Known-benign unknown-subtype noise is
  // counted per kind and announced at most once; everything else is forwarded.
  #onStderr(line) {
    const noise = acpStderrNoise(line);
    if (noise) {
      const n = (this.#agentNoise.get(noise.kind) ?? 0) + 1;
      this.#agentNoise.set(noise.kind, n);
      if (n === 1) {
        this.log.warn?.(
          `[agent-runner:${this.key}] agent skipped unsupported stream-json ${noise.kind}; repeats are counted, not printed`,
        );
      }
      return;
    }
    this.log.warn?.(`[agent-runner:${this.key}] ${line}`);
  }

  /** Test/observability: unknown session/update kinds seen, with counts. */
  ignoredUpdateKinds() {
    return Object.fromEntries(this.#ignoredUpdates);
  }

  /** Test/observability: agent-side unknown-subtype noise, with counts. */
  agentNoiseCounts() {
    return Object.fromEntries(this.#agentNoise);
  }

  #toolMeta = new Map(); // toolCallId → { name, kind, title }

  #ignoredUpdates = new Map(); // unknown sessionUpdate kind → count (3.1)

  #agentNoise = new Map(); // system.<subtype> → count (3.1)

  #turnCollectors = new Map(); // acp session id → update collector

  #request(method, params, timeoutMs = 0) {
    if (this.#exited) return Promise.reject(new Error("ACP agent is not running"));
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      let timer = null;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          this.#pending.delete(id);
          reject(new Error(`ACP ${method} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }
      this.#pending.set(id, {
        method,
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      try {
        this.#proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      } catch (e) {
        this.#pending.delete(id);
        clearTimeout(timer);
        reject(e);
      }
    });
  }

  // session/new is the one handshake with a known flaky native underlay on
  // doubao 2.41.1: under concurrent CLI-service startup its ShellError comes
  // back as -32603 "invalid argument" (account storage contention) or
  // "Unable to obtain the device ID: getDeviceInfo did not respond within
  // 2000 ms" (burst of 18 fresh ACP processes). Both are transient; a short
  // backoff on the SAME adapter lets the turn proceed instead of failing the
  // whole Tide slot. -32602 / schema errors are never retried.
  #isTransientSessionNewError(err) {
    if (!err || err.acpMethod !== "session/new") return false;
    if (err.code === -32602) return false;
    const msg = String(err.message || "");
    if (/invalid argument|getDeviceInfo|Unable to obtain the device ID/i.test(msg)) return true;
    return err.code === -32603 && /internal error/i.test(msg);
  }

  async #requestSessionNew(params) {
    const delays = this.#sessionNewRetryDelaysMs;
    let attempt = 0;
    for (;;) {
      try {
        return await this.#request("session/new", params, ACP_SESSION_NEW_TIMEOUT_MS());
      } catch (err) {
        if (!this.#isTransientSessionNewError(err) || attempt >= delays.length) throw err;
        const wait = delays[attempt++];
        this.log.warn?.(`[agent-runner:${this.key}] ACP session/new transient failure (${err.message}); retry ${attempt}/${delays.length} in ${wait}ms`);
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }
  }

  #notify(method, params) {
    try {
      this.#proc?.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
    } catch { /* a dead pipe surfaces on the next request */ }
  }

  // Platform-owned manifest mapping our context id → the session UUID the
  // agent issued on `session/new`. Disk-persisted so a post-restart adapter
  // generation can resume the same agent-side session (claude-code-acp stores
  // `<uuid>.jsonl` under `~/.claude/projects/<encoded-cwd>/`; only that UUID
  // resolves). Read/write failures are non-blocking: a missing or unreadable
  // store just means we start a fresh session, never a failed turn.
  #sessionStorePath() {
    if (!this.spawnSpec.cwd) return null;
    return join(this.spawnSpec.cwd, ".facet-acp-sessions.json");
  }

  #readSessionStore() {
    const p = this.#sessionStorePath();
    if (!p) return {};
    try {
      if (!existsSync(p)) return {};
      const raw = JSON.parse(readFileSync(p, "utf8"));
      return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    } catch {
      return {};
    }
  }

  #persistSession(sessionId, acpSessionId) {
    const p = this.#sessionStorePath();
    if (!p) return;
    try {
      const store = this.#readSessionStore();
      store[sessionId] = acpSessionId;
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, JSON.stringify(store));
    } catch (err) {
      this.log.warn?.(`[acp] persist session id failed (non-blocking): ${err?.message || err}`);
    }
  }

  // Ensure (create or resume) the ACP session for one context id. `cwd` lets
  // one task pin its own worktree without spawning another agent process
  // (tide-v2 ACPTaskRunner): a session created under another cwd is never
  // silently reused (SESSION_CWD_MISMATCH), and resume is only attempted for
  // the spawn cwd whose session store we own.
  async #ensureSession(sessionId, cwdOverride = null) {
    const existing = this.#sessions.get(sessionId);
    if (existing) {
      if (cwdOverride && existing.cwd !== cwdOverride) {
        throw new Error(`SESSION_CWD_MISMATCH: ${sessionId} is ${existing.cwd}, asked ${cwdOverride}`);
      }
      return existing;
    }
    // 会话建立（session/load|resume 或 session/new）会把 MCP scope 拉起来并等它们
    // READY —— doubao CLI 侧 15s 硬上限（mcp_start_timeout "MCP servers did not
    // become ready in time."），18 路同时建会话就大面积超时。所以这一步和
    // initialize 一样要过 ACP 闸：start() 拿的名额一直留到这里，建立完成
    // （成功或失败）才在 finally 里放行。名额已被放掉时（上一轮建立失败后的
    // 重试、或没走 start 的路径）这里补拿一个再建，避免并发重建。
    if (!this.#initSlotRelease) this.#initSlotRelease = await this.#acquireInitSlot();
    try {
      return await this.#establishSession(sessionId, cwdOverride);
    } finally {
      this.#releaseInitSlot();
    }
  }

  async #establishSession(sessionId, cwdOverride) {
    const cwd = cwdOverride ?? this.spawnSpec.cwd;
    const ownedCwd = cwd === this.spawnSpec.cwd;
    const mcpServers = Array.isArray(this.spawnSpec.acpMcpServers) ? this.spawnSpec.acpMcpServers : [];
    // Resume only with a UUID the agent actually issued and we persisted.
    // Synthesizing a `ctx-<context>` id matches no agent-side session file and
    // the real agent rejects it; without a persisted id we go straight to new
    // rather than fire a doomed resume round-trip.
    // First check local per-cwd store, then global transcript index (tide-acp-driver-reliability D3)
    let persistedId = null;
    // Flotilla lane: the journal is TASK-addressed, so it answers for any cwd
    // (a round's worktree included). It is read first because it is the copy
    // that survives this host.
    if (this.#sessionJournal) {
      try {
        const rec = await this.#sessionJournal.read(sessionId);
        persistedId = rec?.acpSessionId ?? null;
      } catch (e) {
        this.log.warn?.(`[acp] flotilla journal read failed (falling back to the local store): ${e?.message || e}`);
      }
    }
    if (!persistedId && ownedCwd) {
      persistedId = this.#readSessionStore()[sessionId] ?? null;
    }
    if (!persistedId && !this.#sessionJournal && this.#loadSession) {
      // Check global transcript index for cross-cwd resume. Skipped on the
      // flotilla lane: that index is keyed by the CONTEXT id (a heuristic),
      // while the journal holds the agent-issued uuid. Mixing the two is how a
      // resume token ends up naming no session at all.
      // The index value (`jsonlPath`) is the AGENT-ISSUED session id that
      // recordTranscript() stored — `res.sessionId` from session/new (or the
      // persisted id after a load). Feeding the context id (`facet-acp-…`)
      // back to session/load names no agent-side session at all: the load
      // fails and the adapter falls through to session/new — a brand-new ACP
      // session that silently drops the conversation. Measured 2026-12-31 on
      // bl-mobile-control-plane-tier2: per-cwd store had lost the mapping, the
      // quota continue resumed `facet-acp-myblobdj-kop9vb` through this branch
      // → session/load of the context id failed → session/new → "ACP
      // session/new The requested …" → the card could not continue at all.
      const globalRec = lookupTranscript(sessionId);
      if (globalRec) {
        const agentSessionId = typeof globalRec.jsonlPath === "string" ? globalRec.jsonlPath.trim() : "";
        // Legacy index rows carried a transcript FILE PATH; only an id-shaped
        // value that differs from our own context id may go to session/load.
        const usable = Boolean(agentSessionId)
          && agentSessionId !== sessionId
          && !agentSessionId.includes("/")
          && !agentSessionId.includes("\\");
        persistedId = usable ? agentSessionId : null;
        if (persistedId) {
          this.log.log?.(`[acp] global transcript index hit for ${sessionId} at ${globalRec.cwd} → resume ${persistedId}`);
        }
      }
    }
    let resumeDegraded = false;
    let resumeError = null;
    if (this.#sessionJournal && persistedId && !this.#loadSession) {
      // The agent did not advertise resume but we hold a conversation for this
      // task: starting a fresh session would silently replace the transcript.
      throw new SessionResumeRequiredError(
        `agent does not advertise session/resume; session ${sessionId} (ACP ${persistedId}) cannot be continued on this host`,
        { sessionId, reason: "agent_does_not_support_resume", detail: { acpSessionId: persistedId } },
      );
    }
    if (!this.#sessionJournal && persistedId && !this.#loadSession) {
      // Native reattach is unavailable; the host explicitly marks the fallback
      // as degraded so a persisted checkpoint can carry the context instead of
      // silently pretending this were a fresh task.
      resumeDegraded = true;
      resumeError = "agent_does_not_advertise_load_session";
    }
    if (this.#loadSession && persistedId) {
      // Standard ACP names the reattach method `session/load`; older bridges
      // (claude-code-acp) expose `session/resume`. Try the standard method
      // first and fall back to the legacy one so a real agent that advertises
      // loadSession (doubao 2.41.1 verified) actually resumes its transcript
      // instead of failing with -32601 and silently starting a new session.
      // mcpServers is resent either way so the resumed session gets the
      // CURRENT generation's MCP rows, not the stale ones from the old process.
      let resumeError = null;
      let resumeMethod = null;
      for (const method of ["session/load", "session/resume"]) {
        try {
          await this.#request(method, { sessionId: persistedId, cwd, mcpServers });
          resumeMethod = method;
          break;
        } catch (err) {
          resumeError = err;
        }
      }
      if (resumeMethod) {
        const rec = { acpSessionId: persistedId, model: null, mcpServersSnapshot: mcpServers, cwd, resumed: "resume" };
        this.#sessions.set(sessionId, rec);
        // Record in global transcript index
        recordTranscript(sessionId, cwd, persistedId);
        // Re-warm the per-cwd store after a cross-cwd resume: the in-worktree
        // file is rewritten by git (reset/merge/stash) and the next resume
        // should not depend on the global index being reachable again.
        if (ownedCwd) this.#persistSession(sessionId, persistedId);
        return rec;
      }
      const err = resumeError;
      if (this.#sessionJournal) {
        // Flotilla lane: a resume failure is FINAL. Falling through to
        // session/new would hand back a different conversation under the same
        // task address — the one outcome the spec forbids.
        throw new SessionResumeRequiredError(
          `resume of ACP session ${persistedId} failed on the flotilla lane: ${err?.message || err}`,
          { sessionId, reason: "resume_rejected", cause: err, detail: { acpSessionId: persistedId } },
        );
      }
      resumeDegraded = true;
      resumeError = err?.message || String(err);
      this.log.warn?.(`[acp] resume ${persistedId} failed, falling back to new: ${resumeError}`);
    }
    // mcpServers is an ARRAY on the ACP wire (schema.json: items → McpServer;
    // SDK 0.14+). The dsh-era object-map shape came from contract ⑬'s dsh ACP
    // profile, whose value form is its own — the fake agent tolerated both,
    // the real claude-code-acp zod schema rejected the map. The items are the
    // http branch (type:"http", name, url, headers-as-entry-array) built by
    // compose-acp.js's acpMcpServers from the deployment's registry MCP
    // references; the spawn spec carries them so every session created for
    // this agent mounts the same servers.
    // The model rides _meta.claudeCode.options.model — claude-code-acp spreads
    // that into its Claude Agent SDK options, and WITHOUT it the SDK boots on
    // its built-in default (claude-sonnet-4-5), which a gateway-backed account
    // cannot resolve (live E2E finding, 2026-10-14). set_config_option stays
    // for agents that support live model config, but the boot model must be
    // right for the ones that do not.
    const createMeta = acpCreateMeta(this.spawnSpec);
    const createParams = {
      cwd,
      mcpServers: Array.isArray(this.spawnSpec.acpMcpServers) ? this.spawnSpec.acpMcpServers : [],
      ...(createMeta ? { _meta: createMeta } : {}),
    };
    const res = await this.#requestSessionNew(createParams);
    const syntheticFallback = `ctx-${String(sessionId).replace(/[^A-Za-z0-9._-]+/g, "-")}`;
    const acpSessionId = res?.sessionId ?? syntheticFallback;
    // Persist only the agent-issued UUID; never round-trip a synthetic id back
    // through resume. Foreign-cwd sessions are per-task and not persisted.
    if (res?.sessionId && ownedCwd) this.#persistSession(sessionId, res.sessionId);
    if (res?.sessionId && this.#sessionJournal) {
      try {
        await this.#sessionJournal.write(sessionId, { acpSessionId: res.sessionId, cwd, model: this.spawnSpec.model ?? null });
      } catch (e) {
        // Non-blocking by design: a journal write failure must not fail the
        // turn. The consequence (no cross-host resume) is named in the log.
        this.log.warn?.(`[acp] flotilla journal write failed (resume will not cross hosts): ${e?.message || e}`);
      }
    }
    // Record in global transcript index (tide-acp-driver-reliability D3)
    if (res?.sessionId) {
      recordTranscript(sessionId, cwd, res.sessionId);
    }
    const rec = {
      acpSessionId,
      model: null,
      mcpServersSnapshot: mcpServers,
      cwd,
      resumed: "new",
      ...(resumeDegraded ? { resumeDegraded: true, resumeError: resumeError ?? "resume_failed" } : {}),
    };
    this.#sessions.set(sessionId, rec);
    return rec;
  }

  // Model selection maps to the ACP config option. Bridges differ on the value
  // shape: the dsh/acp-claude-code profile takes a JSON [provider, model] tuple
  // (contract ⑬'s empirically-pinned shape; the fake agent asserts the same
  // parse), while some bridges (qwen 0.28.7, measured 2026-12-08) reject that
  // tuple with -32602 and accept the bare model id. setModel tries the known
  // shapes in order; the first the agent accepts wins, and the accepted shape
  // is recorded on the session so the turn reports the model that actually
  // took. Any non-shape error (transport / unknown method) stops the fallback
  // rather than masking it.
  static #MODEL_VALUE_CANDIDATES = [
    (provider, model) => ({ shape: "tuple", value: JSON.stringify([provider, model]) }),
    (_provider, model) => ({ shape: "model", value: JSON.stringify(model) }),
  ];

  async setModel(sessionId, provider, model) {
    const rec = await this.#ensureSession(sessionId);
    let lastErr = null;
    for (const candidate of AcpHarnessAdapter.#MODEL_VALUE_CANDIDATES) {
      const { shape, value } = candidate(provider, model);
      try {
        await this.#request("session/set_config_option", {
          sessionId: rec.acpSessionId,
          configId: "model",
          value,
        });
        rec.model = { provider, model, shape, value };
        return rec;
      } catch (e) {
        lastErr = e;
        // Only the invalid-params family means "this shape was rejected";
        // transport/method errors are not a shape problem.
        if (e?.code !== -32602) throw e;
      }
    }
    throw lastErr;
  }

  async turn(sessionId, text, { onDelta, onEvent, onPulse, cwd = null, stallMs, toolStallMs, hardCapMs, maxMs, cancelGraceMs } = {}) {
    if (!this.ready) throw new Error("ACP agent is not running");
    // Counted from the top: the contract says an in-flight turn (session
    // setup included) is visible on activeTurns the moment turn() is called —
    // the manager's in-flight lane discipline reads it synchronously.
    this.#activeTurns += 1;
    try {
      // 会话级能力挂载（execution-plane-decoupling P1 / C1）：调用方没显式给 cwd 时，
      // 由 spawn 时注入的 provider 按 sessionId 解析该会话自己的 workspace。一个常驻
      // 进程因此可以同时承载挂不同能力 digest 的多个会话——能力跟着会话走，不跟着进程走。
      // provider 缺省 = 老行为（spawn cwd），一个字符都不变。
      const resolvedCwd = cwd
        ?? (typeof this.spawnSpec?.sessionCwdProvider === "function"
          ? await this.spawnSpec.sessionCwdProvider(sessionId)
          : null);
      const rec = await this.#ensureSession(sessionId, resolvedCwd);
      // Apply the spawn-time model once per session (the descriptor's effective
      // model; a live switch goes through request("session/set_config_option")).
      // codex-acp already received `-c model="..."` at spawn; sending the tuple
      // config option makes it use the JSON array text as the literal model id.
      let modelFromDeclaration = null;
      const bootModelApplied = this.spawnSpec?.acpModelAtBoot === true
        || (/codex-acp/i.test(String(this.spawnSpec?.command ?? ""))
          && Array.isArray(this.spawnSpec?.args)
          && this.spawnSpec.args.some((a) => typeof a === "string" && a.startsWith("model=")));
      if (!rec.model && this.spawnSpec.provider && this.spawnSpec.model && !bootModelApplied) {
        try {
          await this.setModel(sessionId, this.spawnSpec.provider, this.spawnSpec.model);
          modelFromDeclaration = {
            model: this.spawnSpec.model,
            fromDeclaration: true,
            shape: rec.model?.shape ?? "tuple",
          };
        } catch (e) {
          this.log.warn?.(`[agent-runner:${this.key}] ACP model selection unavailable (${e?.message || e}); running on the agent default`);
          modelFromDeclaration = { model: null, fromDeclaration: false, reason: e?.message || String(e) };
        }
      }
      let text_acc = "";
      let pulseCount = 0; // progress evidence (thought/tool/plan/usage) seen this turn
      // close-acp-memory-loop D3: recall has to be IN the first turn, not a
      // promise. ACP has no session-start hook and the MCP `initialize` result
      // carries no instructions, so the runner prepends the digest once, here.
      // The prefix is per SESSION (rec), so a resumed session does not repeat it
      // and a fresh one always gets it.
      let promptText = text;
      const preface = this.spawnSpec?.memoryPrefacePrefix;
      if (typeof preface === "string" && preface && !rec.memoryPrefaceSent) {
        promptText = `${preface}\n\n---\n\n${text}`;
        rec.memoryPrefaceSent = true;
        this.log.log?.(`[agent-runner:${this.key}] memory preface delivered on first turn (${preface.length} chars)`);
      }
      // Turn liveness clocks (add-acp-turn-watchdog): pulse clock resets on every
      // session/update; an open tool_call switches to the wider tool clock; hard
      // cap cancels regardless of progress. Explicit 0 (supervised lane) disables.
      const clock = resolveTurnClock({ stallMs, toolStallMs, hardCapMs, maxMs, cancelGraceMs });
      let startedAt = Date.now();
      let lastUpdateAt = startedAt;
      let lastUpdate = null;
      const openToolIds = new Set();
      let watchdogTimer = null;
      let stallInfo = null;
      let signalStall = null;
      const stallPromise = new Promise((resolve) => { signalStall = resolve; });
      const stopWatchdog = () => {
        if (watchdogTimer) { clearTimeout(watchdogTimer); watchdogTimer = null; }
      };
      const fireStall = (verdict) => {
        stopWatchdog();
        if (stallInfo) return;
        const firedAt = Date.now();
        stallInfo = {
          reason: verdict.reason,
          lastUpdate,
          silentMs: firedAt - lastUpdateAt,
          thresholdMs: verdict.thresholdMs,
          pulses: pulseCount,
          cancelled: false,
        };
        // Send the real cancel first; the agent gets cancelGraceMs to answer
        // the outstanding prompt, then the turn settles TURN_STALLED no matter
        // what (never an unbounded wait).
        this.#notify("session/cancel", { sessionId: rec.acpSessionId });
        const graceMs = Math.max(0, Number(clock.cancelGraceMs) || 0);
        let graceTimer = null;
        const grace = new Promise((resolve) => {
          if (graceMs === 0) { resolve({ kind: "grace" }); return; }
          graceTimer = setTimeout(() => resolve({ kind: "grace" }), graceMs);
        });
        const promptDone = promptPromise.then(
          (value) => ({ kind: "prompt", value }),
          (error) => ({ kind: "prompt-error", error }),
        );
        Promise.race([promptDone, grace]).then((outcome) => {
          if (graceTimer) clearTimeout(graceTimer);
          if (outcome.kind === "prompt") stallInfo.cancelled = true;
          signalStall({ stalled: true, info: stallInfo });
        });
      };
      const scheduleWatchdog = () => {
        stopWatchdog();
        if (stallInfo) return;
        const due = [];
        if (clock.maxMs > 0) due.push(startedAt + clock.maxMs);
        const pulseThreshold = openToolIds.size > 0 && clock.toolStallMs > 0 ? clock.toolStallMs : clock.stallMs;
        if (pulseThreshold > 0) due.push(lastUpdateAt + pulseThreshold);
        if (!due.length) return;
        const now = Date.now();
        const verdict = classifyTurnProgress({ now, startedAt, lastUpdateAt, openTools: openToolIds.size, clock });
        if (verdict.fire) { fireStall(verdict); return; }
        const delay = Math.max(5, Math.min(...due) - now);
        watchdogTimer = setTimeout(scheduleWatchdog, delay);
        watchdogTimer.unref?.();
      };
      const touchProgress = (update) => {
        lastUpdateAt = Date.now();
        lastUpdate = update?.sessionUpdate ?? null;
        if (update?.sessionUpdate === "tool_call") {
          openToolIds.add(String(update.toolCallId ?? update.id ?? `t${openToolIds.size}`));
        } else if (update?.sessionUpdate === "tool_call_update") {
          const st = String(update?.status ?? "").toLowerCase();
          if (st === "completed" || st === "failed") openToolIds.delete(String(update.toolCallId ?? update.id ?? ""));
        }
        scheduleWatchdog();
      };
      let contextWindow = null;
      let cost = null;
      // Billing usage harvested from the update stream (F4): some ACP bridges
      // omit `usage` from the `session/prompt` response and instead carry it on
      // each message chunk's `_meta.usage`. Last non-null wins; res.usage, when
      // present, still takes precedence after the turn settles.
      let streamUsage = null;
      // Turn-local toolCallId→tool-name map for the memory onEvent lane
      // (P0 D2): result updates carry no tool name, so it is recalled from
      // the matching tool_call update.
      const toolNames = new Map();
      this.#turnCollectors.set(rec.acpSessionId, (update) => {
        // Liveness clocks: any session/update is progress evidence.
        if (update?.sessionUpdate !== undefined) touchProgress(update);
        // Pulse channel (agent-session-supervisor 3.1): thought / tool / plan /
        // usage updates are PROGRESS EVIDENCE for the supervisor's stall clock.
        // Thought text must NOT enter text_acc — it is not the answer.
        if (update?.sessionUpdate === "agent_thought_chunk" || update?.sessionUpdate === "tool_call"
          || update?.sessionUpdate === "tool_call_update" || update?.sessionUpdate === "plan"
          || update?.sessionUpdate === "usage_update") {
          pulseCount += 1;
          try { onPulse?.(update.sessionUpdate === "agent_thought_chunk" ? "thought" : update.sessionUpdate === "plan" ? "plan" : update.sessionUpdate === "usage_update" ? "usage" : "tool"); } catch { /* observation never load-bearing */ }
        }
        if (update?.sessionUpdate === "agent_message_chunk") {
          const piece = typeof update?.content?.text === "string" ? update.content.text : "";
          if (piece) {
            text_acc += piece;
            onDelta?.(piece);
          }
          const chunkUsage = update?._meta?.usage ?? update?.usage;
          if (chunkUsage && typeof chunkUsage === "object") streamUsage = chunkUsage;
        } else if (update?.sessionUpdate === "usage_update") {
          // usage_update is a CONTEXT WINDOW, not billing tokens. Keep them
          // separate (meter-acp-turns-truthfully 1.1): collect {used,size,cost?}
          // separately, never overwrite_usage.
          if (update.used != null || update.size != null) {
            contextWindow = { used: update.used ?? null, size: update.size ?? null };
          }
          if (update.cost != null) {
            cost = update.cost;
          }
        } else {
          // Memory onEvent lane: tool lifecycle updates ride the same
          // collector as the text lane; observation never becomes a turn
          // failure, so the callback is guarded end to end.
          const toolEv = acpToolEvent(update, toolNames);
          if (toolEv) {
            try { onEvent?.(toolEv); } catch { /* observation never load-bearing */ }
          }
        }
      });
      let stopReason = null;
      let resUsage = null;
      let promptOutcome = null;
      const promptPromise = this.#request("session/prompt", {
        sessionId: rec.acpSessionId,
        prompt: [{ type: "text", text: promptText }],
      });
      // Start the pulse clock only once the prompt is on the wire (session
      // setup time is not turn silence).
      startedAt = lastUpdateAt = Date.now();
      lastUpdateAt = startedAt;
      scheduleWatchdog();
      try {
        promptOutcome = await Promise.race([
          promptPromise.then((res) => ({ stalled: false, res }), (error) => ({ stalled: false, error })),
          stallPromise,
        ]);
        // Once the watchdog fires, this turn is TURN_STALLED even if the
        // cancelled prompt answers inside the grace window: that answer is the
        // cancel being honoured (cancelled=true), not a delivered turn.
        if (stallInfo && !promptOutcome?.stalled) promptOutcome = await stallPromise;
      } finally {
        stopWatchdog();
        this.#turnCollectors.delete(rec.acpSessionId);
      }
      if (promptOutcome?.stalled) {
        const info = promptOutcome.info;
        throw Object.assign(
          new Error(`ACP turn stalled (${info.reason}; silent ${info.silentMs}ms, last update ${info.lastUpdate ?? "none"})`),
          { code: "TURN_STALLED", stalled: info },
        );
      }
      if (promptOutcome?.error) throw promptOutcome.error;
      const res = promptOutcome?.res;
      stopReason = res?.stopReason ?? null;
      // Billing tokens (meter-acp-turns-truthfully 1.2 / F4): prefer the
      // session/prompt response `usage` (totalTokens/inputTokens/outputTokens);
      // fall back to the last chunk `_meta.usage` harvested from the update
      // stream. usage_update (context window) is never used here.
      resUsage = res?.usage ?? streamUsage ?? null;
      // Attach billing usage (res.usage) and context window (usage_update)
      // as separate fields — never conflate them.
      const billingUsage = resUsage ?? null;
      // Cancellation maps to the dsh budget family: the manager's budget path
      // settles the structured error; the adapter only reports what happened.
      const resumeFacts = rec.resumeDegraded ? { resumeDegraded: true, resumeError: rec.resumeError ?? "resume_failed" } : {};
      if (stopReason === "cancelled") {
        return { text: text_acc, stopReason, usage: billingUsage, contextWindow, cost, model: modelFromDeclaration, cancelled: true, resumed: rec.resumed ?? "new", ...resumeFacts };
      }
      // Empty-turn recognition (same discipline as the dsh path): a turn that
      // produced no assistant text is the silent shape of failure — settle with
      // the -32005 family so metering/billing waive it identically.
      // A thought-only turn (pulses seen, no answer text) is the model THINKING,
      // not a silent failure — the supervisor's pulse clock reads it as progress
      // (design D1 "思考 90s 后开始吐字"). Only a turn with NO text AND NO pulse
      // is the -32005 silent-failure shape.
      if (!text_acc.trim() && pulseCount === 0) {
        throw Object.assign(
          new Error("turn ended without any assistant output (model unavailable or refused)"),
          { code: -32005 },
        );
      }
      // Observability: if no permission request was received and a policy is
      // installed, flag "toolPolicy not enforced" so the reader knows the
      // policy didn't fire (the agent binary never asked).
      // stopReason is the turn's own account of how it ended (`end_turn` is
      // NOT a claim that work was delivered — see tide-turn-convergence 1.1):
      // the convergence check needs it verbatim, so it rides the result.
      const result = { text: text_acc, stopReason, usage: billingUsage, contextWindow, cost, model: modelFromDeclaration, resumed: rec.resumed ?? "new", ...resumeFacts };
      if (this.#permissionPolicy && !this.#permissionRequestSeen) {
        result.toolPolicy = { enforced: false, reason: "no permission request received from agent" };
      } else if (this.#permissionPolicy) {
        result.toolPolicy = { enforced: true };
      }
      // Mark healthy after successful turn if was degraded
      if (this.#degraded) {
        this.#degraded = false;
        this.log.log?.(`[agent-runner:${this.key}] acp recovered → HEALTHY`);
      }
      return result;
    } finally {
      this.#activeTurns -= 1;
    }
  }

  // Per-task teardown (tide-v2 ACPTaskRunner): close the agent-side session
  // best-effort, drop the in-memory record and the persisted context id. The
  // caller must drain its own op queue first; this method only owns adapter
  // state, never ordering.
  async releaseSession(sessionId) {
    const rec = this.#sessions.get(sessionId);
    if (!rec) return { ok: false, reason: "session_not_found", sessionId };
    this.#notify("session/cancel", { sessionId: rec.acpSessionId });
    this.#sessions.delete(sessionId);
    this.#turnCollectors.delete(rec.acpSessionId);
    this.#forgetSession(sessionId);
    return { ok: true, sessionId, acpSessionId: rec.acpSessionId };
  }

  #forgetSession(sessionId) {
    forgetTranscript(sessionId);
    const p = this.#sessionStorePath();
    if (!p) return;
    try {
      if (!existsSync(p)) return;
      const store = this.#readSessionStore();
      if (store[sessionId] === undefined) return;
      delete store[sessionId];
      writeFileSync(p, JSON.stringify(store));
    } catch (err) {
      this.log.warn?.(`[acp] forget session id failed (non-blocking): ${err?.message || err}`);
    }
  }

  /** Test/observability: context ids currently held by this adapter. */
  listSessions() {
    return [...this.#sessions.keys()];
  }

  // The deep-control lane: the ACP wire's own control surface, addressed by
  // the platform bridge's method names where they map (model/set,
  // session/cancel). Anything else is explicitly unsupported — never a
  // silent no-op (the contract suite asserts this).
  /**
   * 3.2: cancel the in-flight turn on a context. Sends the `session/cancel`
   * NOTIFICATION (per the ACP prompt-turn contract the agent then settles the
   * original prompt as `cancelled`); an unknown session is a named refusal,
   * never a silent success.
   */
  async cancelTurn(sessionId) {
    const rec = sessionId ? this.#sessions.get(sessionId) : null;
    if (!rec) return { ok: false, reason: "session_not_found", sessionId };
    this.#notify("session/cancel", { sessionId: rec.acpSessionId });
    return { ok: true, sent: "session/cancel", sessionId };
  }

  async request(method, params) {
    if (method === "model/set") {
      const sessionId = params?.sessionId;
      if (!sessionId || !params?.provider || !params?.model) throw new Error("model/set requires sessionId, provider and model");
      await this.setModel(sessionId, params.provider, params.model);
      return { ok: true, applied: true };
    }
    if (method === "session/cancel") {
      const sessionId = params?.sessionId;
      const rec = sessionId ? this.#sessions.get(sessionId) : null;
      if (rec) this.#notify("session/cancel", { sessionId: rec.acpSessionId });
      return { ok: true };
    }
    throw unsupportedCapability(this.name, method);
  }

  async stop() {
    this.#releaseInitSlot(); // 还没走到会话建立就被停：别把名额攥着
    if (this.#startupTimer) {
      clearTimeout(this.#startupTimer);
      this.#startupTimer = null;
    }
    const proc = this.#proc;
    this.#proc = null;
    this.#rl?.close();
    this.#rl = null;
    this.#rlErr?.close();
    this.#rlErr = null;
    if (!proc || this.#exited) return;
    // The stderr reader is gone; keep draining the pipe so a dying child
    // cannot block on a full stderr buffer before its SIGTERM lands.
    proc.stderr?.resume?.();
    try {
      proc.stdin.end();
    } catch { /* already closed */ }
    await new Promise((resolve) => {
      const killTree = (signal) => {
        try {
          if (!proc.pid) return;
          if (process.platform === "win32") {
            // Windows has no process groups: kill the whole tree (the srt host
            // bridge wraps the srt CLI, which spawns srt-win -> runner -> agent).
            // A plain proc.kill would orphan the sandboxed agent.
            spawnSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
          } else {
            process.kill(-proc.pid, signal);
          }
        } catch { /* gone */ }
      };
      const timer = setTimeout(() => {
        killTree("SIGTERM");
        setTimeout(() => {
          killTree("SIGKILL");
          resolve();
        }, STOP_GRACE_MS).unref?.();
      }, STOP_GRACE_MS);
      timer.unref?.();
      proc.once("exit", () => {
        clearTimeout(timer);
        try { proc.stdout?.destroy?.(); } catch {}
        try { proc.stderr?.destroy?.(); } catch {}
        try { proc.stdin?.destroy?.(); } catch {}
        resolve();
      });
    });
  }
}
