import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Menu, BarChart2 } from "lucide-react";
import { useChatStore } from "@platform/core";
import { Chat, ChatHeader, ChatHeaderKit, ChatWelcome, Composer, ConversationShell, ConversationUsageDetails, PendingLane, PlanPanel, WakeStrip } from "../components/chat-kit/index";
import { chatKitComponentsEnabled, chatKitEnabled } from "../lib/chat-kit-flag";
import { useBranding } from "../hooks/useAppConfig";
import { parseDomainEntry } from "../lib/domainEntry";
import { studioHref } from "../lib/studio-origin";
import { useRuntimeReady } from "../lib/runtime-ready";
import { MemoryRecallCard } from "../components/MemoryRecallCard";
import type { ClientMessage } from "@platform/core";
import { Button } from "../components/ui/button";

// Chat page: the empty state (ChatWelcome) and the in-session state
// (ChatHeader + Chat + Composer) are mutually exclusive — they never render
// together. The branch is keyed on `turns.length === 0` per design D1: the
// welcome is a "no turns" affordance, the header takes over once the user
// starts or resumes a conversation. `clearView` flips back to the welcome.
//
// The composer draft is owned HERE (not inside Composer) so it survives the
// welcome → in-session branch swap, and so ChatWelcome's suggested-prompt
// cards can prefill it: clicking a card fills the composer and focuses it —
// the user stays in control of what actually gets sent.
//
// Sessions are deep-linkable: /chat/:sessionId loads that session, and the
// URL follows the active session both ways (refresh and back keep context).
interface Props {
  send: (m: ClientMessage) => void;
  // Toggles the off-canvas nav drawer (below md, rendered by App).
  onToggleNav?: () => void;
}

