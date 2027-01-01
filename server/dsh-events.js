// dsh → WS event-translation layer. The dsh runtime emits an append-only
// session event log as `session.event` notifications plus `session.status`
// lifecycle notifications; this maps them onto the frozen WS protocol the
// React frontend already speaks:
//   turn/start          → agent_start (isStreaming already set at dispatch)
//   platform/stream     → text / thinking / (error capture on finish error)
//                         (bridge-forwarded live assistant-stream frames —
//                         restore-assistant-stream-020: the 0.2.0 session
//                         format removed assistant/chunk from session.event)
//   assistant/message   → chat-history record (assistant turn persistence)
//                         + settled-text fallback when nothing streamed
//   tool/call           → tool_start
//   tool/result         → tool_end
//   turn/end (error)    → error
//   session.status idle → finishTurn (done + sessions refresh)
// dsh has no partial-tool-result event, so tool_update is unmapped. Unmapped
// notifications log at debug (DSH_DEBUG) and never drop the turn.

import { createReasoningLeakFilter, stripReasoningLeak } from "./reasoning-leak.js";
import * as chatHistory from "../chat-history.js";
import * as bindingNames from "../connector-bindings.js";
import * as trace from "./trace.js";
import { recordPackUsage, recordSubagentUsage, subagentUsageByParent } from "./usage-telemetry.js";
import { observeTurnTap } from "./observe-tap.js";
import { turnErrorHint, toolFailureHint } from "./connect-guidance.js";
import {
  parseToolSchemas,
  candidateToolNames,
} from "./tool-discovery.js";
import { parseToolResult } from "../lib/dsh-tool-result.js";
import {
  resolveParentIdentity,
  initChildEntry,
  accumulateChildUsage,
  childOutcome,
} from "../lib/subagent-metering.js";

export { parseToolResult };

// First visible assistant token after this wake (cut-cold-wake-latency C5):
// record once, on the first turn's first text (streamed delta or settled
// fallback). Missing wakeStart (isolated tests) leaves it unmeasured.
function markWakeFirstToken(ctx) {
  if (ctx.wakeFirstTokenMs != null || !Number.isFinite(ctx.wakeStart)) return;
  ctx.wakeFirstTokenMs = Date.now() - ctx.wakeStart;
  console.log(`[wake] first_token=${ctx.wakeFirstTokenMs}ms`);
}

// ── Unattended-ask resolution (fix-unattended-ask-parks-turn) ────────────────
// An ask is only answerable by a connection VIEWING its session. The web lane
// deliberately has no wait window, so an ask raised while nobody is viewing
// parks the turn until the budget soft stop kills it (measured 2026-11-14:
// eight cron-fired deputy turns, ~458s each, all `lastTool=ask_user_question`).
// The gate below resolves such an ask HOST-side after a grace window, with an
// explicit "nobody is here" answer — never a synthesized choice among the
// offered options (that would pass a platform guess off as the owner's pick).
const UNATTENDED_ASK_GRACE_DEFAULT_MS = 90_000;
const UNATTENDED_ANSWER_TEXT =
  "（无人值守）此刻没有人在看这个会话，这不是人类的回答。不要在本轮再调用 ask_user_question；" +
  "按现有事实与策略自行决定，并把未决问题写进本轮记忆，让主人事后能看到。";

// `0` disables the gate; a typo/negative keeps the default — an env-name
// mistake must never silently switch a safety gate off.
function unattendedAskGraceMs() {
  const raw = process.env.DSH_UNATTENDED_ASK_GRACE_MS;
  if (raw === undefined || raw === "") return UNATTENDED_ASK_GRACE_DEFAULT_MS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return UNATTENDED_ASK_GRACE_DEFAULT_MS;
  return n;
}

function clearUnattendedTimer(pending) {
  if (pending?.unattendedTimer) {
    clearTimeout(pending.unattendedTimer);
    pending.unattendedTimer = null;
  }
}

function scheduleUnattendedResolve(ctx, sid, pending) {
  const graceMs = unattendedAskGraceMs();
  if (graceMs <= 0) return;
  // Minimal/legacy contexts (unit-test fakes, desktop) have no viewer registry:
  // they keep today's behaviour rather than guessing nobody is there.
  if (typeof ctx.hasViewerFor !== "function") return;
  if (ctx.hasViewerFor(sid)) {
    // Log the suppression, not just the resolution: a console tab left open on
    // this session keeps `viewedSession` pointed at it for as long as the tab
    // lives, which disables this gate for every ask that arrives meanwhile —
    // the live 2026-11-15 shape where an unattended round still idled the full
    // child fallback (900 s) and neither path left a trace. The next ask must
    // be attributable: viewer-suppressed vs delivery-rejected are opposite
    // repairs (close the tab / fix the bridge), and only this line can tell.
    console.log(`[dsh] unattended-ask skipped: viewer attached session=${sid} askId=${pending.askId}`);
    return;
  }
  pending.unattendedTimer = setTimeout(() => {
    pending.unattendedTimer = null;
    const live = ctx.pendingQuestionBySession?.get(sid);
    // Answered, cancelled, or replaced by a newer ask — nothing to resolve.
    if (!live || live.askId !== pending.askId) return;
    // A viewer attached inside the window: the ask is answerable again.
    if (ctx.hasViewerFor(sid)) return;
    ctx.pendingQuestionBySession.delete(sid);
    const answers = (pending.questions ?? []).map((q) => ({
      id: q?.id,
      selected: [],
      custom: UNATTENDED_ANSWER_TEXT,
    }));
    console.log(`[dsh] unattended-ask resolved session=${sid} askId=${pending.askId} graceMs=${graceMs}`);
    Promise.resolve(
      ctx.dshBridge?.answerUserQuestion?.({ sessionId: sid, askId: pending.askId, answers }),
    )
      .then((receipt) => {
        // The child answers `{accepted:false}` for an askId it does not hold —
        // the silent shape of asking the wrong bridge. Untreated, the ask stays
        // parked until the child's own fallback timer and NOTHING logs why, so
        // the two failure modes (rejected delivery vs viewer-suppressed) are
        // indistinguishable after the fact. Name the rejection.
        if (receipt && receipt.accepted === false) {
          console.warn(`[dsh] unattended-ask NOT accepted session=${sid} askId=${pending.askId} reason=${receipt.reason ?? "unknown"}`);
        }
      })
      .catch((err) => console.error(`[dsh] unattended-ask answer failed: ${err?.message ?? err}`));
  }, graceMs);
  pending.unattendedTimer.unref?.();
}

