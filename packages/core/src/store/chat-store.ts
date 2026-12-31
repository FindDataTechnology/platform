// Chat store — single source of truth for the chat surface (web and
// mini program alike; the React binding lives with each consumer).
//
// Holds the imperative chat state: WS status, models, skills, sessions,
// streaming flag, the message list. One reducer function per incoming WS type
// via `apply()`.
//
// A "turn" is one user prompt + one assistant response. All server events that
// arrive between agent_start and done attach to the current assistant turn
// (thinking, tools, skill, text) — this is what removes the "sibling blocks"
// visual problem the vanilla app has.

import { create, type StoreApi, type UseBoundStore } from "zustand";
import { groupTurnBlocks, isGroupOpen } from "./activity-groups";
import type {
  AgentInfo,
  BindingModel,
  ChatMessage,
  McpBindingState,
  ModelInfo,
  PresetInfo,
  PermissionOption,
  PluginBundleInfo,
  QueuedTurn,
  RuntimeModel,
  ServerMessage,
  SessionMeta,
  SkillInfo,
  TodoCounts,
  TodoItem,
  AskQuestionItem,
  InputRequestView,
  TurnSpeaker,
  TurnUsageDetail,
  MentionRef,
} from "../types/ws";
// The block/turn types moved to the shared conversation model
// (openspec: unify-conversation-surface).
import type { Turn } from "../conversation/model";
import { applyTurnEvent } from "../conversation/turn-stream";

// UI-only send clock (honest-wait-timing): the client timestamp when the user
// hit send. Rides the optimistic user turn and is stamped onto the assistant
// turn it answers at agent_start, so the activity header can show the user's
// real wait (queue + first byte) instead of activity-only duration. Optional
// everywhere: history reloads and other consumers never carry it.
// Local role-turn extension (conversation-multi-agent-ux D6): speaker attribution,
// accumulated usage detail, roleTurnId for fan-out routing, and optional
// mentionTarget for the @ that triggered this card.
// NOTE: kit 的 Turn 是联合类型（user | assistant），不能用 interface 继承；用交叉类型。
export type ChatTurn = Turn & {
  speaker?: TurnSpeaker;
  usageDetail?: TurnUsageDetail;
  roleTurnId?: string;
  mentionTarget?: MentionRef;
}
export type TurnWithSendAt = ChatTurn & { sentAt?: number };
export type AssistantTurnWithSendAt = Extract<TurnWithSendAt, { role: "assistant" }>;

export interface PendingPrompt {
  id: string;
  text: string;
  at: number;
  /** queued = waiting for a connection; sent = dispatched, awaiting the echo. */
  state: "queued" | "sent" | "failed";
}
export type { Block, Turn } from "../conversation/model";

const NO_TODOS: TodoCounts = { pending: 0, inProgress: 0, completed: 0 };

export type ConnStatus = "connecting" | "connected" | "disconnected";

// Error surfacing is platform UI: the web wires a toast, the mini program a
// dialog/toast of its own. The default sink keeps the store usable (log only)
// when no consumer wires one.
let chatErrorSink: (message: string) => void = (message) => console.error("[chat]", message);
export function setChatErrorSink(fn: (message: string) => void) {
  chatErrorSink = fn;
}

// Outbound client message sink (for cancel_role_turn etc.). Default no-op.
// The web WS hook wires this to the socket's send.
let chatSendSink: (msg: { type: string; [k: string]: unknown }) => void = () => {};
export function setChatSendSink(fn: (msg: { type: string; [k: string]: unknown }) => void) {
  chatSendSink = fn;
}

// Block/Turn are imported and re-exported at the top of this file.