export function ChatPage({ send, onToggleNav }: Props) {
  const { t } = useTranslation();
  const { brand } = useBranding();
  const { sessionId: urlSessionId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  // Embed mode (add-line-boards-and-action-gate): the copilot dock mounts this
  // page inside a same-origin iframe. It hides the sidebar/header chrome but
  // keeps the transcript, composer and action cards.
  const embedMode = searchParams.get("embed") === "copilot";
  // First-frame fallback only; the dock's postMessage supersedes it below.
  const urlBoardLine = searchParams.get("board") || null;
  // Deep-link intent (copilot-dock-focused-preset + simplify-chat-and-agents-ia):
  // the dock puts the line's focused assistant on the URL (embed), and the
  // pack-install guidance lands here the same way in NORMAL navigation
  // (`?preset=<agentId>`, optionally `?cluster=<clusterId>` to bind the whole
  // group). Captured once at mount: normal navigation consumes the params
  // after resolution (see below), and a live re-read would then strand or
  // re-trigger the switch — embed keeps the param on the URL by contract.
  const [deeplink] = useState(() => ({
    preset: searchParams.get("preset"),
    cluster: searchParams.get("cluster"),
    // The dock no longer auto-switches the cell runtime (it is the user's main
    // chat too). It offers the surface specialist as an explicit opt-in.
    specialist: searchParams.get("specialist"),
    specialistName: searchParams.get("specialistName"),
  }));
  // Domain entry (domain-demo-core-flow): the demo site hands us the domain id
  // and its one-line request. They ride the URL so the SSO redirect preserves
  // them; the guide renders before any generic onboarding.
  const domainEntry = parseDomainEntry(searchParams.toString());
  const domainParam = domainEntry.domain;
  const promptParam = domainEntry.prompt;
  const autoSend = domainEntry.autosend;
  // Trial handoff context (conversational-build-and-trial 3.5): the host page
  // declares it in the URL; it rides every prompt until the user clears it.
  const [entryCtx, setEntryCtx] = useState<string | null>(domainEntry.context);
  const presetAgent = deeplink.preset || null;
  // Opt-in specialist offered by the dock (embed): not switched until clicked.
  const [manualAgent, setManualAgent] = useState<string | null>(null);
  const specialistAgent = embedMode && !presetAgent ? deeplink.specialist || null : null;
  const specialistName = deeplink.specialistName || specialistAgent;
  // Cluster binding is the install-guidory story; the dock has none.
  const presetCluster = !embedMode ? deeplink.cluster || null : null;
  const currentAgent = useChatStore((s) => s.currentAgent);
  const currentPreset = useChatStore((s) => s.currentPreset);
  const configErrorSeq = useChatStore((s) => s.configErrorSeq);
  const agents = useChatStore((s) => s.agents);
  const currentSessionId = useChatStore((s) => s.currentSessionId);
  const status = useChatStore((s) => s.status);
  const [focusAttempt, setFocusAttempt] = useState(0);
  // The market tab's inspected pack, forwarded by the dock's postMessage
  // (add-facet-copilot D2). Same-origin only; a message from any other
  // origin is dropped. Read-only context: nothing here can act on the host.
  const [packCtx, setPackCtx] = useState<{ id: string; name: string; version: number } | null>(null);
  // Host page context from the dock (unify-copilot-workbench B1). The dock
  // knows what the USER is looking at — its own route, its line, the inspected
  // pack — and the embed cannot derive any of that from its own URL (which is
  // just /chat?embed=copilot). This state is the single source for BOTH the
  // context bar below and the `context` field on every outgoing prompt, so the
  // two can never disagree. A `copilot_context` message REPLACES it (the dock
  // re-sends on every open / line change), matching what the host shows.
  const [hostCtx, setHostCtx] = useState<{
    board?: string;
    page?: string;
    viewSummary?: string;
    selection?: string;
  } | null>(null);
  useEffect(() => {
    if (!embedMode) return;
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      if (e.data?.type === "copilot_pack") setPackCtx(e.data.pack ?? null);
      // The host closed the dock: drop the opt-in target so the next render is
      // the neutral state (a stale focusSent would otherwise show "switching…"
      // forever after the close-time restore).
      if (e.data?.type === "copilot_clear_focus") {
        setManualAgent(null);
        setFocusSent(null);
      }
      // The host asked for a first turn (empty-state build entries). Prefill,
      // never auto-send — the same rule as every other trial handoff.
      if (e.data?.type === "copilot_prefill") {
        const text = typeof e.data.text === "string" ? e.data.text : "";
        if (text) prefillRef.current(text);
      }
      if (e.data?.type === "copilot_context") {
        const d = e.data ?? {};
        const next = {
          board: typeof d.board === "string" && d.board ? d.board : undefined,
          page: typeof d.page === "string" && d.page ? d.page : undefined,
          viewSummary: typeof d.viewSummary === "string" && d.viewSummary ? d.viewSummary : undefined,
          selection: typeof d.selection === "string" && d.selection ? d.selection : undefined,
        };
        setHostCtx(next.board || next.page || next.selection ? next : null);
      }
    };
    window.addEventListener("message", onMessage);
    // Announce that the listener is live, so the host can deliver context that
    // cannot be "too early" — its own first send races this registration
    // (2026-11-20: page/view were dropped on the first delivery and nothing
    // re-sent them, while `board` survived via the iframe URL).
    if (window.parent !== window) {
      window.parent.postMessage({ type: "copilot-context-hello" }, window.location.origin);
    }
    return () => window.removeEventListener("message", onMessage);
  }, [embedMode]);
  // The board the host reports wins; the URL's `board` param is the first-frame
  // fallback (it is what the dock put on the iframe URL before any message).
  const boardLine = hostCtx?.board ?? urlBoardLine;
  // What rides every prompt in embed mode. `line` is 壹座 itself — the embed
  // only ever runs inside 壹座, so there is nothing to infer.
  // packCtx folds into the SAME selection slot rather than adding a field: the
  // wire contract has one "what is the user looking at" field, and two keys
  // meaning the same thing is how the surface drifts. Cleared pack (market tab
  // toggled off) falls back to whatever the dock reported.
  const selection = packCtx
    ? `功能包 ${packCtx.name} v${packCtx.version}`
    : hostCtx?.selection;
  const promptHostContext = embedMode
    ? {
        line: "壹座",
        page: hostCtx?.page,
        board: hostCtx?.board ?? urlBoardLine ?? undefined,
        viewSummary: hostCtx?.viewSummary,
        selection,
      }
    : entryCtx
      ? { line: t("chat.trialContextLine", { defaultValue: "试用来源" }), page: entryCtx }
      : null;
  const hostContextRef = useRef(promptHostContext);
  hostContextRef.current = promptHostContext;
  // Every prompt leaving this page carries the current host context (B1). One
  // wrapper instead of threading context through Composer / ChatWelcome / Chat
  // — those components also send non-prompt messages, which pass through
  // unchanged. A regeneration re-sends through the same path, so it keeps the
  // context the user is still looking at.
  const sendWithContext = useCallback(
    (m: ClientMessage) => {
      if (m.type === "prompt" && hostContextRef.current) {
        const ctx = hostContextRef.current;
        const hasAny = Object.values(ctx).some((v) => typeof v === "string" && v);
        if (hasAny) return send({ ...m, context: ctx as never });
      }
      return send(m);
    },
    [send],
  );
  // The attempt the switch was sent for, and the refusal count seen then: a
  // refusal is "the count moved since", never "pendingConfig went back to
  // null" (the connect burst clears that too).
  const [focusSent, setFocusSent] = useState<{ attempt: number; errorSeq: number } | null>(null);
  // A cluster deep link prefers the roster's declared lead over the URL's
  // agent (the lead is authoritative once the roster lands); the switch and
  // the bind both key on the roster group, so an unresolvable cluster
  // degrades to the plain agent switch.
  const clusterGroup = presetCluster ? agents.filter((a) => a.clusterId === presetCluster) : [];
  const clusterLead = clusterGroup.find((a) => a.isDefaultAgent) ?? clusterGroup[0] ?? null;
  const focusTarget = clusterLead?.id ?? manualAgent ?? presetAgent;
  // Honest degradation (spec: web-chat-ui, 非 embed 导航的预设深链): with the
  // runtime live and the roster loaded, a target nothing carries is "this
  // assistant is gone" — say so and never send the switch. Embed (the dock)
  // is exempt: its URL contract already guarantees no preset when the line
  // has no installed assistant, and its e2e drives the send before the roster
  // lands, so the dock keeps the pre-existing behavior byte-for-byte.
  const focusMissing =
    !embedMode &&
    !!focusTarget &&
    status === "connected" &&
    currentPreset !== null &&
    agents.length > 0 &&
    !agents.some((a) => a.id === focusTarget);
  // Length-and-pending subscription: this page branches on emptiness —
  // subscribing to the whole turns array would re-render it per streamed
  // token. An optimistic session switch clears turns the instant the request
  // leaves (perf-session-open), and that pending view belongs to the
  // transcript's skeleton, not the welcome.
  const isEmpty = useChatStore((s) => s.turns.length === 0 && s.pendingSession === null);
  // The welcome branch does not mount <Chat>, so the optimistic lane is rendered
  // here as well — the FIRST message (the coldest, most common one) must show
  // its bubble and the wake state too.
  const pendingPrompts = useChatStore((s) => s.pendingPrompts);
  const awaitingRuntimeSince = useChatStore((s) => s.awaitingRuntimeSince);
  // Server-side readiness (not mere socket state) gates flushing and sending.
  // A config switch (preset/model/agent) restarts the child AFTER /api/ready
  // first reads true; flushing into that window reproduces the
  // "still initializing" loop. pendingConfig is the client's own marker that a
  // switch is in flight, so both the flush and the retry loop wait for it, and
  // the readiness hook re-arms whenever it changes.
  const pendingConfig = useChatStore((s) => s.pendingConfig);
  const runtimeReady = useRuntimeReady(status, pendingConfig);

  // Send the focus switch once per attempt, only when the runtime is known to
  // be on another agent: switching to the current agent returns without an
  // agent_changed broadcast, which would leave pendingConfig stuck. Waiting
  // for currentPreset means the connect burst is over and the runtime is
  // live — a switch sent mid-boot would be refused.
  useEffect(() => {
    if (!focusTarget || focusMissing) return;
    if (status !== "connected" || currentAgent === null || currentPreset === null) return;
    if (currentAgent === focusTarget || focusSent?.attempt === focusAttempt) return;
    setFocusSent({ attempt: focusAttempt, errorSeq: configErrorSeq });
    useChatStore.getState().setPendingConfig("agent");
    send({ type: "set_agent", id: focusTarget });
  }, [focusTarget, focusMissing, status, currentAgent, currentPreset, focusAttempt, focusSent, configErrorSeq, send]);
  const focused = !!focusTarget && currentAgent === focusTarget;
  const focusRejected =
    !!focusTarget && !focused && focusSent?.attempt === focusAttempt && configErrorSeq > focusSent.errorSeq;
  const focusedName = agents.find((a) => a.id === focusTarget)?.name ?? focusTarget;

  // The dock needs to know whether its focus request actually landed: it must
  // restore the main agent on close only when it really changed it. A rejected
  // switch must not leave the host thinking it injected a persona.
  useEffect(() => {
    if (!embedMode || window.parent === window) return;
    const state = !focusTarget ? "none" : focused ? "focused" : focusRejected ? "rejected" : "pending";
    window.parent.postMessage(
      { type: "copilot_focus", state, agentId: focusTarget, agentName: focusedName },
      window.location.origin,
    );
  }, [embedMode, focusTarget, focused, focusRejected, focusedName]);

  // Cluster bind (install guidance, 整组载入): the dynamic-cluster contract
  // binds to a session, and a deep link usually lands on the welcome state —
  // no session yet. So the bind waits for one (the first send creates it),
  // fires exactly once per page load, and a failed POST re-arms so a retry
  // is possible instead of a silent no-bind.
  const clusterBoundRef = useRef(false);
  useEffect(() => {
    if (!presetCluster || clusterBoundRef.current || clusterGroup.length === 0) return;
    if (!currentSessionId) return;
    clusterBoundRef.current = true;
    fetch("/api/clusters/dynamic", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: clusterGroup[0]?.clusterName || presetCluster,
        agents: clusterGroup.map((a) => ({ packId: a.packId, agentId: a.id })),
        bindToSession: true,
        sessionId: currentSessionId,
      }),
    }).catch(() => {
      clusterBoundRef.current = false;
    });
  }, [presetCluster, clusterGroup, currentSessionId]);

  // One-time URL consumption (normal navigation only): once the deep link is
  // resolved — switched, or definitively failed (missing / rejected) — the
  // params leave the address bar so a refresh cannot re-fire the switch. The
  // dock (embed) keeps its param by contract; replaceState is cosmetic to
  // React Router, which is exactly why the intent lives in `deeplink` state.
  const consumedUrlRef = useRef(false);
  useEffect(() => {
    if (embedMode || !deeplink.preset || consumedUrlRef.current) return;
    if (focused || focusMissing || focusRejected) {
      consumedUrlRef.current = true;
      const url = new URL(window.location.href);
      url.searchParams.delete("preset");
      url.searchParams.delete("cluster");
      window.history.replaceState({}, "", url.toString());
    }
  }, [embedMode, deeplink.preset, focused, focusMissing, focusRejected]);

  const [draft, setDraft] = useState("");
  const [focusTick, setFocusTick] = useState(0);
  const [usageDetailsOpen, setUsageDetailsOpen] = useState(false);
  const prefillComposer = (text: string) => {
    setDraft(text);
    setFocusTick((n) => n + 1);
  };
  // The message listener above predates the composer; it reaches the setter
  // through this ref so its effect never has to resubscribe.
  const prefillRef = useRef(prefillComposer);
  prefillRef.current = prefillComposer;

  // Domain prompt: prefill once, and auto-send once when the socket is ready
  // and the demo site asked for it. The ref prevents a reconnect from sending
  // the same prompt twice.
  const autoSentRef = useRef(false);
  // prefillComposer is a stable composer-store setter; re-running on its identity
  // would re-prefill every render. (Was an eslint-disable comment — this repo
  // lints with Biome, so that line did nothing and the rule fired.)
  // biome-ignore lint/correctness/useExhaustiveDependencies: promptParam is the trigger; prefillComposer is a stable setter and must not retrigger.
  useEffect(() => {
    if (promptParam) prefillComposer(promptParam);
  }, [promptParam]);
  useEffect(() => {
    if (!autoSend || !promptParam || autoSentRef.current) return;
    if (status !== "connected") return;
    autoSentRef.current = true;
    useChatStore.getState().submitPrompt(promptParam, true);
    sendWithContext({ type: "prompt", text: promptParam });
  }, [autoSend, promptParam, sendWithContext, status]);

  // Queued prompts leave the moment the socket comes up (copilot-wake-latency
  // D3): typing while a waking cell is still starting must not lose the text.
  useEffect(() => {
    // Flush only when the runtime has actually answered its connect burst —
    // a bare socket-up is not readiness: the cell may still be starting dsh and
    // a prompt sent then comes back as a failure (observed live on a cold pod).
    if (status !== "connected" || !runtimeReady || pendingConfig !== null) return;
    const texts = useChatStore.getState().flushQueuedPrompts();
    for (const text of texts) sendWithContext({ type: "prompt", text });
  }, [status, runtimeReady, pendingConfig, sendWithContext]);
  // A prompt put back in the queue (the runtime answered "still initializing"
  // mid-boot) retries as soon as the runtime is ready — the user never has to
  // press anything twice.
  useEffect(() => {
    if (!runtimeReady || pendingConfig !== null) return;
    const timer = setInterval(() => {
      if (!useChatStore.getState().pendingPrompts.some((p) => p.state === "queued")) return;
      const texts = useChatStore.getState().flushQueuedPrompts();
      for (const text of texts) sendWithContext({ type: "prompt", text });
    }, 1500);
    return () => clearInterval(timer);
  }, [runtimeReady, pendingConfig, sendWithContext]);
  // A queued prompt that never gets a socket expires visibly, not silently.
  useEffect(() => {
    const QUERY_TTL_MS = 10 * 60_000;
    const timer = setInterval(() => useChatStore.getState().expireQueuedPrompts(Date.now(), QUERY_TTL_MS), 30_000);
    return () => clearInterval(timer);
  }, []);

  // A domain entry should start from the standard tool surface, not whatever
  // focused pack the browser last used: the guide's request needs the domain's
  // MCP tools. Switch once; the user can pick another expert afterwards.
  const domainSwitchedRef = useRef(false);
  useEffect(() => {
    if (!domainParam || domainSwitchedRef.current) return;
    if (!currentAgent || currentAgent === "local") return;
    domainSwitchedRef.current = true;
    send({ type: "set_agent", id: "local" });
  }, [domainParam, currentAgent, send]);

  // Cross-page handoff in: a page that parked a draft (library "Start
  // conversation") navigates here with the WS store carrying it. Consume
  // exactly once — read + clear — so a stale draft can never leak into a later
  // visit. Subscribed (not mount-time only) because a queued prompt's cancel
  // also parks its text here (concurrent-chat-sessions), and that happens while
  // this page is already mounted.
  const parkedDraft = useChatStore((s) => s.composerDraft);
  useEffect(() => {
    if (!parkedDraft) return;
    useChatStore.getState().setComposerDraft(null);
    setDraft(parkedDraft);
    setFocusTick((n) => n + 1);
  }, [parkedDraft]);

  // New-session auto-focus (chat-input-focus spec): a session this client just
  // created — New chat button or /new, every entry funnels through the
  // server's startNewSession — arrives as a `created`-marked session_loaded,
  // which the WS hook re-dispatches as a window event. Bumping focusTick rides
  // the same seam as the prefills above (and survives the empty↔transcript
  // composer remount the fresh view causes).
  useEffect(() => {
    const onCreated = () => setFocusTick((n) => n + 1);
    window.addEventListener("session_created", onCreated);
    return () => window.removeEventListener("session_created", onCreated);
  }, []);

  // Opener memory card (add-memory-visible-ux): a session open carrying the
  // owner-root digest arrives as a `memory_recall` WS message, re-broadcast
  // by the WS hook as a window event. Held page-locally (the chat store's
  // shape stays untouched) and tagged with its session: the render gates
  // below key on the CURRENT session, and this cleanup drops a stale block
  // the moment a switch lands — the same contract session_loaded applies to
  // the transcript view. A session opened without an echo (old session,
  // empty digest, kill switch) never sets this, so nothing renders.
  const [recall, setRecall] = useState<{ sessionId: string; block: string } | null>(null);
  useEffect(() => {
    const onRecall = (e: Event) => {
      const d = (e as CustomEvent<{ sessionId?: string; block?: string }>).detail;
      if (!d?.sessionId || !d.block?.trim()) return;
      setRecall({ sessionId: d.sessionId, block: d.block });
    };
    window.addEventListener("memory_recall", onRecall);
    return () => window.removeEventListener("memory_recall", onRecall);
  }, []);
  useEffect(() => {
    setRecall((r) => (r && r.sessionId !== currentSessionId ? null : r));
  }, [currentSessionId]);

  // Cluster termination fallback (dynamic-cluster-composer spec): when the
  // cluster bound to this session is terminated, the session falls back to the
  // built-in agent. The banner below carries the notice; the store clears the
  // chip itself (chat-store's cluster_terminated case).
  const clusterTerminatedNotice = useChatStore((s) => s.clusterTerminatedNotice);
  const clearClusterTerminatedNotice = useChatStore((s) => s.clearClusterTerminatedNotice);
  useEffect(() => {
    if (!clusterTerminatedNotice) return;
    send({ type: "set_agent", id: "local" });
  }, [clusterTerminatedNotice, send]);

  // First-run surfaces now live inside the welcome state and are driven by the
  // server stage (first-run-onboarding); ChatPage no longer opens a tour from a
  // browser-local marker. The help-center replay event is handled by ChatWelcome.

  // Deep link in: a session id in the URL that isn't current loads it. The URL
  // changes ONLY through user navigation (sidebar rows / new chat navigate
  // explicitly; refresh keeps its place) — a reactive URL-follows-session
  // effect here would race this one and ping-pong switch_session between the
  // stale URL and the fresh session id.
  //
  // The serviced-url ref is what kills the ping-pong (perf-session-open): the
  // optimistic flip moves `currentSessionId` synchronously while the router
  // param lags a render, so an effect keyed on their (dis)agreement "corrects"
  // a just-clicked switch back toward the stale URL. Service each URL change
  // exactly once; a restore after a failed switch intentionally does not
  // re-arm (the row re-click is the retry). A URL seen while the socket is
  // still connecting is NOT serviced — the send would be lost and the ref
  // would suppress the retry — so it waits for `status` to arm the effect.
  const servicedUrlRef = useRef<string | null | undefined>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `status` is a deliberate trigger — a URL first seen while connecting must re-arm once the socket opens (the send would have been dropped)
  useEffect(() => {
    if (urlSessionId === servicedUrlRef.current) return;
    if (urlSessionId && urlSessionId !== currentSessionId) {
      if (useChatStore.getState().status !== "connected") return;
      servicedUrlRef.current = urlSessionId;
      send({ type: "switch_session", id: urlSessionId });
      return;
    }
    servicedUrlRef.current = urlSessionId;
  }, [urlSessionId, currentSessionId, status, send]);

  const shellEnabled = chatKitEnabled();
  // Render-component switch (§1.2, default off): the store-bound header stays
  // the default; turning it on routes the same slot through the published kit.
  const kitComponents = chatKitComponentsEnabled();
  // Dock chrome (context bar) lives in the shell when the kit is on; the old
  // path keeps it above the two-column body (3.2 switch, default off).
  const copilotContextBar =
    embedMode && (boardLine || presetAgent || packCtx) ? (
      <div
        data-testid="copilot-context-bar"
        className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-muted px-3 py-1.5 text-xs text-muted-foreground"
      >
        {boardLine && (
          <span data-testid="copilot-context-board">
            {t("copilot.context", { defaultValue: "正在看" })}: {boardLine}
          </span>
        )}
        {packCtx && (
          <span data-testid="copilot-context-pack">
            {t("copilot.pack")}: {packCtx.name} v{packCtx.version}
          </span>
        )}
        {focusTarget ? (
          focused ? (
            <span data-testid="copilot-focus" data-state="focused">
              {t("copilot.focused", { defaultValue: "聚焦预设" })}: {focusedName}
            </span>
          ) : focusRejected ? (
            <span data-testid="copilot-focus" data-state="rejected" className="inline-flex items-center gap-1">
              {t("copilot.focusRejected", { defaultValue: "主对话正在回答，暂未聚焦" })}
              <Button variant="bare"
                type="button"
                data-testid="copilot-focus-retry"
                onClick={() => setFocusAttempt((n) => n + 1)}
                className="rounded border border-border min-h-7 px-1.5 hover:bg-background hover:text-foreground"
              >
                {t("copilot.focusRetry", { defaultValue: "重试" })}
              </Button>
            </span>
          ) : (
            <span data-testid="copilot-focus" data-state="pending">
              {t("copilot.focusPending", { defaultValue: "正在切换到聚焦预设…" })}
            </span>
          )
        ) : null}
        {boardLine && (
          <Button variant="bare"
            type="button"
            data-testid="copilot-clear-context"
            onClick={() => {
              // Clear BOTH sources of the board context (B1): the dock's
              // message already landed in state, so deleting the URL alone
              // would leave the bar and the outgoing prefix unchanged —
              // exactly the "hides the UI but keeps sending" failure the
              // spec forbids. The preset segment is untouched.
              setHostCtx(null);
              setPackCtx(null);
              // replaceState is invisible to React Router, so `useSearchParams`
              // keeps handing back the old `board` — the bar would stay AND
              // every prompt would keep sending it. Route through the router.
              const next = new URLSearchParams(searchParams);
              next.delete("board");
              setSearchParams(next, { replace: true });
            }}
            className="ml-auto rounded min-h-7 px-2 hover:bg-background hover:text-foreground"
          >
            {t("copilot.clearContext", { defaultValue: "清除" })}
          </Button>
        )}
      </div>
    ) : null;

  // The conversation pane is identical in every shell; the shell only adds
  // the chrome around it (3.2). The old path renders it bare.
  const trialContextBar = !embedMode && entryCtx ? (
        <div
          data-testid="trial-context-bar"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-muted px-3 py-1.5 text-xs text-muted-foreground"
        >
          <span>{t("chat.trialContext", { defaultValue: "来自" })}: {entryCtx}</span>
          {!isEmpty && (
            <Button variant="bare"
              type="button"
              data-testid="trial-to-build"
              onClick={() => {
                // The creation surface lives on the supply domain (studio-origin).
                window.open(studioHref(`?new=agent&prompt=${encodeURIComponent(entryCtx)}`), "_blank", "noopener");
              }}
              className="rounded px-2 py-1 hover:bg-background hover:text-foreground"
            >
              {t("chat.trialToBuild", { defaultValue: "基于这个继续构建" })}
            </Button>
          )}
          <Button variant="bare"
            type="button"
            data-testid="trial-clear-context"
            onClick={() => {
              setEntryCtx(null);
              const url = new URL(window.location.href);
              url.searchParams.delete("ctx");
              window.history.replaceState({}, "", url.toString());
            }}
            className="ml-auto rounded min-h-7 px-2 hover:bg-background hover:text-foreground"
          >
            {t("chat.trialClearContext", { defaultValue: "清除" })}
          </Button>
        </div>
      ) : null;
  const conversationPane = (
      <>
        {trialContextBar}
        <div className="flex min-h-0 min-w-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {isEmpty ? (
            <>
              {recall && recall.sessionId === currentSessionId && (
                <MemoryRecallCard key={currentSessionId} block={recall.block} />
              )}
              <ChatWelcome onPrefill={prefillComposer} send={sendWithContext} domainId={domainParam} />
              <div className="mx-auto w-full max-w-3xl px-4">
                <PendingLane pending={pendingPrompts} />
                <WakeStrip since={awaitingRuntimeSince} />
              </div>
              <Composer send={sendWithContext} value={draft} onChange={setDraft} focusTick={focusTick} ready={runtimeReady} />
            </>
          ) : (
            <>
              {kitComponents ? <ChatHeaderKit send={sendWithContext} /> : <ChatHeader send={sendWithContext} />}
              {/* Usage details button (conversation-multi-agent-ux D3) */}
              <div className="flex items-center justify-end px-4 py-2 border-b border-border">
                <button
                  type="button"
                  onClick={() => setUsageDetailsOpen(true)}
                  aria-label={t("chat.usageDetails.title")}
                  className="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                  data-testid="usage-details-button"
                >
                  <BarChart2 className="h-4 w-4" />
                  <span>{t("chat.usageDetails.button")}</span>
                </button>
              </div>
              {clusterTerminatedNotice && (
                <div
                  data-testid="cluster-terminated-banner"
                  className="flex items-center justify-between gap-3 border-b border-border bg-muted/50 px-4 py-1.5 text-xs text-muted-foreground"
                >
                  <span className="truncate">
                    {t("chat.cluster.terminatedNotice", { name: clusterTerminatedNotice })}
                  </span>
                  <Button variant="bare"
                    type="button"
                    onClick={() => clearClusterTerminatedNotice()}
                    aria-label={t("common.dismiss")}
                    className="shrink-0 rounded p-1 hover:bg-muted hover:text-foreground"
                  >
                    ×
                  </Button>
                </div>
              )}
              {/* Opener memory card (add-memory-visible-ux D2): top of the
                  message flow, before the first turn. Keyed by session so the
                  collapsed toggle persists within a session and resets on a
                  switch; a stale block can't outlive its session (gate +
                  cleanup above). */}
              {recall && recall.sessionId === currentSessionId && (
                <MemoryRecallCard key={currentSessionId} block={recall.block} />
              )}
              <Chat send={sendWithContext} onPrefill={prefillComposer} />
              <Composer send={sendWithContext} value={draft} onChange={setDraft} focusTick={focusTick} ready={runtimeReady} />
            </>
          )}
        </div>
        <PlanPanel />
      </div>
      </>
  );

  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* Embed mode hides the nav chrome entirely: the copilot dock owns its
          own close affordance and the page is a conversation panel. */}
      {!embedMode && onToggleNav && (
        <div className="flex items-center border-b border-border bg-card px-3 py-1.5 md:hidden">
          <Button variant="bare"
            type="button"
            onClick={onToggleNav}
            aria-label={t("nav.openMenu")}
            data-testid="nav-toggle"
            className="grid h-8 w-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <Menu className="h-4 w-4" aria-hidden="true" />
          </Button>
          <span className="ml-1 truncate text-xs text-muted-foreground">
            {t("sidebar.brand", { brand })}
          </span>
        </div>
      )}
      {/* Deep-link status (normal navigation, simplify-chat-and-agents-ia):
          the pack-install guidance lands with ?preset= — this strip narrates
          the switch it asked for: pending, refused (with retry), or the
          honest "assistant is gone" degradation. Once focused it steps aside
          entirely: the assistant selector itself shows the running agent. */}
      {!embedMode && focusTarget && !focused && (
        <div
          data-testid="chat-preset-link"
          data-state={focusMissing ? "missing" : focusRejected ? "rejected" : "pending"}
          className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-muted px-4 py-1.5 text-xs text-muted-foreground"
        >
          {focusMissing ? (
            <span>{t("chat.presetLink.missing", { name: focusedName })}</span>
          ) : focusRejected ? (
            <>
              <span>{t("chat.presetLink.rejected")}</span>
              <Button variant="bare"
                type="button"
                data-testid="chat-preset-link-retry"
                onClick={() => setFocusAttempt((n) => n + 1)}
                className="rounded border border-border min-h-7 px-1.5 hover:bg-background hover:text-foreground"
              >
                {t("chat.presetLink.retry")}
              </Button>
            </>
          ) : (
            <span>{t("chat.presetLink.pending", { name: focusedName })}</span>
          )}
        </div>
      )}
      {/* Copilot context bar (embed mode): shows what the assistant is told
          about the board it was opened from, and lets the user clear it; the
          focus segment names the preset the dock injected (or why it did
          not). Clearing the board context leaves the preset alone — the
          preset is restored by closing the dock, not by this bar. */}
      {embedMode && specialistAgent && !focused && (
        <div
          data-testid="copilot-specialist-bar"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-muted px-3 py-1.5 text-xs text-muted-foreground"
        >
          <span>{t("copilot.specialistAvailable")}: {specialistName}</span>
          <Button variant="bare"
            type="button"
            data-testid="copilot-specialist-switch"
            onClick={() => {
              setManualAgent(specialistAgent);
              setFocusAttempt((n) => n + 1);
            }}
            className="rounded border border-border px-2 py-1 hover:bg-background hover:text-foreground"
          >
            {t("copilot.specialistSwitch")}
          </Button>
        </div>
      )}
      {embedMode && (boardLine || presetAgent || packCtx) && (
        <div
          data-testid="copilot-context-bar"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-muted px-3 py-1.5 text-xs text-muted-foreground"
        >
          {boardLine && (
            <span data-testid="copilot-context-board">
              {t("copilot.context", { defaultValue: "正在看" })}: {boardLine}
            </span>
          )}
          {packCtx && (
            <span data-testid="copilot-context-pack">
              {t("copilot.pack")}: {packCtx.name} v{packCtx.version}
            </span>
          )}
          {focusTarget ? (
            focused ? (
              <span data-testid="copilot-focus" data-state="focused">
                {t("copilot.focused", { defaultValue: "聚焦预设" })}: {focusedName}
              </span>
            ) : focusRejected ? (
              <span data-testid="copilot-focus" data-state="rejected" className="inline-flex items-center gap-1">
                {t("copilot.focusRejected", { defaultValue: "主对话正在回答，暂未聚焦" })}
                <Button variant="bare"
                  type="button"
                  data-testid="copilot-focus-retry"
                  onClick={() => setFocusAttempt((n) => n + 1)}
                  className="rounded border border-border min-h-7 px-1.5 hover:bg-background hover:text-foreground"
                >
                  {t("copilot.focusRetry", { defaultValue: "重试" })}
                </Button>
              </span>
            ) : (
              <span data-testid="copilot-focus" data-state="pending">
                {t("copilot.focusPending", { defaultValue: "正在切换到聚焦预设…" })}
              </span>
            )
          ) : null}
          {boardLine && (
            <Button variant="bare"
              type="button"
              data-testid="copilot-clear-context"
              onClick={() => {
                // Clear BOTH sources of the board context (B1): the dock's
                // message already landed in state, so deleting the URL alone
                // would leave the bar and the outgoing prefix unchanged —
                // exactly the "hides the UI but keeps sending" failure the
                // spec forbids. The preset segment is untouched.
                setHostCtx(null);
                setPackCtx(null);
                const url = new URL(window.location.href);
                url.searchParams.delete("board");
                window.history.replaceState({}, "", url.toString());
              }}
              className="ml-auto rounded min-h-7 px-2 hover:bg-background hover:text-foreground"
            >
              {t("copilot.clearContext", { defaultValue: "清除" })}
            </Button>
          )}
        </div>
      )}
      {/* A dropped socket used to be legible only in the sidebar's 6px status
          dot — and it stranded the streaming state. The store now finalizes
          the turn on disconnect; this banner names what happened while the
          WS hook's backoff reconnects. */}
      {status === "disconnected" && (
        <div
          data-testid="connection-banner"
          className="flex items-center gap-2 border-b border-border bg-card px-4 py-2 text-xs text-muted-foreground"
        >
          <span className="h-2 w-2 shrink-0 rounded-full bg-destructive" />
          {t("chat.connectionLost")}
          <Button variant="bare"
            type="button"
            data-testid="connection-retry"
            onClick={() => window.dispatchEvent(new Event("platform:reconnect"))}
            className="ml-1 rounded-md border border-border px-2 py-1 text-xs text-foreground hover:bg-muted"
          >
            {t("chat.retry")}
          </Button>
        </div>
      )}
      {/* Two columns: the chat column (header + log + composer) and, on wide
          viewports with a live plan, the progress panel beside it. The panel
          unmounts when the plan is empty, so the chat column re-centers with
          no reserved gutter (add-plan-progress-panel). */}
      {shellEnabled ? (
        <ConversationShell
          variant={embedMode ? "dock" : "page"}
          contextBar={copilotContextBar}
        >
          {conversationPane}
        </ConversationShell>
      ) : (
        conversationPane
      )}

      {/* Conversation usage details drawer (conversation-multi-agent-ux D3) */}
      <ConversationUsageDetails
        open={usageDetailsOpen}
        onClose={() => setUsageDetailsOpen(false)}
        priceTable={[]} // TODO: wire up price table from server when available
      />

    </main>
  );
}

// Re-export for the Ctrl+O shortcut helper if needed elsewhere.
export const useChatToggleAll = useChatStore;