// Normalize a `todo/write` snapshot for the wire: keep only `content`/`status`,
// drop entries with no content, coerce an unrecognized status to "pending", and
// count the three states once here so every client renders its header without
// recounting. Returns null when the payload is not a list at all — the caller
// then ignores the event, as the protocol requires (a plan is UI state, never
// worth failing a turn over).
function normalizePlan(raw) {
  if (!Array.isArray(raw)) return null;
  const todos = [];
  for (const item of raw) {
    const content = typeof item?.content === "string" ? item.content : "";
    // Whitespace-only content would render as an invisible row; drop it rather
    // than send the UI a row nobody can read.
    if (!content.trim()) continue;
    const status =
      item.status === "in_progress" || item.status === "completed" ? item.status : "pending";
    todos.push({ content, status });
  }
  const counts = { pending: 0, inProgress: 0, completed: 0 };
  for (const t of todos) {
    if (t.status === "pending") counts.pending += 1;
    else if (t.status === "in_progress") counts.inProgress += 1;
    else counts.completed += 1;
  }
  return { todos, counts };
}

// A 401 from a ref-carrying MCP endpoint means the stored credential for that
// ref is no longer accepted (expiry, revocation, restart). Mark it invalid —
// profile generation then treats it as absent — and ping the clients so the
// Store can prompt for a re-connect/re-paste (registry: registry-credentials;
// connector: connector-credentials, design D7). Dispatch is by ref name through
// the credential-refs table. dsh names MCP tools `mcp__<serverName>__<toolName>`
// (dsh-profile), so the failing tool identifies the server whose config to
// check for a credential ref.
// A definitive auth rejection — never the bare digits: tool output is
// arbitrary domain data, so "row 401", "$401" or "401(k)" says nothing about
// the credential. Require an HTTP/status/error context or an auth phrase.
const UNAUTHORIZED_RE =
  /\b(?:http(?:\s+status)?|status(?:\s+code)?|error(?:\s+code)?)\s*[:=]?\s*401\b|\b401\s+(?:unauthorized|unauthenticated)\b|\bunauthori[sz]ed\b|\bunauthenticated\b|\bauthentication (?:failed|required)\b|\binvalid[_ -]?(?:access[_ -]?)?token\b/i;

// The MCP content of a `tool/result` event, in either shape dsh has emitted:
//   wrapper — message.content[0] = { toolCallId, isError, content: [<mcp blocks>] }
//   flat    — message.content     = [<mcp blocks>], message.isError beside it
// Production dsh emits the flat form (704/704 events on a prod cell,
// 2026-10-22); the wrapper is what the unit fixtures carried and what every
// reader assumed — so live tool output, persisted results, the UNKNOWN_TOOL
// candidates and the tool-layer 401 staling were silently empty.
// The parser itself moved to lib/dsh-tool-result.js (fix-memory-capture-p0 D4)
// so agent-runner's L0 observations read through the exact same code; the
// re-export below keeps the historical import path (cron-runner, tests) stable.

export function markCredentialStaleOn401(ctx, toolName, resultText) {
  if (!toolName || !resultText || !UNAUTHORIZED_RE.test(resultText)) return;
  const serverName = /^mcp__(.+?)__/.exec(toolName)?.[1];
  if (!serverName) return;
  return Promise.all([
    import("../extension-store.js"),
    import("../credential-refs.js"),
    import("../mcp-preflight.js"),
    import("node:fs"),
    import("node:path"),
  ])
    .then(async ([extensionStore, credentialRefs, mcpPreflight, fs, nodePath]) => {
      // The failing server may be a DB record (market installs) or a baseline
      // mcp.json row (the connector row) — resolve the config from either.
      let config = extensionStore.getMcpServer(serverName)?.config;
      if (!config) {
        try {
          const mcpPath = nodePath.resolve(process.env.MCP_CONFIG_PATH || "mcp.json");
          config = JSON.parse(fs.readFileSync(mcpPath, "utf8")).mcpServers?.[serverName];
        } catch { /* no mcp.json / unreadable — nothing more to look up */ }
      }
      // A connector binding row is GENERATED per session (`connector:<slot>`),
      // never stored, so there is no record to look up: synthesize the config
      // from the name. The slot identifies exactly one binding even when two
      // packs declare the same key, so the 401 marks that row alone.
      if (!config && bindingNames.isBindingServerName(serverName)) {
        // Resolve the slot from the SAME definition that produced the name —
        // never by parsing it. The name is slug+hash inside the mcp-client
        // alphabet, so it is not reversible.
        const slot = bindingNames.slotForServerName(serverName, bindingNames.bindingSlotsForOwner(ctx.runtimeOwnerEmail));
        if (slot) config = { credentialRef: "connector-binding", slot };
      }
      const entry = credentialRefs.refFor(config);
      if (!entry) return;
      const owner = ctx.runtimeOwnerEmail;
      const invalidate = () => {
        // The registry ref is ONE token shared by every registry-origin server.
        // A tool-level 401 proves the failing server rejected it, not that the
        // token is dead: invalidating here would drop every OTHER server of the
        // ref (the preflight bug fixed in 73c694d5a, same incident class).
        // Invalidate only when every server recorded with the ref+slot was
        // auth-rejected too; no recorded group ⇒ stay conservative.
        const group = mcpPreflight.refAuthRejectedByAll(serverName);
        if (group !== true) {
          console.warn(
            `[${entry.refName}] 401 from MCP server "${serverName}" — credential left alone (${
              group === null ? "no preflight group recorded" : "other servers carrying it are not auth-rejected"
            })`,
          );
          return;
        }
        // false ⇒ already stale: the profile was re-applied then, so a run of
        // 401s costs exactly one re-apply.
        // `config` selects WHICH row of a per-row ref failed: a connector
        // binding row marks its own binding stale and nothing else.
        if (!entry.markInvalid(owner, config)) return;
        console.warn(
          `[${entry.refName}] 401 from MCP server "${serverName}" — credential for ${owner || "the machine owner"} marked invalid`,
        );
        ctx.broadcast?.({ type: entry.staleEvent });
        // The server cannot authenticate any more; drop it from the effective
        // profile now rather than leaving a call that fails every time. Groups
        // are the last-applied owner's, so the role filter is preserved.
        ctx
          .dshUpdateMcp?.(ctx.runtimeMcpOverlay ?? null, ctx.runtimeOwnerGroups ?? null, owner)
          ?.catch((e) => console.warn(`[${entry.refName}] profile update after stale mark failed: ${e.message}`));
        // The wanxing-caller ref is served by the 词元 account key (ciyuan-account-lane):
        // a stale account must also fall the cell's model lane back to the deployment seed.
        if (entry.refName === "wanxing-caller") {
          import("../dsh-profile.js")
            .then((m) => m.ensureCredentialsStore({ cellOwnerEmail: ctx.cellUserEmail || null }))
            .catch((e) => console.warn(`[ciyuan-account] credential store rewrite after stale mark failed: ${e.message}`));
        }
      };
        // Refresh-first for ID-token lines (add-line-credential-renewal D4): a
        // stored refresh token means the 401 may be plain expiry — one
        // server-side refresh recovers the NEXT round (this one is already
        // spent). Only rows without refresh capability, or with a rejected
        // refresh, fall through to invalidation.
      if (typeof entry.renewOn401 === "function") {
        let outcome = "no-refresh";
        try {
          outcome = await entry.renewOn401(owner, config);
        } catch {
          outcome = "failed";
        }
        if (outcome === "renewed") {
          console.log(
            `[${entry.refName}] 401 from MCP server "${serverName}" — renewed server-side for ${owner || "the machine owner"}; next round recovers`,
          );
          // Row re-stored with a fresh token; the Authorization diff inside
          // dshUpdateMcp delivers it (restart when idle, deferred mid-turn).
          ctx
            .dshUpdateMcp?.(ctx.runtimeMcpOverlay ?? null, ctx.runtimeOwnerGroups ?? null, owner)
            ?.catch((e) => console.warn(`[${entry.refName}] profile update after renewal failed: ${e.message}`));
          return;
        }
        if (outcome === "failed") return invalidate();
        // "no-refresh" → the row has no refresh token (legacy/manual paste):
        // the legacy invalidation path clears it, browser re-mints on visit.
      }
      invalidate();
    })
    .catch((e) => console.warn(`[credential-refs] stale detection failed: ${e.message}`));
}