interface State {
  status: ConnStatus;
  models: ModelInfo[];
  currentModel: string | null;
  // Active thinking level; null = the provider default.
  currentEffort: string | null;
  agents: AgentInfo[];
  currentAgent: string | null;
  // Bumped on every `catalog_changed` so catalog-viewing pages refetch.
  catalogVersion: number;
  skills: SkillInfo[];
  // The dsh agent-preset roster (agent modes) and the selected one. Empty
  // roster = the deployment composes none, and the picker renders nothing.
  presets: PresetInfo[];
  currentPreset: string | null;
  // The permission preset table (sandbox + approval bundles) and the current
  // session's effective preset. Empty options = no permission service — the
  // strip control stays hidden. `currentPermission` renders from server state
  // only: the current_permission broadcast after a live switch, or the
  // permissions roster (whose current is the post-restart deployment default).
  permissionOptions: PermissionOption[];
  currentPermission: string | null;
  // dsh plugin supply (add-dsh-plugin-supply): the whitelisted bundle roster
  // and whether the last read reached the runtime. The Plugins settings
  // section renders from these; a toggle's completion arrives as
  // `plugins_changed` with the fresh roster.
  pluginBundles: PluginBundleInfo[];
  pluginsAvailable: boolean;
  // Identity-scoped runtime bindings (optional SSO only). `userBindings` is the
  // requesting socket's own profile; `runtimeBinding` is the shared runtime the
  // one dsh child is actually configured with; `runtimePending` is a saved
  // profile waiting for an idle runtime.
  userBindings: { model: BindingModel | null; mcp: McpBindingState[] } | null;
  runtimeBinding: { model: RuntimeModel | null; mcp: { name: string; enabled: boolean }[] } | null;
  runtimePending: { model: RuntimeModel | null; mcp: { name: string; enabled: boolean }[] } | null;
  // Absolute path the dsh runtime is running in, plus previously used ones.
  currentWorkspace: string | null;
  workspaceRecents: string[];
  // Which composer control is awaiting the server's confirming broadcast.
  // dsh bakes model/effort/cwd/preset into the `initialize` handshake, so each
  // of these changes tears down and respawns the child — the send button stays
  // disabled until it lands. `agent` is the same switch for an agent the
  // deployment serves locally (a vertical pack is a persona preset).
  pendingConfig: "model" | "effort" | "workspace" | "preset" | "agent" | null;
  // Counts config changes the runtime REFUSED (the error branch that clears
  // pendingConfig without a *_changed broadcast). `pendingConfig` alone cannot
  // tell a refusal from the connect burst, whose current_model/current_preset
  // messages also clear it; a caller that must know compares this to the value
  // it saw when it sent (copilot-dock-focused-preset).
  configErrorSeq: number;
  // Live-control flags (live-runtime-control) mirrored off every `models`
  // message: which custom bridge RPCs the current child answers. Absent
  // server support = all false, and the affordances keyed on them hide.
  liveControl: { modelSet: boolean; cancel: boolean; toolGate: boolean };
  // The current session's web-search gate position (live-runtime-control
  // tools/set): driven by `tool_gate` pushes (toggle echo + post-load sync);
  // a session switch resets to the platform default until its push lands.
  websearchEnabled: boolean;
  // Submit latch (chat-streaming: prompt submission is latched): true from
  // the moment a prompt leaves until its `user` echo (or the safety timeout /
  // turn end) — Enter-repeat and double-click duplicates die here.
  promptInFlight: boolean;
  beginPromptSubmit: () => void;
  // ── Optimistic prompt lane (copilot-wake-latency D1/D2/D3) ──────────────
  // A submitted prompt renders BEFORE the server echoes it back: a wake that
  // takes 12-50s must not look like a dead UI. These entries are UI-only —
  // the `user` echo is still what creates the transcript turn; the echo
  // retires its matching entry here.
  pendingPrompts: PendingPrompt[];
  // Set when a prompt has left and the runtime has not produced any signal
  // yet; the chat surface renders "waking the workspace… (Ns)" off it.
  awaitingRuntimeSince: number | null;
  submitPrompt: (text: string, connected: boolean) => string;
  /** Queued entries become dispatched; returns their texts for the caller to send. */
  flushQueuedPrompts: () => string[];
  /** The `user` echo for `text` landed: retire the oldest matching entry. */
  settlePendingEcho: (text: string) => void;
  /** The oldest dispatched prompt failed (error event). */
  failOldestPending: () => void;
  /** The runtime was not up yet: put the oldest dispatched prompt back in the queue. */
  requeueOldestPending: () => void;
  /** Queued entries older than ttlMs are marked failed (never silently dropped). */
  expireQueuedPrompts: (now: number, ttlMs: number) => void;
  sessions: SessionMeta[];
  currentSessionId: string | null;
  // ── Cluster session binding (agent-cluster-platform) ─────────────────────
  // The dynamic cluster attached to the CURRENT session, restored on load by
  // matching /api/clusters/mine against currentSessionId and updated live by
  // the cluster_bound / cluster_terminated WS events. The header renders the
  // cluster chip off it; a termination flips the agent back to the built-in.
  boundCluster: { clusterId: string; clusterName: string; expiresAt?: number } | null;
  setBoundCluster: (c: { clusterId: string; clusterName: string; expiresAt?: number } | null) => void;
  // Set when the bound cluster is terminated out from under the session; the
  // chat page consumes it (switches to the built-in agent, shows the notice)
  // and clears it.
  clusterTerminatedNotice: string | null;
  clearClusterTerminatedNotice: () => void;
  turns: TurnWithSendAt[];
  // ── Optimistic session open (perf-session-open) ──────────────────────────
  // Non-null between an optimistic switch and the `session_loaded` that
  // resolves it (or the error/disconnect restore). The view renders the
  // pending skeleton while turns are empty, or the cached transcript when one
  // exists — the in-flight refresh reconciles via that same `session_loaded`.
  pendingSession: string | null;
  // True between sending `new_session` and its load. The new session's id is
  // minted server-side, so its load is recognized structurally: empty
  // messages for an id the client wasn't already viewing.
  pendingNewSession: boolean;
  // Latch flipped by the first activateSession/beginNewSession call. Clients
  // that never adopt the optimistic switch (mini program) keep the legacy
  // apply-every-load contract; adopted clients apply `session_loaded` only to
  // the view it names — stale or foreign loads feed the cache instead.
  optimisticSessions: boolean;
  // View snapshot for restoring when a pending switch fails (server `error`,
  // or the socket dropping mid-switch): what the user saw before the flip.
  sessionSwitchBackup: { id: string | null; turns: TurnWithSendAt[] } | null;
  // LRU of visited sessions' turns (cap SESSION_CACHE_CAP). Never rendered
  // from directly — activateSession copies an entry into `turns`; entries
  // refresh on applied loads and on `done` while viewing, and drop when the
  // session leaves the `sessions` list. In state (not module scope) only so
  // tests and the e2e seam can inspect it.
  sessionCache: Map<string, Turn[]>;
  // Paging metadata per cached session (see SessionWindowMeta) — keyed in
  // lockstep with sessionCache.
  sessionWindowMeta: Map<string, SessionWindowMeta>;
  // ── Windowed transcript (polish-web-surfaces) ────────────────────────────
  // The store holds the LOADED window, not the whole session: `totalTurns` is
  // the session's full persisted count, `hasMore` says earlier messages remain
  // to page in, and `oldestSeq` is the paging cursor (seq of the earliest
  // loaded message). Absent/0 on older servers = treat the loaded list as
  // complete, today's behavior.
  transcriptTotal: number;
  transcriptHasMore: boolean;
  transcriptOldestSeq: number | null;
  // Optimistic activation: flip the view to the target immediately (pending
  // skeleton, or the cached transcript on re-entry), stash the outgoing view
  // for the failure restore, and fold the outgoing turns into the cache. The
  // WS send itself stays with the caller — the web's send choke point calls
  // this right before `switch_session` leaves.
  activateSession: (id: string) => void;
  // Arm the new-session handshake (see pendingNewSession). The view is NOT
  // flipped — a new chat has no target id to flip to; the empty load renders
  // the welcome when it lands, exactly as before.
  beginNewSession: () => void;
  isStreaming: boolean;
  // The agent's plan: the latest `todo/write` snapshot (replaced wholesale on
  // every write). It outlives turn boundaries by design — cleared only by a
  // new/loaded session, never by turn/start or turn/end. Empty = no plan, and
  // the plan surface renders nothing at all.
  todos: TodoItem[];
  todoCounts: TodoCounts;
  // A prompt queued behind another session's turn (concurrent-chat-sessions):
  // the pending bubble this view renders. Server-authoritative — set by
  // `queued` / session_loaded.queued for the CURRENT session, cleared by
  // `dequeued`, the dispatch handoff (agent_start / user echo), or a load with
  // nothing queued. A queued prompt is not history: it never enters `turns`.
  queuedTurn: QueuedTurn | null;
  // The session's pending user-question ask (add-user-questions): non-null
  // from the agent_question broadcast until the ask's own tool_end (answer /
  // cancel / failure), a `done` with the ask still open (it can never resolve
  // then), or a session switch (the server re-pushes if it is still pending).
  // Drives the interactive card and the composer gate.
  pendingQuestion: { askId: string; toolCallId?: string; questions: AskQuestionItem[] } | null;
  // 结构化输入请求（add-input-request-cards）：按 requestId 收在途的卡。
  // 行是唯一真源，这里只是「本视图现在该显示哪些卡」的投影——settled 事件
  // 或会话切换都会把它收敛回服务器的真相。
  pendingInputRequests: Record<string, InputRequestView>;
  // 已收尾的输入请求（add-input-request-cards，2026-11-11 线上补）：工具可能在
  // 人还没填时就返回「挂起中」（dsh 的 MCP 调用有 60s 硬超时，等人天然超过它），
  // 于是答案是在之后由 settled 事件送到的——卡片要能显示真正的终态与所填的值，
  // 就不能只依赖工具结果。这里是收到过终态的 requestId → {state, values}。
  settledInputRequests: Record<string, SettledInputRequestView>;
  // True while the remainder of a dismissed run (user stop, or a socket drop
  // mid-stream) must be ignored. dsh has no interrupt RPC, so "stop" is a
  // view-level finalize; without this flag the orphaned run's late events
  // would open a fresh streaming turn and re-disable the composer.
  suppressed: boolean;
  // Demo quota end state (add-mp-demo-quota-end): set by the coded
  // demo_limit / sandbox_limit errors, cleared by the next accepted echo.
  // `shape` picks the recovery affordance — "cell" (per-cell budget, bind to
  // upgrade) vs "connection" (per-connection budget, reconnect to reset).
  demoExhausted: { shape: "cell" | "connection"; message: string } | null;
  // Remaining demo prompt budget after the last accepted echo; null when no
  // budget applies to this connection (bound accounts / non-demo shapes).
  demoBudgetLeft: number | null;
  // Cross-page composer handoff: a non-chat page (e.g. the library's "Start
  // conversation") parks a draft here before navigating to /chat; ChatPage
  // consumes it into its local draft on mount and clears it. Null = nothing
  // pending — a stale draft must never leak into a later visit.
  composerDraft: string | null;
  setComposerDraft: (text: string | null) => void;
  // Setters used by the WS hook.
  setStatus: (s: ConnStatus) => void;
  apply: (m: ServerMessage) => void;
  // Marks a config control as awaiting its server broadcast. Cleared by the
  // matching *_changed event, or by an error (the change was rejected). `agent`
  // covers a switch to a locally-served catalog agent (a vertical pack), which
  // applies its persona by restarting the runtime.
  setPendingConfig: (c: "model" | "effort" | "workspace" | "preset" | "agent" | null) => void;
  // Local UI commands (never sent to server).
  addUserTurnOptimistic: (text: string) => void;
  clearView: () => void;
  renameSession: (id: string, title: string) => void;
  toggleAllGroups: () => void;
  toggleGroup: (turnId: string, startIndex: number) => void;
  toggleBlock: (turnId: string, index: number) => void;
  // Release an in-flight run locally: finalize the open turn, give the
  // composer back, and swallow the run's remaining events until its `done`.
  stopStreaming: () => void;
  // Cancel a specific role turn by roleTurnId (conversation-multi-agent-ux D6):
  // finalizes the card locally as interrupted and emits cancel_role_turn to
  // the server via the send sink.
  cancelRoleTurn: (roleTurnId: string) => void;
}

let uid = 0;
const nextId = () => `t${++uid}`;

// Grab-or-create the currently open assistant turn (legacy path, no roleTurnId).
// If the tail of `turns` isn't a streaming assistant, push a new one.
// When it IS, return a shallow CLONE substituted into the array.
function currentAssistant(turns: TurnWithSendAt[]): AssistantTurnWithSendAt {
  const tail = turns[turns.length - 1];
  if (tail && tail.role === "assistant" && tail.streaming && !tail.roleTurnId) {
    // A live event on the tail means the view is receiving the run again —
    // drop the transient drop-marker (add-reconnect-resync).
    const clone = { ...tail, blocks: tail.blocks.slice() };
    if (clone.connectionLost) clone.connectionLost = undefined;
    turns[turns.length - 1] = clone;
    return clone;
  }
  const fresh: Turn = { id: nextId(), role: "assistant", blocks: [], streaming: true };
  turns.push(fresh);
  return fresh;
}

// Grab-or-create a role-specific assistant turn by roleTurnId.
// If a streaming turn with that roleTurnId exists, return a clone (for memoization).
// Otherwise create a new assistant turn with that roleTurnId (defensive: server
// should have sent role_turn_start first, but we don't drop deltas on race).
function roleAssistant(turns: TurnWithSendAt[], roleTurnId: string): AssistantTurnWithSendAt {
  const idx = turns.findIndex((t) => t.role === "assistant" && t.roleTurnId === roleTurnId);
  // findIndex 已按 role==="assistant" 过滤；断言给 TS（noUncheckedIndexedAccess）看。
  const existing = idx >= 0 ? (turns[idx] as AssistantTurnWithSendAt | undefined) : undefined;
  if (existing) {
    if (existing.streaming) {
      const clone: AssistantTurnWithSendAt = { ...existing, blocks: existing.blocks.slice() };
      if (clone.connectionLost) clone.connectionLost = undefined;
      turns[idx] = clone;
      return clone;
    }
    // Turn exists but not streaming (already finalized) — shouldn't receive deltas.
    // Return a clone anyway so callers can append (it will be ignored by view).
    return { ...existing, blocks: existing.blocks.slice() };
  }
  // Not found — create a new role turn (defensive fallback).
  const fresh: AssistantTurnWithSendAt = { id: nextId(), role: "assistant", blocks: [], streaming: true, roleTurnId };
  turns.push(fresh);
  return fresh;
}

// Stamp the send time of the user turn this assistant turn answers
// (honest-wait-timing) — read by the activity header, no store lookup.
function stampSendAt(turns: TurnWithSendAt[]) {
  const a = turns[turns.length - 1];
  if (!a || a.role !== "assistant" || a.sentAt != null) return;
  for (let i = turns.length - 2; i >= 0; i--) {
    const t = turns[i];
    if (!t) return;
    if (t.role === "user" && t.sentAt != null) {
      turns[turns.length - 1] = { ...a, sentAt: t.sentAt };
      return;
    }
  }
}

// The activity clock: opens when the first non-text block lands on the turn,
// closes at the first text block (the answer started) or at turn finalization.
function markActivityStart(a: { activityStartedAt?: number }) {
  a.activityStartedAt ??= Date.now();
}

function markActivityEnd(a: { activityEndedAt?: number }) {
  a.activityEndedAt ??= Date.now();
}