// Zero-value accumulator for a turn's consumed-token detail (D3). Fields the
// runtime has not reported stay null — never 0, never a guess.
function newUsageDetail() {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    reasoningTokens: null,
    subagentTokens: null,
    steps: 0,
  };
}

// Turn attribution (conversation-multi-agent-ux D2). Both `done` and the
// history meta carry it; the client never guesses from its current selection.
// No preset context = no attribution (null → field omitted): "unknown" is not
// a speaker, it is a missing one, and the spec forbids fabricating a label.
function buildSpeaker(ctx) {
  const presetId = ctx.currentPreset;
  if (!presetId) return null;
  const model = ctx.runtimeModel?.id ?? ctx.session?.model?.id ?? null;
  const preset = ctx.presetRoster?.find?.((p) => p.id === presetId) ?? null;
  // Name comes from the roster; a miss falls back to the id (never invented).
  return { kind: "preset", id: presetId, name: preset?.name ?? presetId, model, harness: "dsh" };
}

export function attachDshEvents(ctx) {
  // The plan message for a session: the cached snapshot, or an explicit empty
  // list when the session has none. Sending the empty form (rather than
  // nothing) is what guarantees a client that just switched sessions can never
  // keep the previous session's plan on screen. Shared by the connect-time
  // syncs (ws.js) and the new-session/session-load paths (agent-session.js).
  ctx.planMessage = (sessionId) => {
    const plan = sessionId ? ctx.planBySession.get(sessionId) : null;
    return plan
      ? { type: "todos", todos: plan.todos, counts: plan.counts }
      : { type: "todos", todos: [], counts: { pending: 0, inProgress: 0, completed: 0 } };
  };

  // The pending-question message for a session, or null when none is pending
  // (add-user-questions). Unlike planMessage there is NO empty form: an absent
  // question pushes nothing — the client clears its card on session_loaded and
  // on the ask's own tool_end, so a null here never strands a stale card.
  ctx.questionMessage = (sessionId) => {
    const pending = sessionId ? ctx.pendingQuestionBySession.get(sessionId) : null;
    if (!pending) return null;
    return {
      type: "agent_question",
      askId: pending.askId,
      ...(pending.toolCallId ? { toolCallId: pending.toolCallId } : {}),
      questions: pending.questions,
    };
  };

  // Per-chat-session MCP server gates (live-runtime-control tools/set). The
  // child's gate is per-child state, so the host keeps the durable intent here
  // and re-asserts it to the bridge at every turn dispatch of an enabled
  // session (self-healing across child restarts; default needs no assertion —
  // the child composes gates closed).
  ctx.sessionToolGates = new Map(); // chatSessionId -> Map<server, boolean>
  ctx.setSessionToolGate = (sessionId, server, enabled) => {
    let byServer = ctx.sessionToolGates.get(sessionId);
    if (enabled) {
      if (!byServer) {
        byServer = new Map();
        ctx.sessionToolGates.set(sessionId, byServer);
      }
      byServer.set(server, true);
    } else if (byServer) {
      byServer.delete(server);
      if (byServer.size === 0) ctx.sessionToolGates.delete(sessionId);
    }
  };
  // The tool_gate sync message for a session's viewers — always sent (the
  // empty form is the default-closed state), so a client that just switched
  // sessions can never keep the previous session's toggle on screen. Mirrors
  // planMessage's contract.
  ctx.toolGateMessage = (sessionId) => ({
    type: "tool_gate",
    sessionId,
    server: "websearch",
    enabled: ctx.sessionToolGates.get(sessionId)?.get("websearch") === true,
  });

  // Mark one session's agent turn finished: reset its streaming flag, broadcast
  // `done` to that session's viewers, and refresh the sidebar list. Idempotent
  // per turn — it no-ops if that session has no open turn — so it is safe from
  // both the session-status idle handler and the prompt() catch. Per-session
  // (live-runtime-control D4): concurrent sessions each own their close.
  ctx.finishTurn = (outcome, sid = ctx.dshSessionId) => {
    const T = ctx.turnStateBySession.get(sid);
    if (!T?.isStreaming) return;
    T.isStreaming = false;
    // Usage telemetry (add-pack-usage-telemetry): one row per completed turn,
    // failure-isolated inside. Captured BEFORE the origin resets below; the
    // outcome falls back to the turn's own error flag when the caller (the
    // idle path) doesn't name one.
    // Delegated / input-request / fleet turns have no live web user on their
    // origin; attributing them to NULL makes COUNT(DISTINCT user_email) skip
    // them (fix-pack-usage-delegated-attribution). Fall back to the cell's
    // owner — one cell is one user, so that is their real attribution.
    recordPackUsage({
      userEmail: T.origin?.user ?? ctx.cellUserEmail ?? ctx.runtimeOwnerEmail ?? null,
      sessionId: T.origin?.sessionId ?? sid,
      agentId: ctx.currentAgentId ?? "local",
      outcome: outcome ?? (T.error ? "error" : "ok"),
      startedAt: T.startedAt,
    });
    // Platform-guaranteed turn capture (add-platform-guaranteed-capture): one
    // turn_outcome L0 observation per closed turn, fired beside the usage row
    // above with the same failure isolation — observeTurnTap never throws and
    // is never awaited, so the close below (done, buffer reset, sessions
    // refresh, idle kick) is byte-identical with the tap on or off
    // (CELL_MEMORY_OBSERVE_TAP=0 → zero requests). Read BEFORE the resets:
    // origin carries owner + session only (the prompt text is not kept), so
    // title falls back to the session id; body rebuilds the final text from
    // this turn's replay buffer (text deltas only — never tool output, never
    // raw events; observe-tap applies the truncation discipline). env stays
    // process.env by design: ctx carries the parsed config subset, not the
    // CELL_MEMORY_* keys.
    observeTurnTap({
      ownerEmail: T.origin?.user ?? null,
      lane: "chat",
      sessionId: sid,
      agentId: ctx.currentAgentId ?? "local",
      outcome: outcome ?? (T.error ? "error" : "ok"),
      durationMs: Number.isFinite(T.startedAt) ? Date.now() - T.startedAt : undefined,
      title: sid,
      body: (ctx.turnBufferFor?.(sid)?.events ?? [])
        .filter((e) => e?.type === "text" && typeof e.delta === "string")
        .map((e) => e.delta)
        .join(""),
    });
    // Attribution + usage detail (conversation-multi-agent-ux D2/D3). A
    // fan-out role turn stamps its own speaker on the turn state; otherwise
    // the shared preset names the answerer (absent when no preset context).
    const speaker = T.speaker ?? buildSpeaker(ctx);
    // Subagent tokens summary (D3): child rows land at each child's turn/end.
    // A turn that spawned none keeps subagentTokens null (not 0); the read is
    // failure-isolated so the close below stays byte-identical either way.
    if (T.usageDetail) {
      try {
        const children = subagentUsageByParent({ parentSessionId: sid, parentTurnId: T.currentTurnId });
        T.usageDetail.subagentTokens = children.length
          ? children.reduce((sum, c) => sum + (c.promptTokens ?? 0) + (c.completionTokens ?? 0), 0)
          : null;
      } catch (e) {
        console.warn(`[dsh] subagent usage rollup failed (turn close unaffected): ${e?.message || e}`);
      }
    }
    // `done` closes the turn for exactly the clients viewing the session it
    // ran in (add-session-ownership); a foreign viewer never saw the turn and
    // must not see its close either. The payload carries the turn's token
    // usage when the runtime reported one (chat-usage-display).
    // Additive: speaker + usageDetail (conversation-multi-agent-ux)
    ctx.sendToViewers(sid, {
      type: "done",
      ...(T.usage ? { usage: T.usage } : {}),
      ...(speaker ? { speaker } : {}),
      ...(T.usageDetail ? { usageDetail: T.usageDetail } : {}),
    });
    T.origin = null;
    T.usage = null;
    // The replay log is only for an in-flight turn (add-reconnect-resync) —
    // post-done the persisted transcript is the truth a sync serves.
    ctx.resetTurnBuffer?.(sid);
    ctx.turnStateBySession.delete(sid);
    void ctx.broadcastSessions();
    // A web turn just closed: the shared child is free for the next queued
    // prompt (concurrent-chat-sessions D1) — or for a roster restart the
    // catalog sync deferred under this turn. Synchronous dispatch — the queue
    // head reserves its turn before any await, so a racing prompt cannot slip
    // in alongside it.
    ctx.onRuntimeIdle?.();
  };

  // ── Subagent child-turn metering (runtime-profile-tiers-and-subagents D6) ──
  // A child session's turn lands its OWN row here, back-linked to the parent
  // turn. The parent turn's usage row never folds the child's tokens in: child
  // events are intercepted in the non-web-scoped drop branch before they reach
  // the parent's turn state. Attribution priority: the upstream descriptor
  // identity (not forgeable by the model) → the platform dispatch link → an
  // empty key with a warn. A child turn with no attribution still records its
  // row; losing the spend is worse than a missing link.
  ctx.subagentParentLinks ??= new Map();
  ctx.subagentChildren ??= new Map();

  // Dispatch-side registration (group-6 runner wiring): the platform stamps
  // the parent identity when it spawns the child, deterministically — never
  // asked of the model or the child session.
  ctx.linkSubagentChild = ({ childSid, parentSid = null, parentTurnId = null } = {}) => {
    if (!childSid) return;
    ctx.subagentParentLinks.set(childSid, { parentSessionId: parentSid, parentTurnId });
  };

  ctx.captureSubagentChildTurn = (childSid, notif) => {
    const ev = notif?.params?.event;
    const type = ev?.type;
    const data = ev?.data ?? {};
    const attribution = resolveParentIdentity({
      data,
      dispatchLink: ctx.subagentParentLinks.get(childSid) ?? null,
    });

    let entry = ctx.subagentChildren.get(childSid);
    if (type === "turn/start" || (!entry && type === "assistant/message")) {
      entry = initChildEntry({ data, attribution });
      ctx.subagentChildren.set(childSid, entry);
    }
    if (!entry) return;

    if (type === "assistant/message") accumulateChildUsage(entry, data);
    if (type === "turn/end") {
      entry.outcome = childOutcome(data);
      if (entry.source === "none" && !entry.parentSessionId && !entry.parentTurnId) {
        console.warn(`[dsh] subagent child turn ${childSid} closed with no parent attribution key; row written with empty key`);
      }
      recordSubagentUsage({
        childSessionId: childSid,
        parentSessionId: entry.parentSessionId,
        parentTurnId: entry.parentTurnId,
        agentId: ctx.currentAgentId ?? "local",
        outcome: entry.outcome,
        model: entry.model,
        attributionSource: entry.source,
        promptTokens: entry.usage.inputTokens,
        completionTokens: entry.usage.outputTokens,
        startedAt: entry.startedAt,
      });
      ctx.subagentChildren.delete(childSid);
    }
  };

  // Per-turn tool-roster projection for UNKNOWN_TOOL candidate recovery
  // (add-tool-discovery-layer). `request/header` carries the exact tool
  // schemas sent to the model this turn; we project them to the matcher's
  // metadata shape and DROP the raw header immediately — the full roster can
  // be very large and the host has no other use for it. Bot sessions have no
  // web transcript, so only the web path (this handler) needs it.
  let turnToolRecords = [];
  ctx.unknownToolCandidates = (attemptedName) => {
    try {
      return candidateToolNames(turnToolRecords, attemptedName);
    } catch {
      return [];
    }
  };

  ctx.handleDshEvent = (notif) => {
    const { method } = notif || {};
    // The 401 handler's async work (stale detection/renewal) is captured here
    // so this function can RETURN it — await-able for tests and any caller
    // that needs the chain settled. Callers that don't care ignore it.
    let pendingStale = null;
    // Session routing (design D2 + live-runtime-control D4). One dsh runtime
    // multiplexes the web chat, every bot chat, and subagent children:
    //   - a notification whose session has a registered collector → collector
    //     (bot chats; NEVER the WS broadcast path — that is what keeps bot
    //     turns out of the web transcript);
    //   - a session the WEB path drove (registered in webTurnSessions, or the
    //     session manager's current one) → the web machinery keyed by THAT
    //     sid, even when the manager has since moved on — concurrent web
    //     turns stay visible;
    //   - anything else (subagent children, unclaimed) → captured/dropped as
    //     before;
    //   - no sid (bridge lifecycle) → the manager's current session.
    const notifSid = notif?.params?.sessionId || null;
    const isWebScoped = !notifSid
      || notifSid === ctx.dshSessionId
      || ctx.webTurnSessions.has(notifSid);
    const webSid = isWebScoped ? (notifSid ?? ctx.dshSessionId) : null;
    // Trace tap first: record everything (raw), before the WS translation
    // switch drops unknown event types. Failure-isolated inside record().
    trace.record(notif, {
      sessionId: webSid ?? ctx.dshSessionId,
      turnId: (webSid && ctx.turnStateBySession.get(webSid)?.currentTurnId) ?? null,
    });

    if (method === "bridge.ready") {
      ctx.ready.dsh = true;
      // During initial boot the session shim is attached after the bridge starts;
      // the composition root performs the ready sync once that state exists.
      if (ctx.session) ctx.onDshReady?.();
      // A planned restart (MCP update, preset switch) keeps the queue; this is
      // the resume trigger. A lane that caused the restart holds a reservation
      // (turn-dispatch design D2), so the queue stays parked in that window.
      // The same hook applies a roster rewrite that landed while this child
      // was spawning (its sync had to skip the restart) BEFORE the first
      // prompt reaches the stale roster.
      ctx.onRuntimeIdle?.();
      return;
    }
    // Bridge lifecycle notifications have no session id and must abort a live
    // web turn when the child exits before it can emit session.status idle.
    if (method === "bridge.exit" || method === "_bridge_crash") {
      ctx.ready.dsh = false;
      // A dead child releases every pending ask (the provider rejects them
      // in-child); the host's pending cards must not outlive the runtime.
      for (const p of ctx.pendingQuestionBySession.values()) clearUnattendedTimer(p);
      ctx.pendingQuestionBySession.clear();
      // A restart kills any in-flight scheduled-task turn too: its collector
      // sits on a session that will never report idle, which would wedge the
      // cron engine's serialized queue for the full turn timeout.
      ctx.abortCronTurns?.("the agent runtime restarted mid-turn");
      // Per-session D4: every open web turn closes with the child, each to its
      // own viewers.
      for (const openSid of ctx.streamingSessions()) {
        ctx.sendToViewers(openSid, { type: "error", message: "Agent runtime exited unexpectedly" });
        ctx.finishTurn("error", openSid);
      }
      return;
    }

    if (notifSid && !isWebScoped) {
      // En-route capture (add-llm-retry-resilience): a subagent child session
      // has no collector, but its terminal turn/end reason is the ONLY place
      // the child's real failure (e.g. a gateway concurrency rejection) is
      // stated — the subagent tool maps it to a bare "subagent run failed".
      // Record it before the drop so the parent's tool_end can attach it as a
      // Diagnostic. Pruned by age: entries only need to outlive the seconds
      // between a child's death and its parent's tool result.
      // Subagent child metering (D6): capture the child's own turn/usage row
      // before the en-route error capture and drop path. Failure-isolated here
      // as well; the capture closure already warns on its own.
      try {
        ctx.captureSubagentChildTurn(notifSid, notif);
      } catch (e) {
        console.warn(`[dsh] subagent metering capture failed (child turn unaffected): ${e?.message || e}`);
      }
      if (
        method === "session.event" &&
        notif.params.event?.type === "turn/end" &&
        notif.params.event?.data?.reason?.kind === "error"
      ) {
        const err = notif.params.event.data.reason.error ?? {};
        ctx.childTurnErrors ??= new Map();
        ctx.childTurnErrors.set(notifSid, {
          message: typeof err.message === "string" ? err.message : null,
          code: typeof err.code === "string" ? err.code : null,
          ts: Date.now(),
        });
        const staleBefore = Date.now() - 15 * 60_000;
        for (const [k, v] of ctx.childTurnErrors) {
          if (v.ts < staleBefore) ctx.childTurnErrors.delete(k);
        }
      }
      const collector = ctx.sessionCollectors.get(notifSid);
      if (collector) {
        try { collector(notif); }
        catch (e) { console.error(`[dsh] session collector ${notifSid} failed: ${e.message}`); }
      } else if (method === "userQuestion/ask") {
        // An ask nobody claims has no answerer on this host: every bridge that
        // could answer it is keyed to a child we cannot name from here, so the
        // ask is dropped and the child parks until its own fallback. Silent
        // until now (DSH_DEBUG only), which is why the one post-fix 900 s park
        // (2026-11-15T02:59:45Z, cell 2b043ce) could not be attributed: this
        // shape and "the cancel was rejected" left no distinguishing line.
        console.warn(
          `[dsh] unattended-ask unclaimed: session=${notifSid} askId=${notif.params?.askId ?? "?"} — no collector, not web-scoped`,
        );
      } else if (process.env.DSH_DEBUG) {
        console.debug("[dsh] notification for unclaimed session:", notifSid, notif.method);
      }
      return;
    }
    const sid = webSid;
    const T = sid ? ctx.turnStateFor(sid) : null;
    const { params } = notif || {};
    // Live delta lane (restore-assistant-stream-020): the 0.2.0 session
    // format dropped assistant/chunk from session.event, so the bridge
    // forwards the runtime's assistant-stream frames on this dedicated
    // notification. Web-scoped frames map straight onto the viewer text/
    // thinking events; bot-lane sessions never reach here — their frames
    // were routed to the session collectors above (same source, their lane).
    if (method === "platform/stream") {
      const frame = params?.frame;
      if (sid && frame?.type === "start" && T) {
        // One attempt = one model request = one settled segment. The fallback
        // marker is per-SEGMENT: a new attempt resets it so a multi-step turn
        // where only some steps streamed still falls back each silent step.
        T.streamedText = false;
        // A fresh segment = a fresh reasoning filter (the streaming stripper
        // holds a partial tag across deltas — see reasoning-leak.js).
        T.reasoningFilter = null;
      }
      if (sid && frame?.type === "chunk" && frame.chunk) {
        const chunk = frame.chunk;
        if (chunk.type === "text-delta" && chunk.text) {
          // Reasoning-trace strip (fix-external-team-chat-lane B5): a model
          // that writes <thinking>…</thinking> INSIDE its visible text used
          // to hand the visitor the raw trace — the walkthrough caught exactly
          // that. The filter is per-segment and holds partial tags across
          // deltas, so a block split over several chunks never leaks.
          if (!T.reasoningFilter) T.reasoningFilter = createReasoningLeakFilter();
          const safe = T.reasoningFilter.push(chunk.text);
          if (!safe) return;
          T.streamedText = true;
          markWakeFirstToken(ctx);
          ctx.sendToViewers(sid, { type: "text", delta: safe });
        } else if (chunk.type === "reasoning-delta" && chunk.text) {
          T.streamedText = true;
          ctx.sendToViewers(sid, { type: "thinking", delta: chunk.text });
        } else if (chunk.type === "finish" && chunk.reason?.kind === "error") {
          // The LLM failure capture (formerly the chunk-lane finish branch):
          // broadcast rides the turn-completion signal, then session.status
          // idle → finishTurn → done.
          if (T) T.error = chunk.reason.failure?.message || "LLM request failed";
        }
      }
      return;
    }
    // A user-questions ask surfaced by the child's provider bridge
    // (add-user-questions, ADR-0012). The session routing above already sent
    // bot sessions to their collectors — reaching here means the WEB session
    // asked: hold the pending ask for reconnect syncs and hand it to every
    // viewer. The ask never enters the session log (the child emits it as a
    // dedicated notification, not a session event).
    if (method === "userQuestion/ask") {
      const askId = typeof params?.askId === "string" ? params.askId : null;
      const questions = Array.isArray(params?.questions) ? params.questions : [];
      if (!askId || questions.length === 0) {
        if (process.env.DSH_DEBUG) console.debug("[dsh] malformed userQuestion/ask; ignored");
        return;
      }
      // Anchor the card to this turn's ask_user_question tool call so the
      // client binds the interactive card to its transcript block. Tool calls
      // run serially within a turn, so the last call of that name is the ask.
      let toolCallId = null;
      for (const [callId, name] of T?.toolNames ?? []) {
        if (name === "ask_user_question") toolCallId = callId;
      }
      const pending = { askId, questions, toolCallId };
      ctx.pendingQuestionBySession.set(sid, pending);
      ctx.sendToViewers(sid, {
        type: "agent_question",
        askId,
        ...(toolCallId ? { toolCallId } : {}),
        questions,
      });
      // Unattended gate (fix-unattended-ask-parks-turn): a session nobody is
      // looking at cannot answer this ask, and the web lane has NO wait window
      // by design — without this the ask parks the turn until its budget soft
      // stop kills it (measured 2026-11-14: 8 cron-fired deputy turns burned
      // 458s each and failed). Resolve it host-side after a grace window.
      scheduleUnattendedResolve(ctx, sid, pending);
      return;
    }
    if (method === "session.status") {
      if (params?.status === "idle") ctx.finishTurn(undefined, sid);
      return;
    }
    if (method !== "session.event") {
      if (process.env.DSH_DEBUG)
        console.debug("[dsh] notification:", method, JSON.stringify(params)?.slice(0, 200));
      return;
    }
    const ev = params?.event;
    if (!ev) return;
    if (process.env.DSH_DEBUG) console.log("[dsh-debug] event:", ev.type, JSON.stringify(ev.data)?.slice(0, 600));
    switch (ev.type) {
      case "request/header": {
        // Project the CURRENT request's tool schemas into matcher records and
        // drop the raw header. This is the roster the model can actually call
        // this turn — the authoritative candidate source for unknown-tool
        // recovery. Malformed headers degrade to an empty roster (candidates
        // then fall back to "no suggestion", never to a wrong name).
        try {
          turnToolRecords = parseToolSchemas(ev.data?.header?.tools);
        } catch {
          turnToolRecords = [];
        }
        break;
      }
      case "llm/retry":
      case "llm/retry-started": {
        // Bounded model-request retry (add-llm-retry-resilience): transient
        // failure scheduled for retry / retry wait elapsed, attempt starting.
        // Forwarded as turn progress only — the durable history is untouched
        // (the event is non-surface by design; the retried request re-enters
        // as a fresh numbered turn the client never mistakes for content).
        if (ev.type === "llm/retry") {
          const failure = ev.data?.failure ?? {};
          // Per-event sid, never the global pointer (concurrent-chat-sessions
          // D6): a background session retrying must not paint a retry bar onto
          // whichever transcript happens to be on screen.
          ctx.sendToViewers(sid, {
            type: "retry_scheduled",
            retryId: ev.data?.retryId ?? null,
            provider: ev.data?.provider ?? null,
            mode: ev.data?.mode ?? "normal",
            retry: ev.data?.retry ?? null,
            ...(typeof ev.data?.maxRetries === "number" ? { maxRetries: ev.data.maxRetries } : {}),
            delayMs: ev.data?.delayMs ?? null,
            failure: {
              code: typeof failure.code === "string" ? failure.code : null,
              message: typeof failure.message === "string" ? failure.message : null,
            },
          });
        } else {
          ctx.sendToViewers(sid, {
            type: "retry_started",
            retryId: ev.data?.retryId ?? null,
            retry: ev.data?.retry ?? null,
          });
        }
        break;
      }
      case "turn/start":
        // One agent_start per turn (per-session D4). The streaming flag was
        // already set synchronously at prompt dispatch so a concurrent prompt
        // on the same session observes it; re-affirm here idempotently.
        T.isStreaming = true;
        T.error = null;
        T.usage = null;
        T.toolNames.clear();
        T.blocks = [];
        T.streamedText = false;
        // usageDetail is created lazily on the first reported step (D3): a turn
        // whose runtime reported no usage must NOT close with a zeroed detail
        // — "unreported" and "0 tokens" are different facts.
        T.usageDetail = null;
        // A fresh turn starts a fresh replay log (add-reconnect-resync) —
        // this agent_start below is the log's first event.
        ctx.resetTurnBuffer?.(sid);
        // The declared channel's scope: a `chart_bind` declaration may only
        // reach a chart captured during THIS turn.
        T.chartScopeSince = new Date().toISOString();
        ctx.sendToViewers(sid, { type: "agent_start" });
        break;
      // (assistant/chunk is gone: the 0.2.0 session format removed the event
      // type and the live stream moved to the bridge-forwarded platform/stream
      // lane handled above — restore-assistant-stream-020.)
      case "assistant/message": {
        // Mirror the assistant's final text into the SQLite project database
        // (on assistant/message), now WITH the turn's block structure — the
        // tool calls accumulated below survive reload instead of flattening
        // to prose. Records when text OR tool evidence exists.
        const blocks = ev.data?.message?.content;
        let text = "";
        if (Array.isArray(blocks)) {
          text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("");
        }
        // Token usage (chat-usage-display): dsh attaches the step's TokenUsage
        // to assistant/message (NOT to the raw finish chunk — the adapter
        // emits a separate `usage` chunk before finish). Keep the LAST step's
        // numbers: a multi-step turn reports one per model request, and the
        // final request's input is the honest live context size.
        // Also accumulate whole-turn usageDetail (conversation-multi-agent-ux D3):
        // sum input/output across steps; cacheRead/cacheWrite/reasoning from the
        // step that reports them (last non-null wins); steps increments per step.
        const stepUsage = ev.data?.usage;
        if (stepUsage && typeof stepUsage.inputTokens === "number") {
          T.usage = {
            inputTokens: stepUsage.inputTokens,
            outputTokens: typeof stepUsage.outputTokens === "number" ? stepUsage.outputTokens : 0,
          };
          // Accumulate usageDetail (created lazily: a usage step is proof a
          // turn ran even if turn/start was never observed on this session).
          if (!T.usageDetail) T.usageDetail = newUsageDetail();
          const detail = T.usageDetail;
          detail.inputTokens += stepUsage.inputTokens;
          detail.outputTokens += typeof stepUsage.outputTokens === "number" ? stepUsage.outputTokens : 0;
          // Cache/reasoning: the step that reports them (last non-null wins).
          if (typeof stepUsage.cacheReadTokens === "number") detail.cacheReadTokens = stepUsage.cacheReadTokens;
          if (typeof stepUsage.cacheWriteTokens === "number") detail.cacheWriteTokens = stepUsage.cacheWriteTokens;
          if (typeof stepUsage.reasoningTokens === "number") detail.reasoningTokens = stepUsage.reasoningTokens;
          detail.steps += 1;
        }
        const persistBlocks = [
          ...T.blocks,
          ...(text ? [{ kind: "text", text }] : []),
        ];
        // Settled-text fallback (restore-assistant-stream-020): when nothing
        // streamed this segment (no delta lane, or a non-streaming model
        // response), the settlement is the only text source — emit it exactly
        // once as a single full delta so the transcript never ends without
        // visible body text. Deltas already delivered → persistence only.
        if (text && sid && !T.streamedText) {
          // Same strip as the delta lane (B5): the settled text is a whole
          // body, so the one-shot stripper applies — a reasoning-only body
          // strips to empty and then falls back honestly instead of showing a
          // bare <thinking> wall.
          const clean = stripReasoningLeak(text);
          T.streamedText = true;
          markWakeFirstToken(ctx);
          ctx.sendToViewers(sid, {
            type: "text",
            delta: clean || "（本轮回答只含推理过程，没有可展示的正文。）",
          });
        }
        if (text || T.blocks.length) {
          // The assistant mirror attributes to the turn's origin session and
          // carries its origin user — stamp-once, so this only fills an
          // ownerless row (add-session-ownership).
          chatHistory.recordMessage(
            T.origin?.sessionId ?? sid,
            "assistant",
            text,
            persistBlocks,
            T.origin?.user ?? null
          );
        }
        break;
      }
      case "tool/call": {
        T.toolNames.set(ev.data.callId, ev.data.name);
        // Accumulate for persistence (result/state filled by tool/result).
        T.blocks.push({
          kind: "tool",
          id: ev.data.callId,
          name: ev.data.name,
          // dsh carries raw JSON string arguments; parse to match the WS contract.
          args: (() => { try { return JSON.parse(ev.data.arguments); } catch { return ev.data.arguments; } })(),
        });
        ctx.sendToViewers(sid, {
          type: "tool_start",
          toolCallId: ev.data.callId,
          name: ev.data.name,
          args: T.blocks[T.blocks.length - 1].args,
        });
        break;
      }
      case "tool/result": {
        const parsed = parseToolResult(ev);
        const callId = parsed.callId;
        const resultBlocks = parsed.resultBlocks;
        let resultText = parsed.resultText;
        const isError = parsed.isError;
        // UNKNOWN_TOOL recovery (add-tool-discovery-layer): a failed call gets
        // exact-name candidates from the CURRENT request roster, appended to
        // the result text BEFORE broadcast and persistence — the model reads
        // its next turn from the same text the user sees. No candidate is ever
        // executed here; the model must issue the next (exact) call itself.
        if (isError && resultText && ev.data?.error?.code === "UNKNOWN_TOOL") {
          const attempted =
            T.toolNames.get(callId) ?? /^Error: unknown tool "([^"]+)"/.exec(resultText)?.[1];
          if (attempted) {
            const candidates = ctx.unknownToolCandidates?.(attempted) || [];
            resultText = candidates.length
              ? `${resultText}\nExact effective-tool candidates:\n${candidates
                  .map((c) => `- ${c}`)
                  .join(
                    "\n",
                  )}\nRetry with one exact full name, or use tool_search to inspect the roster. No candidate was executed.`
              : `${resultText}\nNo similar effective tool exists. Use tool_search to list what IS available — do not guess another name. Nothing was executed.`;
            // Rewrite the wire text so model-visible transcript, WS event and
            // persistence all carry the same enriched guidance.
            const firstText = resultBlocks?.find?.((b) => b.type === "text");
            if (firstText) firstText.text = resultText;
          }
        }
        // Resilience contract visibility (add-llm-retry-resilience): the
        // subagent tool maps an error stop to the bare headline "subagent run
        // failed" — a child killed by a transient gateway rejection carries no
        // diagnostic of its own, leaving the user and the parent model with
        // nothing actionable. The child's turn/end reason was captured en route
        // (session routing above); append it as a Diagnostic line so the WS
        // event, the persisted block, and the parent's next-turn view all carry
        // the real cause. Already-diagnostic results and non-subagent failures
        // pass through untouched.
        if (
          isError &&
          resultText &&
          /^(?:Error:\s*)?subagent run failed\b/.test(resultText) &&
          !resultText.includes("Diagnostic:")
        ) {
          let latest = null;
          for (const v of ctx.childTurnErrors?.values() ?? []) {
            if (!latest || v.ts > latest.ts) latest = v;
          }
          if (latest && (latest.message || latest.code)) {
            resultText += `\nDiagnostic: ${latest.code ? `[${latest.code}] ` : ""}${latest.message ?? ""}`;
            const firstText = resultBlocks?.find?.((b) => b.type === "text");
            if (firstText) firstText.text = resultText;
          }
        }
        // Fill the accumulated persistence block for this call.
        const acc = T.blocks.find((b) => b.id === callId);
        if (acc) {
          acc.result = resultText;
          acc.state = isError ? "error" : "done";
        }
        // Credential-shaped tool failures carry the server's connect panel
        // (chat-connect-guidance) — additive, the result text stays as the
        // model and the transcript see it.
        const toolHint = isError ? toolFailureHint(T.toolNames.get(callId), resultText) : null;
        ctx.sendToViewers(sid, {
          type: "tool_end",
          toolCallId: callId,
          name: T.toolNames.get(callId) ?? undefined,
          result: resultText,
          isError,
          ...(toolHint ? { connect: toolHint } : {}),
        });
        // A resolved ask_user_question closes the pending card — answered,
        // cancelled, or failed, the tool result IS the card's summary
        // (add-user-questions). Every viewer converges on this tool_end.
        // Optional chaining: minimal/legacy contexts (e.g. unit-test fakes)
        // may predate the pending map — the ask path then no-ops.
        if (
          sid &&
          (T.toolNames.get(callId) === "ask_user_question" ||
            ctx.pendingQuestionBySession?.get(sid)?.toolCallId === callId)
        ) {
          clearUnattendedTimer(ctx.pendingQuestionBySession?.get(sid));
          ctx.pendingQuestionBySession?.delete(sid);
        }
        // Returned (not fire-and-forget): callers that need determinism — the
        // 401 chain's test — can await the stale-detection instead of polling
        // a starvation guard for 40s (fb9477e8 shard 4, 2026-12-11). The WS
        // path ignores the return value, so behavior is unchanged there.
        if (isError) pendingStale = markCredentialStaleOn401(ctx, T.toolNames.get(callId), resultText);
        break;
      }
      case "turn/end": {
        // An errored turn must never end silently. LLM failures are captured
        // earlier (assistant/chunk finish → dshTurnError) and replayed here;
        // other failures — e.g. the dsh session-log id collision after a child
        // restart — arrive ONLY on turn/end itself, and without this fallback
        // the client sees the turn end with no output and no explanation.
        const reason = ev.data?.reason;
        if (reason?.kind === "error") {
          const message = T.error || reason.error?.message || "The agent turn failed";
          // Credential-shaped failures carry a connect pointer (chat-connect-
          // guidance): additive field, the message text itself is untouched.
          const hint = turnErrorHint(message);
          ctx.sendToViewers(sid, { type: "error", message, ...(hint ? { connect: hint } : {}) });
        }
        T.error = null;
        break;
      }
      case "todo/write": {
        // The agent's plan — a WHOLE-LIST snapshot (dsh-tool-todo replaces the
        // list on every call; last write wins). Cached per dsh session for the
        // rehydration push and broadcast to every web client. Deliberately NOT
        // cleared on turn boundaries: the plan outlives the turn that wrote it,
        // and only a new/loaded session resets it (agent-session.js / ws.js).
        const plan = normalizePlan(ev.data?.todos);
        if (!plan) {
          if (process.env.DSH_DEBUG) console.debug("[dsh] todo/write without a todos list; ignored");
          break;
        }
        if (sid) {
          ctx.planBySession.set(sid, plan);
          // Scoped delivery (per-session D4): another session's plan must not
          // clobber the plan of whatever this client is viewing.
          ctx.sendToViewers(sid, { type: "todos", todos: plan.todos, counts: plan.counts });
        }
        break;
      }
      case "permission/preset": {
        // The session's permission preset changed (a live switch via the
        // strip, or the initial pin when a fresh session publishes). Keying on
        // the preset event — not the sandbox/approval knob events — because
        // the preset name is the user-facing truth; unmatched knob
        // combinations surface as `custom` on the roster read path instead.
        const preset = ev.data?.preset || null;
        if (preset && preset !== ctx.currentPermission) {
          ctx.currentPermission = preset;
          ctx.broadcast({ type: "current_permission", name: preset });
        }
        break;
      }
      default:
        if (process.env.DSH_DEBUG) console.debug("[dsh] unmapped event:", ev.type);
        break;
    }
    return pendingStale ?? undefined;
  };
}