// Append a text delta to the LAST text block on the current assistant turn,
// or create one. Thinking/tool/skill blocks in between force a fresh text
// block on the next text delta — matches server contract (text streams in
// segments broken by tool calls).
function appendText(turns: Turn[], delta: string) {
  const a = currentAssistant(turns);
  // A text delta on a started retry resolves it — the retried attempt is
  // producing content (add-llm-retry-resilience). A still-waiting retry
  // (started=false) has no concurrent text by construction.
  if (a.retry?.started) a.retry = undefined;
  const last = a.blocks[a.blocks.length - 1];
  if (last?.kind !== "text") markActivityEnd(a);
  // Block folding is the shared conversation reducer (unify-conversation-
  // surface); the store only keeps its own UI state (activity clock, retry).
  a.blocks = applyTurnEvent(a, { type: "text", delta }).blocks;
}

function appendThinking(turns: Turn[], delta: string) {
  const a = currentAssistant(turns);
  const last = a.blocks[a.blocks.length - 1];
  if (last?.kind !== "thinking") markActivityStart(a);
  a.blocks = applyTurnEvent(a, { type: "thinking", delta }).blocks;
}

// ── Streamed-delta batching ─────────────────────────────────────────────────
// Every text/thinking delta used to commit its own set(): a new turns array
// per token re-rendered the whole transcript and grew the streaming string
// quadratically. Deltas now accumulate in a small ordered segment list and
// flush as one commit at most every DELTA_FLUSH_MS. The ordered list — not
// two per-kind string slots — is what preserves arrival order: the
// reasoning→text boundary routinely lands inside one window, and a fixed
// text-before-thinking flush order rendered the reasoning tail AFTER the
// answer's opening, splitting one thinking pass into two blocks sandwiching
// the text. Any non-delta event first folds the pending buffer into the same
// set() call (tool blocks can never land before the text that preceded
// them), and session swaps / view clears discard the buffer (those deltas
// belong to the previous conversation).
const DELTA_FLUSH_MS = 50;
type PendingDelta = { kind: "text" | "thinking"; delta: string; roleTurnId?: string };
let pending: PendingDelta[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function queueDelta(kind: "text" | "thinking", delta: string, roleTurnId?: string) {
  const last = pending[pending.length - 1];
  if (last?.kind === kind && last.roleTurnId === roleTurnId) last.delta += delta;
  else pending.push({ kind, delta, roleTurnId });
  if (!flushTimer) {
    flushTimer = setTimeout(() => {
      flushTimer = null;
      useChatStore.setState((state) => flushIntoTurns(state) ?? {});
    }, DELTA_FLUSH_MS);
  }
}

// Returns the turns patch for the buffered deltas (and clears the buffer),
// or null when nothing is pending. Called inside a set()/setState() updater.
function flushIntoTurns(state: State): { turns: TurnWithSendAt[] } | null {
  if (pending.length === 0) return null;
  const p = pending;
  pending = [];
  const turns = state.turns.slice();
  for (const seg of p) {
    if (seg.roleTurnId) {
      // Route to the specific role turn
      const a = roleAssistant(turns, seg.roleTurnId);
      if (seg.kind === "text") {
        if (a.retry?.started) a.retry = undefined;
        const last = a.blocks[a.blocks.length - 1];
        if (last?.kind !== "text") markActivityEnd(a);
        a.blocks = applyTurnEvent(a, { type: "text", delta: seg.delta }).blocks;
      } else {
        const last = a.blocks[a.blocks.length - 1];
        if (last?.kind !== "thinking") markActivityStart(a);
        a.blocks = applyTurnEvent(a, { type: "thinking", delta: seg.delta }).blocks;
      }
    } else {
      // Legacy path: route to current tail assistant
      if (seg.kind === "text") appendText(turns, seg.delta);
      else appendThinking(turns, seg.delta);
    }
  }
  return { turns };
}

function discardDeltas() {
  pending = [];
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
}

// Submit-latch safety timer: a prompt whose echo never arrives (socket died
// between send and echo) must not latch the composer forever.
let promptInFlightTimer: ReturnType<typeof setTimeout> | null = null;
function clearPromptInFlightTimer() {
  if (promptInFlightTimer) {
    clearTimeout(promptInFlightTimer);
    promptInFlightTimer = null;
  }
}

// Stream events that belong to one run. While `suppressed`, these are
// dropped; everything else (models, sessions, …) still applies.
const RUN_EVENT_TYPES = new Set([
  "agent_start",
  "text",
  "thinking",
  "tool_start",
  "tool_update",
  "tool_end",
  "skill_use",
  "command_use",
  "retry_scheduled",
  "retry_started",
  "error",
  "role_turn_start",
]);

// Run-scoped messages the server stamps with the emitting session. A client
// viewing a different session drops them (add-reconnect-resync): a
// reconnecting socket is server-adopted into the deployment's live session,
// and without this guard another session's stream would fold phantom turns
// into whatever this client happens to view. `user` echoes are deliberately
// NOT guarded: the prompt-implies-switch handshake races (the runtime may
// still run the turn in the connection's previous session), and a dropped
// echo blanks the very turn the user just submitted — the phantom-stream
// risk the guard exists for is assistant-side anyway.
// `queued` / `dequeued` are stamped too (concurrent-chat-sessions): a queue
// announcement belongs to the session it names, never to whatever is on screen.
// 会话加载时待答投影的处置（2026-11-11 线上修）：左边的清空原本是无条件的，
// 理由是「会话换了，卡就不属于本视图，服务器的会话同步会重推」。但同一条
// session_loaded 也会在**同一会话**上重发（回合起止、断连重同步），而无条件的
// 清空会把刚推来的待答卡抹掉——线上形态就是卡一出现就退化成只读的「等待填写」
// （工具确实问过了、行也是 pending，只是 store 里没这张卡）。
// 所以只在**真的换了会话**时清；同会话重载一律保留（服务端重推是幂等的）。
// The helpers below preserve records ACROSS a session load, so they must speak
// the exact shapes the state declares. They used to return
// `Record<string, unknown>`, which only typechecked while the state fields were
// loose too; once the fields got real types the spread at the load path failed
// with TS2322 (found here, in the merge of the two lines).
type SettledInputRequestView = {
  state: string;
  values: Record<string, unknown> | null;
  toolCallId?: string;
};

function keepPendingInput(
  state: { currentSessionId: string | null; pendingInputRequests: Record<string, InputRequestView> },
  loadedId: string,
): Record<string, InputRequestView> {
  return state.currentSessionId === loadedId ? state.pendingInputRequests : {};
}

function keepSettledInput(
  state: { currentSessionId: string | null; settledInputRequests: Record<string, SettledInputRequestView> },
  loadedId: string,
): Record<string, SettledInputRequestView> {
  return state.currentSessionId === loadedId ? state.settledInputRequests : {};
}

const SESSION_SCOPED_TYPES = new Set([...RUN_EVENT_TYPES, "done", "queued", "dequeued", "session_changed"]);

// ── Session turn cache (perf-session-open) ───────────────────────────────────
// Small LRU of visited sessions' rendered turns. Map order IS the recency
// order: writes delete-then-set so the entry lands at the MRU end, and
// eviction removes the first (least recently used) key over the cap.
const SESSION_CACHE_CAP = 10;

function cacheWrite(
  cache: Map<string, Turn[]>,
  id: string,
  turns: Turn[],
): Map<string, Turn[]> {
  if (turns.length === 0) {
    // An empty transcript is the welcome state — nothing to memoize, and
    // keeping it would only push real sessions out of the LRU.
    if (!cache.has(id)) return cache;
    const next = new Map(cache);
    next.delete(id);
    return next;
  }
  const next = new Map(cache);
  next.delete(id);
  next.set(id, turns);
  while (next.size > SESSION_CACHE_CAP) next.delete(next.keys().next().value as string);
  return next;
}

// Windowed-transcript metadata (polish-web-surfaces): rides the turn cache so
// a cached re-entry restores the session's OWN paging state instantly — never
// the previously-viewed session's counts or cursor (a stale cursor would page
// the NEW session with the OLD session's seq and could prepend wrong turns).
export interface SessionWindowMeta {
  total: number;
  hasMore: boolean;
  oldestSeq: number | null;
}

function metaWrite(
  meta: Map<string, SessionWindowMeta>,
  id: string | null,
  entry: SessionWindowMeta | null,
): Map<string, SessionWindowMeta> {
  if (!id || !entry) return meta;
  const next = new Map(meta);
  next.delete(id);
  next.set(id, entry);
  while (next.size > SESSION_CACHE_CAP) next.delete(next.keys().next().value as string);
  return next;
}

// The metadata describing a `session_loaded`-shaped payload. Older servers
// send no counts: the loaded list reads as complete (today's behavior).
function metaOf(
  m: { totalTurns?: number; hasMore?: boolean },
  messages: ChatMessage[] | undefined,
): SessionWindowMeta {
  return {
    total: m.totalTurns ?? (messages || []).length,
    hasMore: m.hasMore ?? false,
    oldestSeq: firstSeq(messages),
  };
}

// Snapshot a live view for stash (backup + cache): streaming turns close as
// interrupted — the server stops the run on switch, so an unfinished answer
// must never read as complete, here or on later cached re-entry.
// stopStreaming shares this: with socket drops no longer finalizing
// (add-reconnect-resync), the user's explicit stop is the one honest source
// of the interrupted marker.
function snapshotTurns(turns: Turn[]): Turn[] {
  const now = Date.now();
  return turns.map((t) =>
    t.role === "assistant" && t.streaming
      ? { ...t, streaming: false, interrupted: true, activityEndedAt: t.activityEndedAt ?? now }
      : t,
  );
}

// Map a persisted transcript window (or an earlier page) into render turns
// (polish-web-surfaces): one turn per message, exactly as a load always has.
// Extracted so `session_loaded` and the paged `session_page` share one shape.
function turnsFromMessages(messages: ChatMessage[] | undefined): Turn[] {
  return (messages || []).map<Turn>((msg: ChatMessage) =>
    msg.role === "user"
      ? {
          id: nextId(),
          role: "user",
          text: msg.content,
          // The delegation aggregator's injected summaries carry a leading
          // task_summary block — keep the styling on reload.
          ...(msg.blocks?.[0]?.kind === "task_summary" ? { taskSummary: true } : {}),
        }
      : {
          id: nextId(),
          role: "assistant",
          // Restore the persisted block structure when present (tool calls
          // intact, collapsed — an errored one stays open, as it streamed);
          // plain content is the legacy fallback for pre-migration rows.
          blocks: msg.blocks?.length
            ? msg.blocks.map((b) =>
                b.kind === "tool"
                  ? {
                      kind: "tool" as const,
                      id: b.id,
                      name: b.name,
                      args: b.args,
                      result: b.result,
                      state: b.state ?? ("done" as const),
                      open: b.state === "error",
                    }
                  : // task_summary markers (user-message injected turns)
                    // and text blocks: keep the text, drop the marker —
                    // the flag on the user turn carries the styling.
                    { kind: "text" as const, text: b.kind === "text" ? b.text : "" },
              )
            : [{ kind: "text", text: msg.content }],
          streaming: false,
          ...(msg.speaker ? { speaker: msg.speaker } : {}),
          ...(msg.usage ? { usage: msg.usage } : {}),
          ...(msg.usageDetail ? { usageDetail: msg.usageDetail } : {}),
          ...(msg.mentionTarget ? { mentionTarget: msg.mentionTarget } : {}),
        },
  );
}

// The paging cursor of a loaded window: the seq of its earliest message (rows
// are seq-ordered), or null when the server sent none (older server / live rows).
function firstSeq(messages: ChatMessage[] | undefined): number | null {
  const first = (messages || []).find((m) => typeof m.seq === "number");
  return first?.seq ?? null;
}

// Explicit annotation breaks the self-reference cycle: queueDelta (above) calls
// useChatStore.setState, so inferring the store's type from this initializer
// makes the initializer depend on itself (TS7022, which turns every consumer's
// selector parameter into implicit any).
export const useChatStore: UseBoundStore<StoreApi<State>> = create<State>((set) => ({
  status: "connecting",
  models: [],
  currentModel: null,
  currentEffort: null,
  agents: [],
  currentAgent: null,
  catalogVersion: 0,
  skills: [],
  presets: [],
  currentPreset: null,
  permissionOptions: [],
  currentPermission: null,
  pluginBundles: [],
  pluginsAvailable: false,
  userBindings: null,
  runtimeBinding: null,
  runtimePending: null,
  currentWorkspace: null,
  workspaceRecents: [],
  pendingConfig: null,
  configErrorSeq: 0,
  liveControl: { modelSet: false, cancel: false, toolGate: false },
  websearchEnabled: false,
  promptInFlight: false,

  beginPromptSubmit: () => {
    clearPromptInFlightTimer();
    promptInFlightTimer = setTimeout(() => {
      promptInFlightTimer = null;
      useChatStore.setState({ promptInFlight: false });
    }, 8000);
    set({ promptInFlight: true });
  },

  pendingPrompts: [],
  awaitingRuntimeSince: null,

  submitPrompt: (text, connected) => {
    const id = nextId();
    const entry: PendingPrompt = { id, text, at: Date.now(), state: connected ? "sent" : "queued" };
    set((state) => ({
      pendingPrompts: [...state.pendingPrompts, entry],
      // Armed for BOTH lanes: a queued submit is also "waiting for the
      // workspace", so the strip's seconds start at the click, not at flush.
      awaitingRuntimeSince: state.awaitingRuntimeSince ?? entry.at,
    }));
    // Same latch as before: a duplicate Enter cannot produce two turns.
    useChatStore.getState().beginPromptSubmit();
    return id;
  },

  flushQueuedPrompts: () => {
    const now = Date.now();
    const queued = useChatStore.getState().pendingPrompts.filter((p) => p.state === "queued");
    if (queued.length === 0) return [];
    const ids = new Set(queued.map((p) => p.id));
    set((state) => ({
      pendingPrompts: state.pendingPrompts.map((p) => (ids.has(p.id) ? { ...p, state: "sent" } : p)),
      awaitingRuntimeSince: state.awaitingRuntimeSince ?? now,
    }));
    return queued.map((p) => p.text);
  },

  settlePendingEcho: (text) => {
    set((state) => {
      const idx = state.pendingPrompts.findIndex((p) => p.text === text && p.state !== "failed");
      if (idx < 0) return {};
      const next = state.pendingPrompts.slice();
      next.splice(idx, 1);
      return { pendingPrompts: next };
    });
  },

  failOldestPending: () => {
    set((state) => {
      const idx = state.pendingPrompts.findIndex((p) => p.state === "sent");
      if (idx < 0) return { awaitingRuntimeSince: null };
      const next = state.pendingPrompts.slice();
      const cur = next[idx];
      if (!cur) return { awaitingRuntimeSince: null };
      next[idx] = { ...cur, state: "failed" };
      return { pendingPrompts: next, awaitingRuntimeSince: null };
    });
  },

  requeueOldestPending: () => {
    set((state) => {
      const idx = state.pendingPrompts.findIndex((p) => p.state === "sent");
      if (idx < 0) return {};
      const next = state.pendingPrompts.slice();
      const cur = next[idx];
      if (!cur) return {};
      // `at` moves to now: the retry window restarts, the TTL still bounds it.
      next[idx] = { ...cur, state: "queued", at: Date.now() };
      return { pendingPrompts: next };
    });
  },

  expireQueuedPrompts: (now, ttlMs) => {
    set((state) => {
      let changed = false;
      const next = state.pendingPrompts.map((p) => {
        if (p.state === "queued" && now - p.at > ttlMs) {
          changed = true;
          return { ...p, state: "failed" as const };
        }
        return p;
      });
      return changed ? { pendingPrompts: next } : {};
    });
  },
  sessions: [],
  currentSessionId: null,
  boundCluster: null,
  setBoundCluster: (c) => set({ boundCluster: c }),
  clusterTerminatedNotice: null,
  clearClusterTerminatedNotice: () => set({ clusterTerminatedNotice: null }),
  turns: [],
  pendingSession: null,
  pendingNewSession: false,
  optimisticSessions: false,
  sessionSwitchBackup: null,
  sessionCache: new Map(),
  sessionWindowMeta: new Map(),
  transcriptTotal: 0,
  transcriptHasMore: false,
  transcriptOldestSeq: null,

  activateSession: (id) =>
    set((state) => {
      // The optimistic flip is only sound on a live socket — a switch whose
      // load can't come back would strand the pending skeleton.
      if (useChatStore.getState().status !== "connected") return {};
      discardDeltas();
      // The outgoing view feeds the cache (finalized — see snapshotTurns);
      // its paging metadata rides along so a later re-entry of THIS session
      // restores its own window state.
      const outgoing =
        state.currentSessionId && state.turns.length > 0
          ? cacheWrite(
              state.sessionCache,
              state.currentSessionId,
              snapshotTurns(state.turns),
            )
          : state.sessionCache;
      const outgoingMeta: SessionWindowMeta | null =
        state.currentSessionId && state.turns.length > 0
          ? {
              total: state.transcriptTotal,
              hasMore: state.transcriptHasMore,
              oldestSeq: state.transcriptOldestSeq,
            }
          : null;
      const cached = outgoing.get(id);
      const cachedMeta = cached ? (state.sessionWindowMeta.get(id) ?? null) : null;
      // Only the FIRST snapshot of a rapid click chain survives: A→B→C before
      // any load lands restores A — the last view the user actually had.
      const backup =
        state.sessionSwitchBackup ?? { id: state.currentSessionId, turns: snapshotTurns(state.turns) };
      return {
        optimisticSessions: true,
        sessionSwitchBackup: backup,
        currentSessionId: id,
        pendingSession: id,
        // A switch supersedes an in-flight +New, but pendingNewSession stays
        // armed: if that new session's load is still behind this one in the
        // socket's ordering, it must keep its structural apply path.
        pendingNewSession: state.pendingNewSession,
        // Cached re-entry renders instantly; a miss clears to the skeleton.
        turns: cached ?? [],
        // The target session's OWN paging state — a miss resets to "unknown",
        // never the previous session's counts or cursor.
        transcriptTotal: cached ? (cachedMeta?.total ?? cached.length) : 0,
        transcriptHasMore: cached ? (cachedMeta?.hasMore ?? false) : false,
        transcriptOldestSeq: cached ? (cachedMeta?.oldestSeq ?? null) : null,
        isStreaming: false,
        todos: [],
        todoCounts: NO_TODOS,
        pendingQuestion: null,
        pendingInputRequests: {},
        settledInputRequests: {},
        // Gate chip resets to the platform default on switch; the load's
        // tool_gate push restates the target session's real position.
        websearchEnabled: false,
        // Re-entry is itself a use — bump recency.
        sessionCache: cached ? cacheWrite(outgoing, id, cached) : outgoing,
        sessionWindowMeta: metaWrite(
          metaWrite(state.sessionWindowMeta, state.currentSessionId, outgoingMeta),
          id,
          cachedMeta,
        ),
      };
    }),

  beginNewSession: () =>
    set((state) => {
      if (useChatStore.getState().status !== "connected") return {};
      return {
        optimisticSessions: true,
        pendingNewSession: true,
        pendingSession: null,
        sessionSwitchBackup:
          state.sessionSwitchBackup ?? {
            id: state.currentSessionId,
            turns: snapshotTurns(state.turns),
          },
      };
    }),
  isStreaming: false,
  queuedTurn: null,
  todos: [],
  todoCounts: NO_TODOS,
  pendingQuestion: null,
  pendingInputRequests: {},
        settledInputRequests: {},
  suppressed: false,
  demoExhausted: null,
  demoBudgetLeft: null,
  composerDraft: null,

  setComposerDraft: (text) => set({ composerDraft: text }),

  setPendingConfig: (c) => set({ pendingConfig: c }),

  setStatus: (s) =>
    set((state) => {
      if (s !== "disconnected") return { status: s };
      // Server-authoritative turns (add-reconnect-resync): a dropped socket
      // does NOT finalize the open turn as interrupted and does NOT arm event
      // suppression — the run keeps executing server-side, per-viewer delivery
      // re-delivers its events to the reconnected socket, and the WS hook's
      // onOpen re-syncs the session. The turn carries a transient
      // connectionLost marker instead (rendered "connection lost, resuming…");
      // isStreaming stays true so the stop control remains the one honest
      // interruption source. No was-connected guard: the marker is cheap and
      // transient, and a connecting→disconnected hop (a replaced socket whose
      // first attempt fails) must mark just as well — with nothing streaming
      // (page load) the map is a no-op.
      discardDeltas();
      let patch: Partial<State> = {};
      let base = state.turns;
      // A socket drop mid-switch is a failed switch (perf-session-open): put
      // the displaced view back rather than leave a skeleton over a dead
      // socket. The banner carries the story; the URL still names the target.
      // The transient marker applies to WHATEVER turns the restore lands on —
      // a leaked pendingNewSession (the empty load resolving via the
      // id-equality path instead of the structural one) must not silently
      // eat the marker for the run the user is actually watching.
      if (state.pendingSession || state.pendingNewSession) {
        const b = state.sessionSwitchBackup;
        base = b ? b.turns : state.turns;
        patch = {
          currentSessionId: b ? b.id : state.currentSessionId,
          pendingSession: null,
          pendingNewSession: false,
          sessionSwitchBackup: null,
        };
      }
      return {
        status: s,
        ...patch,
        turns: base.map((t) =>
          t.role === "assistant" && t.streaming && !t.connectionLost ? { ...t, connectionLost: true } : t,
        ),
      };
    }),

  apply: (m) => {
    // Session-scoped view guard (add-reconnect-resync): run events, user
    // echoes and `done` carry the emitting session (server-stamped). One for
    // a session this client is not viewing is dropped — most notably the
    // stream of the deployment's live session that a freshly reconnected
    // socket is server-adopted into while this client views another one.
    // Pre-stamp payloads (older servers) have no field and still apply.
    if (SESSION_SCOPED_TYPES.has(m.type)) {
      const scoped = m as { sessionId?: string };
      if (typeof scoped.sessionId === "string" && scoped.sessionId !== useChatStore.getState().currentSessionId)
        return;
    }
    // A dismissed run's stream events are swallowed until the run's own
    // `done` (or the next prompt's `user` echo) clears the flag. Checked
    // before queueDelta so buffered text can't leak past the suppression.
    // Exception: an error that arrives while a session switch is pending is
    // the switch's own refusal, never the dismissed run's — it must reach
    // the restore path (perf-session-open).
    // Exception: role_turn_start opens a NEW role card (multi-agent fan-out),
    // not a continuation of a dismissed run — it must not be suppressed.
    // (agent_start stays suppressed: the replay of a dismissed run's
    // `session_loaded` turnEvents must never resurrect its turn.)
    const isTurnStart = m.type === "role_turn_start";
    if (
      useChatStore.getState().suppressed &&
      RUN_EVENT_TYPES.has(m.type) &&
      !isTurnStart &&
      !(m.type === "error" && (useChatStore.getState().pendingSession || useChatStore.getState().pendingNewSession))
    )
      return;
    // Streamed deltas are buffered (see DELTA_FLUSH_MS above) — no commit
    // per token.
    if (m.type === "text" || m.type === "thinking") {
      // First streamed signal proves the runtime woke: the waiting strip folds
      // into the normal turn state.
      if (useChatStore.getState().awaitingRuntimeSince !== null) {
        useChatStore.setState({ awaitingRuntimeSince: null });
      }
      const roleTurnId = (m as { roleTurnId?: string }).roleTurnId;
      queueDelta(m.type, m.delta, roleTurnId);
      return;
    }
    // Submit-latch release (chat-streaming): the latch belongs to one prompt's
    // lifecycle, so the echo, the turn's close, a failure, or a view swap all
    // release it — a latched send can never outlive its turn's resolution.
    if (m.type === "user" || m.type === "done" || m.type === "error" || m.type === "session_loaded") {
      clearPromptInFlightTimer();
      if (useChatStore.getState().promptInFlight) useChatStore.setState({ promptInFlight: false });
    }
    // Optimistic-lane reconciliation (copilot-wake-latency D1): the echo retires
    // its pending bubble; a failure marks it failed instead of dropping it.
    if (m.type === "user") useChatStore.getState().settlePendingEcho(m.text);
    if (m.type === "error") {
      // "still initializing"/"runtime not ready" are CONFIG-lane retries the
      // server emits while the child boots (a preset switch retries behind the
      // scenes) — they say nothing about a prompt. Marking the prompt failed on
      // them flipped a perfectly good cold-start message to 未送达 (live
      // 2026-12-01). Such an error means "retry when ready", so the prompt goes
      // back to the queue and the page re-flushes; anything else is a real
      // failure of the oldest dispatched prompt.
      const msg = String((m as { message?: string }).message ?? "");
      // Fail ONLY on an error that names a terminal condition for this prompt.
      // Everything else (runtime still booting, a config-lane retry, a transient
      // server state) requeues it: a cold-start message must not be declared
      // undeliverable because the CELL was not up yet. The 10-minute TTL still
      // bounds a genuinely doomed prompt (it expires visibly).
      const terminal =
        /quota|额度|credit|balance|insufficient|unauthor|forbidden|invalid|paused|suspend|refus|reject|not allowed|too long|budget/i.test(
          msg,
        );
      if (terminal) useChatStore.getState().failOldestPending();
      else useChatStore.getState().requeueOldestPending();
    }
    if (m.type === "done" || m.type === "session_loaded" || m.type === "user") {
      if (useChatStore.getState().awaitingRuntimeSince !== null) {
        useChatStore.setState({ awaitingRuntimeSince: null });
      }
    }
    // A session swap discards buffered deltas (previous conversation); every
    // other message folds them in first, preserving event order exactly.
    if (m.type === "session_loaded") discardDeltas();

    set((state) => {
      const pre = flushIntoTurns(state);
      const turns = pre ? pre.turns : state.turns.slice();
      // The fold's output MUST survive every case, not just the turn-lifecycle
      // ones. `resources_changed` — emitted exactly as a run's answer lands
      // (chart/resource capture → library refresh) — fell through a `return {}`
      // arm and silently dropped the just-folded streamed answer, blanking
      // fast turns on the RN client (2026-10-27/28 forensics: the emulator's
      // single-delta answers vanished whole; the web only ever lost a trailing
      // fragment to the same hole, which is why it never surfaced there).
      const out = ((): Partial<State> | undefined => {
      switch (m.type) {
        case "user": {
          // Every server echo is server truth: push a turn for it. Do NOT
          // dedupe against a same-text tail — an optimistic bubble never lives
          // in `turns` (it is the `pendingPrompts` lane, retired separately via
          // `settlePendingEcho`), so a same-text tail can only be a prior echo,
          // and two identical consecutive prompts are two real turns whose
          // collapse would lose one.
          turns.push({
            id: nextId(),
            role: "user",
            text: m.text,
            // The delegation aggregator's summary turn arrives as a user echo
            // with the taskSummary flag — clients style it task-authored.
            ...(m.taskSummary ? { taskSummary: true } : {}),
            // Prefer an explicit sentAt from the echo (replay/tests); server
            // echoes that carry only text fall back to local receive time.
            sentAt: m.sentAt ?? Date.now(),
          });
          // A new prompt's echo ends any suppression from a prior stop, and
          // an accepted prompt proves the quota has recovered (fresh
          // connection or new budget) — carry the count when the server
          // reports one (demo shapes only).
          return {
            turns,
            suppressed: false,
            demoExhausted: null,
            ...(typeof m.budgetLeft === "number" ? { demoBudgetLeft: m.budgetLeft } : {}),
          };
          }

        case "role_turn_start": {
          // Fan-out role turn (conversation-multi-agent-ux D6): a new assistant
          // card for the mentioned role. Creates a streaming turn with roleTurnId
          // and speaker; subsequent events with this roleTurnId route here.
          const roleTurnId = m.roleTurnId;
          const speaker = m.speaker;
          // The runtime is awake and the turn owns the floor now.
          useChatStore.setState({ awaitingRuntimeSince: null });
          turns.push({
            id: nextId(),
            role: "assistant",
            blocks: [],
            streaming: true,
            roleTurnId,
            speaker,
          });
          // honest-wait-timing: stamp the prompt this turn answers.
          // The user turn's sentAt is on the latest user echo before this.
          stampSendAt(turns);
          const anyStreaming = turns.some((t) => t.role === "assistant" && t.streaming);
          return { turns, isStreaming: anyStreaming, queuedTurn: null };
        }

        case "agent_start": {
          // Fresh assistant turn only when there isn't already an open one
          // (legacy path: no roleTurnId).
          const roleTurnId = (m as { roleTurnId?: string }).roleTurnId;
          if (roleTurnId) {
            // Route to the role-specific turn created by role_turn_start.
            roleAssistant(turns, roleTurnId);
          } else {
            currentAssistant(turns);
          }
          // honest-wait-timing: the activity header reads the send time off
          // the turn object, so stamp the prompt this turn answers.
          stampSendAt(turns);
          // The runtime is awake and the turn owns the floor now.
          useChatStore.setState({ awaitingRuntimeSince: null });
          // The dispatch handoff (concurrent-chat-sessions): a queued prompt
          // that starts running is a normal turn from here on, so the pending
          // bubble yields to the stream. `dequeued` normally cleared it first —
          // this is the belt-and-braces path for a reordered/older payload.
          const anyStreaming = turns.some((t) => t.role === "assistant" && t.streaming);
          return { turns, isStreaming: anyStreaming, queuedTurn: null };
        }

        case "queued":
          // Accepted behind another session's turn (concurrent-chat-sessions):
          // a pending bubble, NOT a transcript turn — a queued prompt has no
          // history row until it dispatches.
          return {
            queuedTurn: { text: m.text, position: m.position, waitingOn: m.waitingOn ?? null },
          };

        case "dequeued": {
          // "dispatched" hands off to the normal user echo / agent_start;
          // "cancelled" means it never ran — the text returns to the composer
          // so a mis-click costs nothing (design D10). The queued entry is the
          // only place the text still exists (never a history row).
          const text = state.queuedTurn?.text ?? null;
          return {
            queuedTurn: null,
            ...(m.reason === "cancelled" && text ? { composerDraft: text } : {}),
          };
        }

        case "tool_start": {
          const roleTurnId = (m as { roleTurnId?: string }).roleTurnId;
          const a = roleTurnId ? roleAssistant(turns, roleTurnId) : currentAssistant(turns);
          markActivityStart(a);
          a.blocks = applyTurnEvent(a, m).blocks;
          return { turns };
        }

        case "tool_update": {
          const roleTurnId = (m as { roleTurnId?: string }).roleTurnId;
          const a = roleTurnId ? roleAssistant(turns, roleTurnId) : currentAssistant(turns);
          a.blocks = applyTurnEvent(a, m).blocks;
          return { turns };
        }

        case "tool_end": {
          const roleTurnId = (m as { roleTurnId?: string }).roleTurnId;
          const a = roleTurnId ? roleAssistant(turns, roleTurnId) : currentAssistant(turns);
          const idx = a.blocks.findIndex((x) => x.kind === "tool" && x.id === m.toolCallId);
          a.blocks = applyTurnEvent(a, m).blocks;
          // The enclosing activity group must not hide a failure: mark it open
          // (an explicit user collapse later still wins, since this writes the
          // same override it reads).
          if (idx >= 0 && m.isError) {
            const containing = groupTurnBlocks(a.blocks).find(
              (g) => g.startIndex <= idx && idx < g.startIndex + g.blocks.length,
            );
            if (containing) a.groupState = { ...a.groupState, [containing.startIndex]: true };
          }
          // A resolved ask closes the pending card (add-user-questions): its
          // own tool result — answer, cancellation, or failure — is the card's
          // summary. This is also the first-wins convergence point for every
          // surface viewing the session.
          const pendingQ = state.pendingQuestion;
          const closesAsk =
            pendingQ !== null &&
            (m.toolCallId === pendingQ.toolCallId || m.name === "ask_user_question");
          return closesAsk ? { turns, pendingQuestion: null } : { turns };
        }

        case "skill_use": {
          const roleTurnId = (m as { roleTurnId?: string }).roleTurnId;
          const a = roleTurnId ? roleAssistant(turns, roleTurnId) : currentAssistant(turns);
          markActivityStart(a);
          a.blocks = applyTurnEvent(a, m).blocks;
          return { turns };
        }

        case "command_use": {
          // A command echo is the user-invoked action's whole feedback — it
          // renders outside activity groups and opens no activity clock.
          const roleTurnId = (m as { roleTurnId?: string }).roleTurnId;
          const a = roleTurnId ? roleAssistant(turns, roleTurnId) : currentAssistant(turns);
          a.blocks = applyTurnEvent(a, m).blocks;
          return { turns };
        }

        case "retry_scheduled": {
          // Transient model-request failure waiting in bounded backoff
          // (add-llm-retry-resilience): show "retrying (n/N)" on the open
          // turn. A later scheduled retry for the same chain overwrites; a
          // different chain replaces it (the prior one resolved or died).
          const roleTurnId = (m as { roleTurnId?: string }).roleTurnId;
          const a = roleTurnId ? roleAssistant(turns, roleTurnId) : currentAssistant(turns);
          a.retry = {
            retryId: m.retryId,
            provider: m.provider,
            retry: m.retry ?? 0,
            maxRetries: typeof m.maxRetries === "number" ? m.maxRetries : null,
            code: m.failure?.code ?? null,
            message: m.failure?.message ?? null,
            started: false,
          };
          return { turns };
        }

        case "retry_started": {
          const roleTurnId = (m as { roleTurnId?: string }).roleTurnId;
          const a = roleTurnId ? roleAssistant(turns, roleTurnId) : currentAssistant(turns);
          if (a.retry && m.retryId !== null && a.retry.retryId === m.retryId) {
            a.retry = { ...a.retry, retry: m.retry ?? a.retry.retry, started: true };
          }
          return { turns };
        }

        case "done": {
          const roleTurnId = (m as { roleTurnId?: string }).roleTurnId;
          const speaker = (m as { speaker?: TurnSpeaker }).speaker;
          const usageDetail = (m as { usageDetail?: TurnUsageDetail }).usageDetail;
          if (roleTurnId) {
            // Finalize the specific role turn
            const idx = turns.findIndex((t) => t.role === "assistant" && t.roleTurnId === roleTurnId);
            if (idx >= 0) {
              const tail = turns[idx] as AssistantTurnWithSendAt | undefined;
              if (tail && tail.streaming) {
                markActivityEnd(tail);
                turns[idx] = {
                  ...tail,
                  streaming: false,
                  retry: undefined,
                  connectionLost: undefined,
                  ...(m.usage ? { usage: m.usage } : {}),
                  ...(speaker ? { speaker } : {}),
                  ...(usageDetail ? { usageDetail } : {}),
                };
              }
            }
          } else {
            // Legacy path: finalize the tail streaming assistant
            const tail = turns[turns.length - 1];
            if (tail && tail.role === "assistant" && tail.streaming) {
              markActivityEnd(tail);
              turns[turns.length - 1] = {
                ...tail,
                streaming: false,
                retry: undefined,
                connectionLost: undefined,
                ...(m.usage ? { usage: m.usage } : {}),
              };
            }
          }
          // The dismissed run (if any) has ended; stop swallowing events.
          // Turn events carry no session id pre-targeted-delivery, so the
          // conservative cache rule applies: a `done` while viewing S
          // refreshes S's entry only — the completed turn is the final state
          // a later cached re-entry of S should render (perf-session-open).
          // An ask cannot outlive its turn (the tool call parks the loop), so
          // a `done` with a pending ask means it will never resolve — clear it.
          // isStreaming: true if ANY assistant turn is still streaming
          const anyStreaming = turns.some((t) => t.role === "assistant" && t.streaming);
          return state.currentSessionId && turns.length > 0
            ? {
                turns,
                isStreaming: anyStreaming,
                suppressed: false,
                pendingQuestion: null,
                sessionCache: cacheWrite(state.sessionCache, state.currentSessionId, turns),
                sessionWindowMeta: metaWrite(
                  state.sessionWindowMeta,
                  state.currentSessionId,
                  {
                    total: state.transcriptTotal,
                    hasMore: state.transcriptHasMore,
                    oldestSeq: state.transcriptOldestSeq,
                  },
                ),
              }
            : { turns, isStreaming: anyStreaming, suppressed: false, pendingQuestion: null };
        }

        case "error": {
          // The designed quota end (add-mp-demo-quota-end) is a terminal
          // state, not an error to toast: route the coded shapes into
          // demoExhausted so the owning view can render the end-state card.
          // The pending-config clear matches the generic branch below — a
          // rejected change never gets its confirming broadcast.
          if (m.code === "demo_limit" || m.code === "sandbox_limit") {
            return {
              demoExhausted: {
                shape: m.code === "demo_limit" ? "cell" : "connection",
                message: m.message,
              },
              pendingConfig: null,
            };
          }
          // A failed session switch (unknown id, dsh busy, ownership
          // refusal) reports as an error while the optimistic flip is still
          // unresolved. Restore the displaced view BEFORE the streaming-tail
          // path can attach the error to the rejected session's turn
          // (perf-session-open) — the toast carries the failure. Checked
          // first so a live tail in the displaced transcript cannot swallow
          // the rollback.
          if (state.pendingSession || state.pendingNewSession) {
            chatErrorSink(m.message);
            const b = state.sessionSwitchBackup;
            return {
              pendingConfig: null,
              pendingSession: null,
              pendingNewSession: false,
              sessionSwitchBackup: null,
              currentSessionId: b ? b.id : state.currentSessionId,
              turns: b ? b.turns : turns,
            };
          }
          // Role-scoped error (conversation-multi-agent-ux D6): if the error
          // carries roleTurnId, mark that specific role card as error.
          const roleTurnId = (m as { roleTurnId?: string }).roleTurnId;
          if (roleTurnId) {
            const idx = turns.findIndex((t) => t.role === "assistant" && t.roleTurnId === roleTurnId);
            if (idx >= 0) {
              const target = turns[idx] as AssistantTurnWithSendAt | undefined;
              if (target) {
                turns[idx] = {
                  ...target,
                  streaming: false,
                  retry: undefined,
                  connectionLost: undefined,
                  blocks: [
                    ...target.blocks,
                    { kind: "error", message: m.message, ...(m.connect ? { connect: m.connect } : {}) },
                  ],
                };
              }
            }
            const anyStreaming = turns.some((t) => t.role === "assistant" && t.streaming);
            return { turns, isStreaming: anyStreaming };
          }
          // An error with no run in flight (e.g. "Agent is still
          // initializing" broadcast during cold boot, or a rejected
          // concurrent prompt) must not fabricate an empty assistant turn —
          // surface it through the platform error sink instead. Errors
          // during a live run still attach to that turn (as a clone, so the
          // turn re-renders).
          const tail = turns[turns.length - 1];
          if (!tail || tail.role !== "assistant" || !tail.streaming) {
            chatErrorSink(m.message);
            // A rejected config change (bad path, agent busy) never sends its
            // confirming *_changed broadcast, so the pending control would hang forever.
            return { pendingConfig: null, configErrorSeq: state.configErrorSeq + 1 };
          }
          turns[turns.length - 1] = {
            ...tail,
            blocks: [
              ...tail.blocks,
              { kind: "error", message: m.message, ...(m.connect ? { connect: m.connect } : {}) },
            ],
          };
          return { turns };
        }

        case "current_model":
        case "model_changed":
          // `effort` is omitted on payloads that don't touch it; only overwrite
          // the level when the server actually reported one.
          return m.effort === undefined
            ? { currentModel: m.id, pendingConfig: null }
            : { currentModel: m.id, currentEffort: m.effort, pendingConfig: null };

        case "effort_changed":
          return { currentEffort: m.effort, pendingConfig: null };

        case "workspaces":
          return { currentWorkspace: m.current, workspaceRecents: m.recents };

        case "workspace_changed":
          return {
            currentWorkspace: m.path,
            // Server-side LRU order is authoritative, but keeping the head in
            // sync locally avoids a round-trip before the popover reopens.
            workspaceRecents: [m.path, ...state.workspaceRecents.filter((p) => p !== m.path)],
            pendingConfig: null,
          };

        case "models":
          return {
            models: m.models,
            // Live-control flags ride every models message; an absent field
            // (older server) keeps the previous picture rather than flipping
            // affordances off mid-session.
            ...(m.live ? { liveControl: m.live } : {}),
          };

        case "tool_gate":
          // Per-session gate sync (live-runtime-control): apply only to the
          // session this client views — a foreign session's toggle is that
          // viewer's chip state, not ours. The server pushes a session's
          // position right after its session_loaded, so ordering guarantees a
          // freshly loaded view gets its own value.
          if (m.server !== "websearch") return {};
          if (typeof m.sessionId === "string" && m.sessionId !== state.currentSessionId) return {};
          return { websearchEnabled: m.enabled };

        case "current_agent":
          return { currentAgent: m.id };

        case "agent_changed":
          return { currentAgent: m.id, pendingConfig: null };

        case "agents":
          return { agents: m.agents };

        case "catalog_changed":
          return { catalogVersion: state.catalogVersion + 1 };

        case "skills":
          return { skills: m.skills };

        case "presets":
          return { presets: m.presets, currentPreset: m.current };

        case "permissions":
          return { permissionOptions: m.options, currentPermission: m.current };

        case "current_permission":
          return { currentPermission: m.name };

        case "plugins":
          return { pluginBundles: m.bundles, pluginsAvailable: m.available };

        case "plugins_changed":
          return { pluginBundles: m.bundles, pluginsAvailable: true };

        case "todos":
          // Whole-list replacement, live write and rehydration push alike.
          // Counts come from the server so header rendering needs no recount.
          return { todos: m.todos, todoCounts: m.counts };

        case "input_request": {
          // 提卡（add-input-request-cards）：按 requestId 收下，与 agent_question
          // 的区别是它不挂回合——这张卡可以在回合结束后仍然待答。
          if (!m.request || m.request.state !== "pending") return {};
          return {
            pendingInputRequests: { ...state.pendingInputRequests, [m.request.requestId]: m.request },
          };
        }

        case "input_request_settled": {
          // 落终态：从「待答」投影里摘掉，同时把终态与所填的值记进 settled 投影。
          // 工具结果不是唯一来源（它可能在人填之前就返回了挂起中），卡片要能在
          // 之后凭这条事件显示真正的结局与答案。
          const prev = state.pendingInputRequests[m.requestId];
          const next = { ...state.pendingInputRequests };
          delete next[m.requestId];
          return {
            pendingInputRequests: next,
            settledInputRequests: {
              ...state.settledInputRequests,
              // toolCallId 从「摘走的那张卡」上带过来：工具还没返回时卡片手头没有
              // requestId，只能靠它认出「这张卡是我的终态」（2026-11-11 e2e 实测）。
              [m.requestId]: { state: m.state ?? "answered", values: m.values ?? null, toolCallId: prev?.toolCallId },
            },
          };
        }

        case "agent_question":
          // The runtime parked on ask_user_question (add-user-questions): hold
          // the ask for the interactive card + composer gate. Broadcast live
          // and re-pushed on reconnect/session sync — this one case covers
          // both, exactly like `todos`.
          return {
            pendingQuestion: {
              askId: m.askId,
              ...(m.toolCallId ? { toolCallId: m.toolCallId } : {}),
              questions: m.questions,
            },
          };

        case "answer_question_error":
          // A refused submission (no pending ask / foreign session). Nothing
          // local to fix — the card state already reflects the server's truth.
          return {};

        case "current_preset":
          return { currentPreset: m.id, pendingConfig: null };

        case "sessions": {
          // Delete invalidation (perf-session-open): a session that left the
          // list was deleted — its cached turns must not survive a re-click
          // of a stale row. The list is the same user-scoped payload the
          // sidebar groups, so every cache key is accountable to it.
          let sessionCache = state.sessionCache;
          let sessionWindowMeta = state.sessionWindowMeta;
          for (const id of state.sessionCache.keys()) {
            if (!m.sessions.some((s) => s.id === id)) {
              if (sessionCache === state.sessionCache) sessionCache = new Map(sessionCache);
              sessionCache.delete(id);
              if (sessionWindowMeta === state.sessionWindowMeta) {
                sessionWindowMeta = new Map(sessionWindowMeta);
              }
              sessionWindowMeta.delete(id);
            }
          }
          return {
            sessions: m.sessions,
            // A list broadcast is NOT a view switch while one is settling
            // (fix-cold-open-stuck-skeleton): `current` names the server's live
            // session, which during a cron round's refresh is often a session
            // this client is not viewing. Letting it write here flipped the
            // view out from under a pending switch, so the switch's own
            // `session_loaded` then failed the stale-load guard and the
            // skeleton never resolved.
            currentSessionId:
              state.pendingSession || state.pendingNewSession
                ? state.currentSessionId
                : (m.current ?? state.currentSessionId),
            sessionCache,
            sessionWindowMeta,
          };
        }

        case "session_changed":
          return { currentSessionId: m.id };

        case "session_renamed":
          return {
            sessions: state.sessions.map((s) => (s.id === m.id ? { ...s, title: m.title } : s)),
          };

        case "session_loaded": {
          const mapped = turnsFromMessages(m.messages);
          // Windowed transcript (polish-web-surfaces): a server that pages sends
          // the counts; an older server omits them (treat the list as complete).
          const transcript = {
            transcriptTotal: m.totalTurns ?? mapped.length,
            transcriptHasMore: m.hasMore ?? false,
            transcriptOldestSeq: firstSeq(m.messages),
          };
          // The new-session handshake resolves on structure, not id: the id
          // was minted server-side, and the load that carries it is empty and
          // for a session the client wasn't viewing.
          const isNewChatArrival =
            state.pendingNewSession && mapped.length === 0 && m.id !== state.currentSessionId;
          // Stale/foreign load guard (perf-session-open): on a client that
          // adopted the optimistic switch, `session_loaded` replaces the view
          // only when it names the session the client views (or completes an
          // armed +New). Everything else — a superseded switch racing a newer
          // one, another viewer's load of a session this client still
          // server-views — feeds the cache and leaves the view alone.
          // Pessimistic clients keep the legacy apply-everything contract.
          //
          // The comparison base is the SWITCH TARGET, not the current view id
          // (fix-cold-open-stuck-skeleton): an unrelated broadcast must not be
          // able to make this switch's own load look foreign. `isNewChatArrival`
          // is checked first — a new-session handshake resolves structurally,
          // and its minted id never equals the pending target.
          const switchTarget = state.pendingSession ?? state.currentSessionId;
          const applies = !state.optimisticSessions || isNewChatArrival || m.id === switchTarget;
          if (!applies) {
            return {
              sessionCache: cacheWrite(state.sessionCache, m.id, mapped),
              sessionWindowMeta: metaWrite(state.sessionWindowMeta, m.id, metaOf(m, m.messages)),
            };
          }
          // Reconnect resync (add-reconnect-resync): branch on the server's
          // running flag. A dismissed run resists the resync — the user
          // stopped this run, so its replay and live tail stay swallowed
          // until its own `done` (running is forced false for this view).
          const running = m.running === true && !state.suppressed;
          const replay = running && Array.isArray(m.turnEvents) && m.turnEvents.length > 0 ? m.turnEvents : null;
          // Buffer miss with a live local partial (the drop happened mid-run
          // and the server could not replay): the transcript lacks the
          // in-flight text, so replacing the view would visibly shrink it.
          // Keep the local open turn — its connectionLost marker now reads
          // "resumed, content may lag" — and let live events continue it.
          if (running && !replay) {
            const tail = state.turns[state.turns.length - 1];
            if (tail && tail.role === "assistant" && tail.streaming) {
              return {
                currentSessionId: m.id,
                isStreaming: true,
                ...transcript,
                todos: [],
                todoCounts: NO_TODOS,
                pendingQuestion: null,
                pendingInputRequests: keepPendingInput(state, m.id),
                settledInputRequests: keepSettledInput(state, m.id),
                pendingSession: null,
                pendingNewSession: isNewChatArrival ? false : state.pendingNewSession,
                sessionSwitchBackup: null,
                websearchEnabled: false,
                queuedTurn: m.queued ?? null,
              };
            }
          }
          // Base path — replay hit, a fresh switch onto a running session
          // (no local partial exists; live events open the turn), or the
          // turn is not running (today's full replace). While running, the
          // mapped view is NOT cached: it lacks the in-flight turn that the
          // replay/live stream is about to (re)build; `done` caches the
          // final state.
          return {
            currentSessionId: m.id,
            turns: mapped,
            isStreaming: running,
            suppressed: state.suppressed,
            ...transcript,
            // A plan belongs to its session: clear on load, then the server's
            // snapshot push (when the target session has one) repopulates it.
            todos: [],
            todoCounts: NO_TODOS,
            pendingQuestion: null,
            // 待答的输入请求属于会话：加载时清空，服务器的会话同步随即把
            // 目标会话的待答卡重新推回来（add-input-request-cards）。
            pendingInputRequests: keepPendingInput(state, m.id),
            settledInputRequests: keepSettledInput(state, m.id),
            pendingSession: null,
            // Only the structural new-chat arrival consumes the handshake —
            // an id-matched refresh must not disarm it while the real
            // new-session load is still in flight behind this one.
            pendingNewSession: isNewChatArrival ? false : state.pendingNewSession,
            sessionSwitchBackup: null,
            sessionCache: running ? state.sessionCache : cacheWrite(state.sessionCache, m.id, mapped),
            sessionWindowMeta: running
              ? state.sessionWindowMeta
              : metaWrite(state.sessionWindowMeta, m.id, metaOf(m, m.messages)),
            websearchEnabled: false,
            // A queued prompt is not history, so the transcript cannot carry
            // it — the load restores the pending bubble explicitly
            // (concurrent-chat-sessions D4). Absent/null clears it.
            queuedTurn: m.queued ?? null,
          };
        }

        case "session_page": {
          // An earlier page arrived (polish-web-surfaces): prepend it to the
          // loaded window of the session the client is viewing, and advance the
          // paging cursor. A page for another session is dropped — the client
          // only ever asked for its own view.
          if (m.id !== state.currentSessionId) return {};
          const page = turnsFromMessages(m.messages);
          return {
            turns: [...page, ...state.turns],
            transcriptHasMore: m.hasMore,
            transcriptOldestSeq: firstSeq(m.messages) ?? state.transcriptOldestSeq,
          };
        }

        case "user_bindings":
          return { userBindings: { model: m.model, mcp: m.mcp } };

        case "runtime_binding":
          return { runtimeBinding: { model: m.model, mcp: m.mcp }, runtimePending: null };

        case "runtime_binding_pending":
          return { runtimePending: { model: m.model, mcp: m.mcp } };

        // Non-chat channels. Ignored for now — the owning views/stores
        // subscribe to these themselves (e.g. useExtensionsStore.applyEvent
        // handles extensions_changed).
        case "cluster_bound":
          // Live binding: only the session the cluster attached to adopts the
          // chip (other clients keep their own state).
          return m.sessionId === state.currentSessionId
            ? { boundCluster: { clusterId: m.clusterId, clusterName: m.clusterName } }
            : {};

        case "cluster_terminated":
          // The bound cluster died — drop the chip and raise the fallback
          // notice the chat page turns into the built-in-agent switch.
          return state.boundCluster?.clusterId === m.clusterId
            ? { boundCluster: null, clusterTerminatedNotice: m.clusterName }
            : {};

        case "cluster_expiring":
          // Grace-period warning for the bound cluster — the chip carries the
          // deadline; any use before it keeps the cluster alive.
          return state.boundCluster?.clusterId === m.clusterId
            ? { boundCluster: { ...state.boundCluster, expiresAt: m.terminatesAt } }
            : {};

        case "cron_jobs":
        case "cron_status":
        case "cron_removed":
        case "cron_fired":
        case "cron_completed":
        case "cron_added":
        case "cron_paused":
        case "cron_resumed":
        case "cron_run_started":
        case "dashboard_update":
        case "dashboard_state":
        case "documents_status":
        case "extensions_changed":
          return {};

        default:
          // CRITICAL: never fall through returning undefined. Zustand treats a
          // non-object partial as a FULL state replacement, so an unhandled
          // message type would blank the whole store and crash every
          // subscriber on the next render ("Cannot read properties of
          // undefined"). Ignore unknown types instead.
          return {};
      }
      })();
      if (pre && out && typeof out === "object" && !("turns" in out)) return { ...out, turns };
      return out ?? {};
    });

    // Reconnect resync replay (add-reconnect-resync): the sync answer's
    // turnEvents rebuild the open turn through the SAME fold as the live
    // stream — every guard (suppression, session scoping) and every block
    // case applies unchanged. Runs after the session_loaded commit above,
    // so agent_start opens the fresh turn the replay then fills; streamed
    // text re-uses the delta batching.
    if (m.type === "session_loaded" && m.running === true && Array.isArray(m.turnEvents) && m.turnEvents.length > 0) {
      for (const ev of m.turnEvents) useChatStore.getState().apply(ev);
    }
  },

  addUserTurnOptimistic: (text) => {
    // Fold any buffered assistant deltas first so the optimistic user turn
    // lands after them in the transcript.
    set((state) => {
      const pre = flushIntoTurns(state);
      const turns = pre ? pre.turns : state.turns;
      return { turns: [...turns, { id: nextId(), role: "user", text, sentAt: Date.now() }] };
    });
  },

  // Optimistic local rename; the broadcast `session_renamed` event reconciles
  // every other open client (and ours, in case the server's value trims).
  renameSession: (id, title) =>
    set((state) => ({
      sessions: state.sessions.map((s) => (s.id === id ? { ...s, title } : s)),
    })),

  clearView: () => {
    discardDeltas();
    set((state) => ({
      turns: [],
      isStreaming: false,
      suppressed: state.suppressed || state.isStreaming,
      todos: [],
      todoCounts: NO_TODOS,
      pendingQuestion: null,
    }));
  },

  stopStreaming: () => {
    // dsh's wire protocol has no interrupt RPC (initialize / session/prompt /
    // shutdown only), so stop is local: close the turn where it stands, hand
    // the composer back, and swallow the run's remaining events until `done`.
    // The finalized turns carry the interrupted marker (add-reconnect-resync:
    // with socket drops no longer finalizing, the user's explicit stop is the
    // one honest source of that marker).
    set((state) => {
      discardDeltas();
      return {
        turns: snapshotTurns(state.turns),
        isStreaming: false,
        suppressed: true,
      };
    });
  },

  // Cancel a specific role turn by roleTurnId (conversation-multi-agent-ux D6):
  // finalizes that card locally as interrupted and emits cancel_role_turn to
  // the server via the send sink. Other role turns continue streaming.
  cancelRoleTurn: (roleTurnId: string) => {
    set((state) => {
      const idx = state.turns.findIndex((t) => t.role === "assistant" && t.roleTurnId === roleTurnId);
      if (idx < 0) return {};
      const target = state.turns[idx] as AssistantTurnWithSendAt | undefined;
      if (!target || !target.streaming) return {}; // already finalized
      const now = Date.now();
      const turns = state.turns.slice();
      turns[idx] = {
        ...target,
        streaming: false,
        interrupted: true,
        activityEndedAt: target.activityEndedAt ?? now,
        retry: undefined,
        connectionLost: undefined,
      };
      // Emit cancel_role_turn to server
      chatSendSink({ type: "cancel_role_turn", roleTurnId });
      // isStreaming true if any other assistant turn is still streaming
      const anyStreaming = turns.some((t) => t.role === "assistant" && t.streaming);
      return { turns, isStreaming: anyStreaming };
    });
  },

  toggleAllGroups: () =>
    set((state) => {
      // Flip all activity groups to the OPPOSITE of the majority state (if
      // any is closed, opening all reads as the natural intent). The inner
      // per-block collapse states are not touched — the shortcut drives the
      // master fold only.
      let anyClosed = false;
      const groupsByTurn = state.turns.map((t) => {
        if (t.role !== "assistant") return null;
        const gs = groupTurnBlocks(t.blocks);
        for (const g of gs) if (!isGroupOpen(t, g)) anyClosed = true;
        return gs;
      });
      const target = anyClosed;
      const turns = state.turns.map((t, i) => {
        const gs = groupsByTurn[i];
        if (t.role !== "assistant" || !gs || gs.length === 0) return t;
        const groupState = { ...t.groupState };
        for (const g of gs) groupState[g.startIndex] = target;
        return { ...t, groupState };
      });
      return { turns };
    }),

  toggleGroup: (turnId, startIndex) =>
    set((state) => ({
      turns: state.turns.map((t) => {
        if (t.id !== turnId || t.role !== "assistant") return t;
        const group = groupTurnBlocks(t.blocks).find((g) => g.startIndex === startIndex);
        if (!group) return t;
        return { ...t, groupState: { ...t.groupState, [startIndex]: !isGroupOpen(t, group) } };
      }),
    })),

  toggleBlock: (turnId, index) =>
    set((state) => ({
      turns: state.turns.map((t) => {
        if (t.id !== turnId || t.role !== "assistant") return t;
        return {
          ...t,
          blocks: t.blocks.map((b, i) => {
            if (i !== index) return b;
            if (b.kind === "text" || b.kind === "error") return b;
            return { ...b, open: !b.open };
          }),
        };
      }),
    })),
}));

// Dev/test seam: expose the store to the host environment's global (the web's
// window.__chatStore, gated to dev/e2e builds by the caller). Kept behind an
// injected exposer so this module stays environment-free.
export function setStoreExposer(expose: ((store: typeof useChatStore) => void) | null) {
  expose?.(useChatStore);
}
