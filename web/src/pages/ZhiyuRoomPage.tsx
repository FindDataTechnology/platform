// ZhiyuRoomPage.tsx — the room itself (add-zhiyu-room group 9).
//
// Stream model (design D-E): one EventSource per room pumps seq-monotone rows
// (messages + system/event rows) and, on the `overlay` event, ephemeral
// agent_start/delta/done marks rendered as a transient "answering" bubble.
// Persisted rows win: an overlay bubble dissolves when its agent's settled
// message row arrives over the pump. Duty circuit (take over / hand back /
// call) acts on the roster; posting is itself a take-over.

import { MessagesSquare } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Skeleton } from "@/components/ui/states-kit";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input";;
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { PollDriver, ZhiyuRoomClient } from "@platform/core";
import { MeetingPanel } from "@/components/zhiyu/MeetingPanel";
import { CaptureSession } from "@/components/voice/CaptureSession";
import { createEventSourceTransport } from "@/lib/zhiyu-room-transport";
import { DecisionCard } from "@/components/zhiyu/DecisionCard";
import { TopicPanel } from "@/components/zhiyu/TopicPanel";
import { isNonChatRow, nonChatLabelKey, nonChatLabelParams, nonChatVisible } from "@/lib/zhiyu-events";
import { sourceChannelLabel, sourceChannelOf } from "@/lib/zhiyu-source";
import { fetchVoiceCatalog, speechPlayer, VoiceError, type VoiceCatalog } from "@/lib/voice";
import { RoomComposer, RoomMessageBody, AttachmentRowCard } from "@/components/zhiyu/RoomComposer";
import { RoomRoster, type MemberRow } from "@/components/zhiyu/RoomRoster";
import { ControlDeck, type FleetSub, type SummonPlan, type RoomMemoryEntry } from "@/components/zhiyu/ControlDeck";
import { clockOf, isAbnormalReport, readReportData, RunRow } from "@/components/zhiyu/RoomRun";
import { MessageBubble } from "@/components/chat-kit/MessageBubble";
import { Select } from "@/components/ui/select";

interface RoomDetail {
  id: string;
  title: string;
  ownerEmail: string;
  status: "active" | "ended";
  // zhiyu-topics: a topic is a long-lived room with status/tags/refs.
  kind?: "chat" | "topic";
  topicStatus?: "open" | "resolved" | "archived" | null;
  tags?: string[];
  refs?: string[];
  effectiveReplyCap: number;
  idleMinutes: number;
  replyCap: number | null;
  dailyBudgetTurns: number | null;
  billingMode?: "billed" | "showcase";
  sessionScope?: "shared" | "per-sender";
  contextWindow?: number | null;
  // Room→team binding (bridge-room-conclusions-to-team-decisions). Null/absent
  // = unbound; the promotion action only shows for a bound room.
  fleetId?: string | null;
}

// Reverse trace of a promoted conclusion: which row went to which decision.
interface DecisionPromotion {
  seq: number;
  decisionId: string;
}

interface StreamRow {
  seq: number;
  kind: "human" | "agent" | "system" | "event";
  senderMemberId: string | null;
  fromAgent: boolean;
  visibility: string;
  content: string;
  meta: Record<string, unknown> | null;
  provenance: string | null;
  pinned?: boolean;
  pinKind?: string | null;
  pinnedAt?: number | null;
  pinnedBy?: string | null;
  createdAt: number;
}

interface Overlay {
  memberId: string;
  display: string;
  text: string;
  startedAt: number;
  /** True while the model is reasoning (a pulse arrived, no text yet). */
  thinking?: boolean;
}

async function jcall<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error(data?.error ?? `HTTP ${r.status}`);
  return data as T;
}

// A subscribed agent is instructed to lead its reply with 「建议结论：」 (see
// buildSubscriptionDirective). Detect that line so the owner gets a one-click
// "adopt as conclusion" action; tolerates Markdown bold/bullets and full-width
// or half-width colons.
export function extractSuggestedConclusion(content: string): string | null {
  const text = String(content ?? "").replace(/\r\n/g, "\n");
  const match = text.match(/建议结论(?:\*{1,2}|_{1,2}|`)?\s*[】\]]?\s*[：:]\s*([^\n]+)/);
  if (!match) return null;
  const line = String(match[1] ?? "")
    .replace(/^[\s*_`>\-[\]()]+/, "")
    .replace(/[*_`]+\s*$/, "")
    .trim();
  return line ? line.slice(0, 300) : null;
}

// Non-chat rows (event AND system) share one catalog with the visitor page —
// see lib/zhiyu-events.ts for why keeping two lists silently leaked a raw
// i18n key into a production room.

/**
 * The wall clock for the event timeline (redesign-zhiyu-room-surfaces 1.1).
 *
 * A fixed-width HH:MM for today and MM-DD HH:MM for older rows: the gutter must
 * stay constant or the labels start at different x positions down the column,
 * which is the same scanning problem the centred layout had. `Intl` with a fixed
 * hour cycle, not `toLocaleTimeString()`, so the format does not follow the
 * machine's 12/24-hour setting and change width mid-column.
 */
export function ZhiyuRoomPage() {
  const { t } = useTranslation();
  const { roomId = "" } = useParams();
  const [searchParams] = useSearchParams();
  const seqParam = searchParams.get("seq");
  const navigate = useNavigate();
  const [room, setRoom] = useState<RoomDetail | null>(null);
  const [streamOpen, setStreamOpen] = useState(false);
  // Which meeting the capture lane was opened for (meeting-capture-client-wiring
  // D4): null = closed. Both fields travel together, so the lane never starts a
  // session that belongs to no meeting.
  const [recordCtx, setRecordCtx] = useState<{ meetingId: string; roomId: string } | null>(null);
  const [endOpen, setEndOpen] = useState(false);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [myMemberId, setMyMemberId] = useState<string | null>(null);
  const [rows, setRows] = useState<StreamRow[]>([]);
  // Bumped whenever a message is pinned/unpinned so TopicPanel re-reads the
  // conclusions list without coupling the two components' data fetching.
  const [topicVersion, setTopicVersion] = useState(0);
  // Deep-link target (`?seq=N` from a topic search hit, or a conclusion row):
  // load older pages until that message is in `rows`, then scroll it into view.
  const [pendingJumpSeq, setPendingJumpSeq] = useState<number | null>(null);
  const [highlightSeq, setHighlightSeq] = useState<number | null>(null);
  // 房间播报（add-room-voice-and-catalog）：默认只点播；「开语音」后对会话启用
  // 自动朗读。自动朗读必须先有一次显式点击——这是浏览器的播放许可要求，不是偏好。
  const VOICE_ON_KEY = `zhiyu:voice-on:${roomId}`;
  const [voiceOn, setVoiceOn] = useState<boolean>(() => {
    try { return localStorage.getItem(VOICE_ON_KEY) === "1"; } catch { return false; }
  });
  const [speakBusy, setSpeakBusy] = useState<number | null>(null);
  // Room→team decision bridge: which rows are already submitted, and which is
  // in flight. Keyed by message seq (the same key the endpoint uses).
  const [decisionBusy, setDecisionBusy] = useState<number | null>(null);
  const [adoptBusy, setAdoptBusy] = useState<number | null>(null);
  const [promoted, setPromoted] = useState<Record<number, string>>({});
  const autoSeenRef = useRef<number>(0);
  const voiceOnRef = useRef(voiceOn);
  voiceOnRef.current = voiceOn;
  // 座席音色（add-room-voice-and-catalog）：只有主办会渲染这个选择器，所以目录
  // 只在需要时拉一次；读不到就隐藏，不阻断房间其余部分。
  const [seatCatalog, setSeatCatalog] = useState<VoiceCatalog | null>(null);
  // Paging state (spec: 消息流与发送者归因 — the first screen is the TAIL window;
  // earlier history is fetched on demand). olderCursor is the smallest seq we
  // hold; hasOlder says whether one more `before` window exists.
  const [olderCursor, setOlderCursor] = useState<number | null>(null);
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const skipScrollRef = useRef(false);
  // The shared room state machine for the CURRENT room (one per mount).
  const clientRef = useRef<ZhiyuRoomClient | null>(null);
  // Its driver (fix-zhiyu-room-live-stream): the thing that actually asks for
  // increments. Held so it can be stopped before the transport closes.
  const driverRef = useRef<PollDriver | null>(null);
  const [overlays, setOverlays] = useState<Record<string, Overlay>>({});
  // Ticking clock for the answering bubble's elapsed counter. The guest surface
  // has shown elapsed seconds all along; a member staring at "…" for 30s on a
  // 5–30s seat reads it as broken.
  const [nowMs, setNowMs] = useState(() => Date.now());
  const hasOverlays = Object.keys(overlays).length > 0;
  useEffect(() => {
    if (!hasOverlays) return;
    const id = setInterval(() => setNowMs(Date.now()), 1000); // gate-allow: ui-clock
    return () => clearInterval(id);
  }, [hasOverlays]);
  const [privateOpen, setPrivateOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [composer, setComposer] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Which long event rows the reader chose to open (redesign-zhiyu-room-surfaces
  // 1.2). Event rows carry a whole sentence; showing it all inline is what made
  // the stream a wall, so the default is a one-line summary and this holds the
  // exceptions the reader asked for. Keyed by seq — stable across re-renders.
  const [expandedEvents, setExpandedEvents] = useState<Set<number>>(() => new Set());
  // Stream view + the "only abnormal" cut (4.2). Deliberately client-side only.
  // Owner-only view switch (redesign-zhiyu-surfaces-by-role): two densities,
  // not four filters. 对话 = bubbles + system-event rows; 运行 = the scannable
  // run table. Members are pinned to 对话 and never render run rows; the owner
  // remembers their last choice per room.
  const [viewMode, setViewMode] = useState<"talk" | "run">(() => {
    try {
      return localStorage.getItem(`zhiyu:view:${roomId}`) === "run" ? "run" : "talk";
    } catch {
      return "talk";
    }
  });
  const chooseView = (v: "talk" | "run") => {
    setViewMode(v);
    try {
      localStorage.setItem(`zhiyu:view:${roomId}`, v);
    } catch {
      /* private mode: the choice just does not persist */
    }
  };
  const [abnormalOnly, setAbnormalOnly] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // Guests are default-collapsed in the roster (redesign-zhiyu-room-surfaces
  // 5.2). A live room had 13 visitor seats against 1 human and 6 agents — the
  // people you are actually talking to were pushed below the fold by probe and
  // test residue. Collapsed by default, one click to see them.
  const [inviteForm, setInviteForm] = useState({ kind: "user", ref: "", onBehalfOf: "", display: "", historyGrant: "join_from" });
  const [capForm, setCapForm] = useState("");
  const [budgetForm, setBudgetForm] = useState("");
  const [billingModeForm, setBillingModeForm] = useState<"billed" | "showcase">("billed");
  const [sessionScopeForm, setSessionScopeForm] = useState<"shared" | "per-sender">("shared");
  // Website-embed management (add-zhiyu-website-embed group 5, owner only).
  const [widgetStatus, setWidgetStatus] = useState<{
    enabled: boolean;
    publicOpen: boolean;
    token: { fingerprint: string; allowlist: string[]; createdAt: number; revoked: boolean } | null;
    linkToken: { fingerprint: string; createdAt: number } | null;
  } | null>(null);
  const [widgetDomainInput, setWidgetDomainInput] = useState("");
  const [widgetIssued, setWidgetIssued] = useState<{ token: string; siteSecret: string; snippet: string } | null>(null);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [widgetBusy, setWidgetBusy] = useState(false);
  const [widgetNote, setWidgetNote] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const membersRef = useRef<MemberRow[]>([]);
  membersRef.current = members;

  const load = useCallback(async () => {
    try {
      const d = await jcall<{ room: RoomDetail; members: MemberRow[]; myMemberId: string | null; promotions?: DecisionPromotion[] }>("GET", `/api/zhiyu/rooms/${roomId}`);
      setRoom(d.room);
      setMembers(d.members);
      setMyMemberId(d.myMemberId);
      setPromoted(
        Object.fromEntries((d.promotions ?? []).map((p) => [p.seq, p.decisionId])) as Record<number, string>,
      );
      setCapForm(d.room.replyCap != null ? String(d.room.replyCap) : "");
      setBudgetForm(d.room.dailyBudgetTurns != null ? String(d.room.dailyBudgetTurns) : "");
      setBillingModeForm(d.room.billingMode === "showcase" ? "showcase" : "billed");
      setSessionScopeForm(d.room.sessionScope === "per-sender" ? "per-sender" : "shared");
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [roomId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Widget status loads lazily with the settings dialog (owner-only surface).
  useEffect(() => {
    if (!settingsOpen) return;
    let cancelled = false;
    (async () => {
      try {
        const st = await jcall<typeof widgetStatus>("GET", `/api/zhiyu/rooms/${roomId}/widget`);
        if (!cancelled) {
          setWidgetStatus(st);
          if (st?.token?.allowlist) setWidgetDomainInput(st.token.allowlist.join("\n"));
        }
      } catch {
        if (!cancelled) setWidgetStatus(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [settingsOpen, roomId]);

  const widgetEnable = async () => {
    setWidgetBusy(true);
    setWidgetNote(null);
    try {
      const allowlist = widgetDomainInput.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      const out = await jcall<{ token: string; siteSecret: string; snippet: string } & Record<string, unknown>>(
        "POST",
        `/api/zhiyu/rooms/${roomId}/widget`,
        { allowlist },
      );
      setWidgetIssued({ token: out.token, siteSecret: out.siteSecret, snippet: out.snippet });
      const st = await jcall<typeof widgetStatus>("GET", `/api/zhiyu/rooms/${roomId}/widget`);
      setWidgetStatus(st);
    } catch (err) {
      setWidgetNote((err as Error).message);
    } finally {
      setWidgetBusy(false);
    }
  };

  const widgetAction = async (action: "patch" | "rotate-secret" | "revoke" | "share-link" | "share-link/revoke") => {
    setWidgetBusy(true);
    setWidgetNote(null);
    try {
      if (action === "patch") {
        const allowlist = widgetDomainInput.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
        await jcall("PATCH", `/api/zhiyu/rooms/${roomId}/widget`, { allowlist });
        setWidgetNote(t("zhiyu.widget.allowlistUpdated"));
      } else if (action === "rotate-secret") {
        const out = await jcall<{ siteSecret: string }>("POST", `/api/zhiyu/rooms/${roomId}/widget/rotate-secret`);
        setWidgetIssued({ token: "", siteSecret: out.siteSecret, snippet: "" });
        setWidgetNote(t("zhiyu.widget.secretRotated"));
      } else if (action === "revoke") {
        await jcall("POST", `/api/zhiyu/rooms/${roomId}/widget/revoke`);
        setWidgetIssued(null);
        setWidgetStatus(null);
        const st = await jcall<typeof widgetStatus>("GET", `/api/zhiyu/rooms/${roomId}/widget`);
        setWidgetStatus(st);
      } else if (action === "share-link") {
        const out = await jcall<{ url: string; replaced?: boolean }>("POST", `/api/zhiyu/rooms/${roomId}/share-link`);
        setShareUrl(out.url);
        // Minting replaces: the previous URL is dead the moment this returns,
        // and its plaintext is gone for good (only sha256 reaches the store).
        // Saying so is the whole point — an operator who re-mints without
        // knowing has silently broken whatever they sent last week.
        setWidgetNote(out.replaced ? t("zhiyu.widget.linkReplaced") : t("zhiyu.widget.linkMinted"));
      } else if (action === "share-link/revoke") {
        await jcall("POST", `/api/zhiyu/rooms/${roomId}/share-link/revoke`);
        setShareUrl(null);
        setWidgetNote(t("zhiyu.widget.linkRevoked"));
      }
      if (action !== "revoke" && action !== "share-link/revoke") {
        const st = await jcall<typeof widgetStatus>("GET", `/api/zhiyu/rooms/${roomId}/widget`);
        setWidgetStatus(st);
      }
    } catch (err) {
      setWidgetNote((err as Error).message);
    } finally {
      setWidgetBusy(false);
    }
  };

  const copyText = async (text: string, note: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setWidgetNote(note);
    } catch {
      setWidgetNote(t("zhiyu.widget.copyFailed"));
    }
  };

  // First screen + live pump. The first screen is the TAIL window: opening a
  // room used to replay the whole history from seq 0 (a 1000+ row room stalled
  // and re-rendered everything). Now we fetch the last page over REST, render
  // it immediately, and open the stream from that seq; earlier history only
  // arrives when the member asks for it (`loadEarlier`).
  useEffect(() => {
    if (!roomId) return;
    setRows([]);
    setOlderCursor(null);
    setHasOlder(false);
    setPendingJumpSeq(null);
    setHighlightSeq(null);

    // One state machine, one transport (openspec: add-zhiyu-mobile-clients 2.2).
    // What used to live here — tail-first, dedupe on replay, prepend on demand,
    // "the cursor never goes backwards" — is `ZhiyuRoomClient`, which the
    // mini-program and the app drive with their own transports. This page keeps
    // only the browser-specific parts: the stream itself and the overlay
    // rendering (overlays are seq-less, so they are not messages).
    const transport = createEventSourceTransport({
      roomId,
      request: (p) => fetch(p),
      onConnectionChange: (open) => setStreamOpen(open),
      onOverlay: (payload) => {
        const o = payload as { type?: string; memberId?: string; display?: string; delta?: string };
        if (o.type === "agent_start" && o.memberId) {
          setOverlays((prev) => ({ ...prev, [o.memberId!]: { memberId: o.memberId!, display: o.display ?? "", text: "", startedAt: Date.now() } }));
        } else if (o.type === "agent_thinking" && o.memberId) {
          // Reasoning pulse (no text rides it). Keeps the clock honest while
          // the model thinks for several seconds before its first byte.
          setOverlays((prev) => {
            const cur = prev[o.memberId!];
            if (!cur) return prev;
            return { ...prev, [o.memberId!]: { ...cur, thinking: true, startedAt: cur.text ? cur.startedAt : Date.now() } };
          });
        } else if (o.type === "agent_delta" && o.memberId) {
          setOverlays((prev) => {
            const cur = prev[o.memberId!];
            if (!cur) return prev;
            return { ...prev, [o.memberId!]: { ...cur, text: cur.text + (o.delta ?? "") } };
          });
        } else if (o.type === "agent_done" && o.memberId) {
          setOverlays((prev) => {
            const next = { ...prev };
            delete next[o.memberId!];
            return next;
          });
        }
      },
    });
    // No `resumedFrom` on purpose: a web reload has always reopened at the tail,
    // and this change is not the place to alter that.
    const client = new ZhiyuRoomClient({ transport, roomId, tailCount: 200, pageSize: 200 });
    clientRef.current = client;
    // DRIVE it (fix-zhiyu-room-live-stream). `client.start()` alone reads one
    // tail window and stops — the EventSource only opens inside
    // `transport.increment()`, which only `poll()`/`catchUp()` call. Between
    // 2026-11-17 and this fix the page called start() and nothing else, so the
    // room showed a single snapshot until a manual reload.
    //
    // `holdMs: 0` because this transport is a real stream, not a long poll:
    // `increment()` resolves from its in-memory buffer the moment SSE delivers
    // a row, so a zero wait means "hand me anything buffered, then ask again" —
    // no added latency and no second backoff ladder.
    const driver = new PollDriver({ client, holdMs: 0 });
    driverRef.current = driver;
    // Membership/system rows are not rendered, they are TRIGGERS: they mean the
    // room object changed (a join, a take-over, an end). Fired once per seq.
    let lastSeenSeq = 0;
    const unsubscribe = client.subscribe((state) => {
      setRows(state.messages as StreamRow[]);
      setHasOlder(state.hasOlder);
      setOlderCursor(state.messages.length ? state.messages[0]!.seq : null);
      for (const row of state.messages) {
        if (row.seq <= lastSeenSeq) continue;
        lastSeenSeq = row.seq;
        const event = row.kind === "system" ? String((row.meta as { event?: string } | null)?.event ?? "") : "";
        if (
          ["member_joined", "member_left", "member_removed", "take_over", "hand_back", "room_ended"].includes(event)
        ) {
          void load();
        }
      }
    });
    void driver.start();
    return () => {
      unsubscribe();
      // Order matters: the driver cancels its timer BEFORE the transport tears
      // the stream down, or a tick can fire into a closed connection.
      driver.stop();
      driverRef.current = null;
      transport.close();
      clientRef.current = null;
      setStreamOpen(false);
    };
  }, [roomId, load]);

  // Load one earlier window and PREPEND it. The prepend must not yank the
  // reader to the bottom, so the follow-the-stream scroll is skipped once.
  // Routing trail actions (add-voice-routing 6.1): who to move a decision to.
  const [reassignTo, setReassignTo] = useState("");
  const [routeError, setRouteError] = useState<string | null>(null);
  const [approvalBusy, setApprovalBusy] = useState<string | null>(null);
  const [approvalError, setApprovalError] = useState<string | null>(null);

  /** Approve/reject one AG-UI approval from the room (wire-agui-into-zhiyu-room). */
  const decideApproval = useCallback(
    async (interruptId: string, answer: unknown) => {
      setApprovalBusy(interruptId);
      setApprovalError(null);
      try {
        await jcall("POST", `/api/zhiyu/rooms/${roomId}/decisions/${encodeURIComponent(interruptId)}`, { answer });
        await load();
      } catch (err) {
        setApprovalError((err as Error).message);
      } finally {
        setApprovalBusy(null);
      }
    },
    [roomId, load],
  );

  /** Stop the part of one round that has not started (4.3). */
  const cancelDispatch = useCallback(
    async (seq: number) => {
      try {
        await jcall("POST", `/api/zhiyu/rooms/${roomId}/dispatch/${seq}/cancel`, {});
        setRouteError(null);
        await load();
      } catch (err) {
        setRouteError((err as Error).message);
      }
    },
    [roomId, load],
  );

  /** Move one round to a different seat, leaving the original record intact (4.4). */
  const reassignDispatch = useCallback(
    async (seq: number, targetId: string) => {
      try {
        await jcall("POST", `/api/zhiyu/rooms/${roomId}/dispatch/${seq}/reassign`, {
          targets: [targetId],
          reason: t("zhiyu.event.route_action.reassignReason"),
        });
        setRouteError(null);
        setReassignTo("");
        await load();
      } catch (err) {
        setRouteError((err as Error).message);
      }
    },
    [roomId, load, t],
  );

  // Paging back is the state machine's job too (it owns "prepend, and never
  // move the cursor"). What stays here is the scroll bookkeeping: a prepend must
  // not yank the reader to the bottom.
  const loadEarlier = useCallback(async () => {
    const client = clientRef.current;
    if (!client || !olderCursor || loadingOlder) return;
    setLoadingOlder(true);
    skipScrollRef.current = true;
    try {
      const state = await client.loadOlder();
      if (state.error) setError(state.error);
    } finally {
      setLoadingOlder(false);
    }
  }, [olderCursor, loadingOlder]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: rows/overlays are intentional re-scroll triggers; a pending jump suppresses bottom-scroll
  useEffect(() => {
    if (skipScrollRef.current) {
      skipScrollRef.current = false; // a prepend keeps the reader where they were
      return;
    }
    if (pendingJumpSeq !== null) return; // the jump effect below owns the scroll position
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [rows, overlays]);

  // Deep link from the topic board: /zhiyu/:id?seq=123.
  useEffect(() => {
    if (!roomId) return;
    const seq = Number(seqParam);
    if (!Number.isInteger(seq) || seq <= 0) return;
    setPendingJumpSeq(seq);
    setHighlightSeq(seq);
  }, [roomId, seqParam]);

  const jumpToSeq = useCallback((seq: number) => {
    setPendingJumpSeq(seq);
    setHighlightSeq(seq);
  }, []);

  // Resolve a pending jump: scroll if rendered, otherwise pull older pages
  // until the target appears or history is exhausted (bounded by hasOlder).
  useEffect(() => {
    if (pendingJumpSeq === null) return;
    if (rows.length === 0) return;
    const target = document.querySelector<HTMLElement>(`[data-testid="zy-msg-${pendingJumpSeq}"]`);
    if (target) {
      target.scrollIntoView({ block: "center", behavior: "smooth" });
      setPendingJumpSeq(null);
      return;
    }
    if (hasOlder && !loadingOlder) {
      void loadEarlier();
    } else if (!hasOlder && !loadingOlder) {
      setPendingJumpSeq(null);
    }
  }, [pendingJumpSeq, rows, hasOlder, loadingOlder, loadEarlier]);

  const memberById = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);
  const me = members.find((m) => m.id === myMemberId) ?? null;
  const isOwner = Boolean(room && me && room.ownerEmail === me.ref);
  const active = room?.status === "active";
  const isTopic = room?.kind === "topic";
  // Topic unread cursor: the room page consumes the stream transport rather
  // than GET /messages, so explicitly mark the topic read at the latest visible
  // row (including rows arriving while the reader stays in the room).
  const latestRowSeq = rows.length ? rows[rows.length - 1]!.seq : 0;
  useEffect(() => {
    if (!isTopic || latestRowSeq <= 0) return;
    void jcall("POST", `/api/zhiyu/topics/${encodeURIComponent(roomId)}/read`, { seq: latestRowSeq }).catch(() => {});
  }, [isTopic, roomId, latestRowSeq]);
  const togglePin = async (row: StreamRow, kind: "conclusion" | "important" = "conclusion") => {
    try {
      const out = await jcall<{ message: StreamRow }>(
        "POST",
        `/api/zhiyu/topics/${roomId}/messages/${row.seq}/pin`,
        row.pinned ? { pinned: false } : { pinned: true, kind },
      );
      setRows((prev) =>
        prev.map((r) =>
          r.seq === row.seq
            ? {
                ...r,
                pinned: out.message.pinned,
                pinKind: out.message.pinKind,
                pinnedAt: out.message.pinnedAt,
                pinnedBy: out.message.pinnedBy,
              }
            : r,
        ),
      );
      setTopicVersion((v) => v + 1);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const adoptConclusion = async (row: StreamRow) => {
    setAdoptBusy(row.seq);
    try {
      const out = await jcall<{ message: StreamRow }>(
        "POST",
        `/api/zhiyu/topics/${roomId}/messages/${row.seq}/pin`,
        { pinned: true, kind: "conclusion" },
      );
      setRows((prev) =>
        prev.map((r) =>
          r.seq === row.seq
            ? {
                ...r,
                pinned: out.message.pinned,
                pinKind: out.message.pinKind,
                pinnedAt: out.message.pinnedAt,
                pinnedBy: out.message.pinnedBy,
              }
            : r,
        ),
      );
      setTopicVersion((v) => v + 1);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setAdoptBusy(null);
    }
  };

  // Fleet bridge state (add-zhiyu-team-memory 刀B). Subscriptions are event
  // sources, not members; the summon plan separates serving members (can be
  // invited) from cockpit-only posts (named honestly, never fake-invited).
  const [fleetSubs, setFleetSubs] = useState<FleetSub[] | null>(null);
  const [fleetIdDraft, setFleetIdDraft] = useState("");
  const [summonPlan, setSummonPlan] = useState<SummonPlan | null>(null);
  const [summonResult, setSummonResult] = useState<{ ref: string; ok: boolean; error?: string; admitted?: boolean; already?: boolean }[] | null>(null);
  const reloadFleetSubs = useCallback(async () => {
    if (!isOwner || !active) return setFleetSubs(null);
    try {
      const r = await jcall<{ subscriptions: FleetSub[] }>("GET", `/api/zhiyu/rooms/${roomId}/fleet-subscriptions`);
      setFleetSubs(r.subscriptions);
    } catch {
      setFleetSubs(null); // the bridge face degrades to absence, not an error
    }
  }, [isOwner, active, roomId]);
  useEffect(() => {
    void reloadFleetSubs();
  }, [reloadFleetSubs]);

  // Room memory panel (add-memory-visible-ux 任务 4). Owner-only collapsible
  // "what this room remembers": reads the existing /api/memory/entries proxy
  // with the room's project (the owner person token only ever reaches their
  // own root — the proxy IS the permission boundary, D4). Members and guests
  // get zero render (hard privacy spec: not rendered, not greyed out).
  const [memOpen, setMemOpen] = useState(false);
  const [memEntries, setMemEntries] = useState<RoomMemoryEntry[] | null>(null);
  const [memLoading, setMemLoading] = useState(false);
  const [memOff, setMemOff] = useState(false);
  const memLoadedRef = useRef(false);
  const loadRoomMemory = useCallback(async () => {
    if (memLoadedRef.current) return;
    memLoadedRef.current = true;
    setMemLoading(true);
    try {
      const out = await jcall<{ items?: RoomMemoryEntry[] }>(
        "GET",
        `/api/memory/entries?project=${encodeURIComponent(`room-${roomId}`)}`,
      );
      setMemEntries(Array.isArray(out.items) ? out.items : []);
      setMemOff(false);
    } catch {
      // Explanatory degrade (memoryOff-style): say why it's blank, and allow
      // a fresh attempt on the next expand instead of a dead panel.
      setMemEntries([]);
      setMemOff(true);
      memLoadedRef.current = false;
    } finally {
      setMemLoading(false);
    }
  }, [roomId]);
  useEffect(() => {
    if (!isOwner || !memOpen) return;
    void loadRoomMemory();
  }, [isOwner, memOpen, loadRoomMemory]);

  const label = (row: StreamRow): string => {
    if (row.provenance) return t("zhiyu.room.hatchedSender");
    const m = row.senderMemberId ? memberById.get(row.senderMemberId) : null;
    if (row.kind === "human") return m?.display || m?.ref || t("zhiyu.room.memberFallback");
    if (row.kind === "agent") {
      const base = m?.display || t("zhiyu.room.agentFallback");
      return m?.kind === "facade" && m.onBehalfOf ? t("zhiyu.room.facadeLabel", { name: base, owner: m.onBehalfOf }) : base;
    }
    return t("zhiyu.room.systemLabel");
  };

  // 播报一条座席消息：走房间专用的合成端点，用该席解析出的音色。
  const speakRow = useCallback(async (row: StreamRow) => {
    setSpeakBusy(row.seq);
    try {
      const res = await fetch(`/api/zhiyu/rooms/${roomId}/messages/${row.seq}/speech`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "on_demand", senderMemberId: row.senderMemberId ?? null }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new VoiceError(body.error || `speak failed (${res.status})`, res.status, null, null);
      }
      const blob = await res.blob();
      await speechPlayer.play(`room:${roomId}:${row.seq}`, blob);
    } catch (e) {
      setError(e instanceof VoiceError ? e.message : ((e as Error).message || t("zhiyu.room.speakFailed")));
    } finally {
      setSpeakBusy(null);
    }
  }, [roomId, t]);

  // 提交给团队决策（bridge-room-conclusions-to-team-decisions）：显式、幂等、
  // 只对已绑定团队的房间显示。成功后把决策 id 记在本地，卡片即刻显示已提交。
  const promoteRow = useCallback(async (row: StreamRow) => {
    setDecisionBusy(row.seq);
    try {
      const out = await jcall<{ decision: { id: string }; created: boolean }>(
        "POST",
        `/api/zhiyu/rooms/${roomId}/messages/${row.seq}/to-decision`,
        {},
      );
      setPromoted((p) => ({ ...p, [row.seq]: out.decision.id }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setDecisionBusy(null);
    }
  }, [roomId]);

  // 自动朗读：voiceOn 打开后，新到的座席消息依次进入播放队列；人类与系统行
  // 永不朗读。`autoSeenRef` 记住已经排过的 seq，避免历史回填时一次性把整段
  // 旧消息都念一遍。
  useEffect(() => {
    if (!isOwner || seatCatalog) return;
    void fetchVoiceCatalog().then(setSeatCatalog).catch(() => setSeatCatalog(null));
  }, [isOwner, seatCatalog]);

  useEffect(() => {
    if (!voiceOn) {
      autoSeenRef.current = rows.length ? rows[rows.length - 1]!.seq : 0;
      return;
    }
    if (autoSeenRef.current === 0) {
      // First render with voice on: start from the current tail, do not replay
      // the whole window.
      autoSeenRef.current = rows.length ? rows[rows.length - 1]!.seq : 0;
      return;
    }
    const fresh = rows.filter((r) => r.seq > autoSeenRef.current && r.kind === "agent" && String(r.content ?? "").trim());
    if (!fresh.length) return;
    autoSeenRef.current = rows[rows.length - 1]!.seq;
    for (const r of fresh) {
      void (async () => {
        try {
          const res = await fetch(`/api/zhiyu/rooms/${roomId}/messages/${r.seq}/speech`, {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ mode: "auto", senderMemberId: r.senderMemberId ?? null }),
          });
          if (!res.ok) return; // quota / upstream: stay silent, never interrupt the reader
          speechPlayer.enqueue(`room:${roomId}:${r.seq}`, await res.blob());
        } catch {
          /* a failed auto-read must not surface as an error banner */
        }
      })();
    }
  }, [rows, voiceOn, roomId]);

  const toggleVoiceOn = useCallback(() => {
    setVoiceOn((v) => {
      const next = !v;
      try { localStorage.setItem(VOICE_ON_KEY, next ? "1" : "0"); } catch { /* storage may be blocked */ }
      if (!next) speechPlayer.clear();
      return next;
    });
  }, [VOICE_ON_KEY]);

  // One file → the room attachment endpoint. This is the only thing the web
  // composer injects into the shared upload machine.
  const uploadOne = async (file: File, signal: AbortSignal) => {
    const fd = new FormData();
    fd.append("file", file);
    const r = await fetch(`/api/zhiyu/rooms/${encodeURIComponent(roomId)}/attachments`, {
      method: "POST",
      credentials: "same-origin",
      body: fd,
      signal,
    });
    const body = await r.json().catch(() => null);
    if (!r.ok) throw new Error(body?.error || `HTTP ${r.status}`);
    return body as { attachment: import("@platform/core").ZhiyuAttachment };
  };

  // Text send. Attachments ride their OWN rows (the composer uploads each file
  // as a message row server-side before calling this), so this only carries the
  // human's sentence — the composer has already folded the file names in.
  const send = async (content: string) => {
    try {
      await jcall("POST", `/api/zhiyu/rooms/${roomId}/messages`, { content });
    } catch (err) {
      setError((err as Error).message);
      throw err;
    }
  };

  // Private window composer (add-zhiyu-private-window-send): member-only —
  // guests have no user seat and the endpoint refuses them server-side too.
  const [privateDraft, setPrivateDraft] = useState("");
  const [privateBusy, setPrivateBusy] = useState(false);
  const sendPrivate = async () => {
    const content = privateDraft.trim();
    if (!content || privateBusy) return;
    setPrivateBusy(true);
    try {
      await jcall("POST", `/api/zhiyu/rooms/${roomId}/private`, { content });
      setPrivateDraft("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPrivateBusy(false);
    }
  };

  // @mention completion on the last @ fragment. Chinese has no word
  // separator, so `@` lands straight after a character
  // （「帮我看看@产品顾问」）— requiring a leading space or line start disabled
  // the picker in exactly the way room members write.
  const mentionFragment = useMemo(() => {
    const m = /@([^\s@]{0,30})$/.exec(composer);
    return m?.[1] ?? null;
  }, [composer]);
  const mentionCandidates = useMemo(() => {
    if (mentionFragment === null) return [];
    const frag = mentionFragment.toLowerCase();
    return members
      .filter((m) => (m.kind === "agent" || m.kind === "facade") && m.state === "active")
      .filter((m) => m.display.toLowerCase().includes(frag) || m.ref.toLowerCase().includes(frag))
      .slice(0, 6);
  }, [mentionFragment, members]);

  const completeMention = (display: string) => {
    setComposer((prev) => prev.replace(/@([^\s@]{0,30})$/, `@${display} `));
  };

  const act = async (path: string, body?: unknown) => {
    try {
      await jcall("POST", path, body ?? {});
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const invite = async () => {
    try {
      await jcall("POST", `/api/zhiyu/rooms/${roomId}/invites`, {
        kind: inviteForm.kind,
        ref: inviteForm.ref.trim().toLowerCase(),
        ...(inviteForm.onBehalfOf.trim() ? { onBehalfOf: inviteForm.onBehalfOf.trim().toLowerCase() } : {}),
        ...(inviteForm.display.trim() ? { display: inviteForm.display.trim() } : {}),
        historyGrant: inviteForm.historyGrant,
      });
      setInviteOpen(false);
      setInviteForm({ kind: "user", ref: "", onBehalfOf: "", display: "", historyGrant: "join_from" });
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  // One roster member. Extracted so the grouped roster (humans / agents /
  // guests) renders the SAME row the flat list did — grouping is presentation,
  // and every action below keeps its original gating.
  if (error && !room) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-sm text-muted-foreground">
        <p>{error}</p>
        <Button variant="outline" onClick={() => navigate("/zhiyu")}>{t("zhiyu.room.back")}</Button>
      </div>
    );
  }

  // Which slice of the stream the reader asked for (redesign-zhiyu-room-
  // surfaces 4.1). A FILTER over already-loaded rows, never a re-fetch: the
  // visibility rules stay exactly what the server sent, and switching views
  // costs no request. "All" is the default because filtering by default hides
  // the thing you did not think to ask for.
  // Role-scoped view (D1/D2): run view is owner-only; anyone else is pinned to
  // talk and never sees run rows. A FILTER over loaded rows, never a re-fetch.
  const baseRows = rows.filter(nonChatVisible);
  // A room with no fleet reports has nothing in the run view; a persisted "run"
  // must not make a talk-only room (e.g. an ended room) look empty.
  const runAvailable = baseRows.some((r) => readReportData(r.meta));
  const runView = isOwner && viewMode === "run" && runAvailable;
  const visibleRows = baseRows.filter((row) => {
    const report = readReportData(row.meta);
    if (runView) {
      if (!report) return false;
      return !abnormalOnly || isAbnormalReport(report, (row.meta?.delivery as { ok?: boolean } | undefined)?.ok);
    }
    // 对话: bubbles + system-event rows. Fleet run rows are the owner's ops lane.
    return !report;
  });
  // Activity band (redesign-zhiyu-conversation): plain system events + receipts
  // collapse into one expandable band so the conversation is the main flow.
  // Actionable rows (approvals, route decisions) stay inline — they must not hide.
  const isPlainEvent = (row: StreamRow) =>
    isNonChatRow(row) &&
    !readReportData(row.meta) &&
    !["approval_pending", "approval_resolved", "route_decision"].includes(
      String((row.meta as Record<string, unknown> | null)?.event ?? ""),
    );
  const activityRows = runView ? [] : visibleRows.filter(isPlainEvent);
  const inlineRows = runView ? visibleRows : visibleRows.filter((r) => !isPlainEvent(r));
  const privateRows = rows.filter((r) => myMemberId && r.visibility === `private:${myMemberId}`);
  // Resolved approvals (wire-agui-into-zhiyu-room): a pending card hides its
  // 批准/拒绝 once a sibling approval_resolved for the same interrupt exists.
  // 已决答案：优先 meta.answer（choice/text 才有意义），老数据退化为布尔标签。
  const resolvedApprovals = new Map<string, unknown>();
  for (const r of rows) {
    const m = r.meta as Record<string, unknown> | null;
    if (m && m.event === "approval_resolved" && m.interruptId) {
      const ans = m.answer !== undefined && m.answer !== null ? m.answer : (m.approved ? t("zhiyuDecision.approved") : t("zhiyuDecision.rejected"));
      resolvedApprovals.set(String(m.interruptId), ans);
    }
  }

  const renderRow = (row: StreamRow) => {
            // A fleet report, when the bridge stamped its structured facts onto
            // the row (redesign-zhiyu-room-surfaces 3.1). Checked BEFORE the
            // non-chat branch: both are `kind=system`, but one is a scannable
            // work record and the other is a one-off event.
            const rd = readReportData(row.meta);
            if (rd) {
              return (
                <RunRow
                  key={row.seq}
                  seq={row.seq}
                  createdAt={row.createdAt}
                  data={rd}
                  deliveryOk={row.meta?.delivery && typeof row.meta.delivery === "object"
                    ? (row.meta.delivery as { ok?: boolean }).ok
                    : undefined}
                  expanded={expandedEvents.has(row.seq)}
                  onToggle={() => setExpandedEvents((s) => {
                    const n = new Set(s);
                    if (n.has(row.seq)) n.delete(row.seq); else n.add(row.seq);
                    return n;
                  })}
                />
              );
            }
            if (isNonChatRow(row)) {
              // Busy-vs-broken (clarify-zhiyu-guest-failure-copy) and the
              // showcase-room split both live in the shared catalog now, so
              // this page and the visitor page cannot drift apart.
              // 审批卡（wire-agui-into-zhiyu-room）：待批给「批准/拒绝」，已决显示结果。
              if (row.meta?.event === "approval_pending") {
                const interruptId = String(row.meta?.interruptId ?? "");
                // 形状由提议方声明，卡片按形状渲染（render-room-decisions-by-shape）。
                const shape = (row.meta?.decision as { schema?: Parameters<typeof DecisionCard>[0]["schema"] } | undefined)?.schema ?? null;
                return (
                  <DecisionCard
                    key={row.seq}
                    seq={row.seq}
                    schema={shape}
                    prompt={row.content?.trim() || String(row.meta?.reason ?? "")}
                    answer={resolvedApprovals.get(interruptId)}
                    busy={approvalBusy === interruptId}
                    error={approvalError}
                    onAnswer={(a) => void decideApproval(interruptId, a)}
                  />
                );
              }
              if (row.meta?.event === "approval_resolved") {
                return (
                  <div key={row.seq} className="my-1 px-1 text-xs text-muted-foreground" data-testid={`zy-approval-resolved-${row.seq}`}>
                    {t("common.withDetail", { label: row.meta?.approved ? t("zhiyuDecision.approved") : t("zhiyuDecision.rejected"), detail: String(row.meta?.display ?? "") })}
                  </div>
                );
              }
              const key = nonChatLabelKey(row);
              // The routing decision is the one event row that carries ACTIONS:
              // who it went to, why, and the two ways to correct it (6.1).
              if (key === "route_decision") {
                const basis = String(row.meta?.kind ?? "");
                const recipients = Array.isArray(row.meta?.recipients) ? row.meta.recipients : [];
                return (
                  <div key={row.seq} className="my-2 rounded-md border border-border/70 bg-muted/30 px-3 py-2 text-xs text-muted-foreground" data-testid={`zy-event-route_decision-${row.seq}`}>
                    <div className="text-foreground">
                      {t(`zhiyu.event.route_decision.${basis}`, {
                        defaultValue: t("zhiyu.event.route_decision.fallback"),
                        n: recipients.length,
                        to: recipients.join(t("common.listSeparator")),
                      })}
                    </div>
                    {row.meta?.reason ? <div className="mt-0.5">{String(row.meta.reason)}</div> : null}
                    {routeError && (
                      <div className="mt-1 text-status-failed" data-testid="zy-route-error">
                        {routeError}
                      </div>
                    )}
                    {isOwner && active && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 px-2 text-xs"
                          data-testid={`zy-route-cancel-${row.seq}`}
                          onClick={() => void cancelDispatch(row.seq)}
                        >
                          {t("zhiyu.event.route_action.cancel")}
                        </Button>
                        <Select unstyled
                          className="rounded-md border border-border bg-background px-2 py-1"
                          data-testid={`zy-route-target-${row.seq}`}
                          value={reassignTo}
                          onChange={(e) => setReassignTo(e.target.value)}
                        >
                          <option value="">{t("zhiyu.event.route_action.pickTarget")}</option>
                          {members
                            .filter((m) => m.kind === "agent")
                            .map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.display || m.ref}
                              </option>
                            ))}
                        </Select>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 px-2 text-xs"
                          disabled={!reassignTo}
                          data-testid={`zy-route-reassign-${row.seq}`}
                          onClick={() => void reassignDispatch(row.seq, reassignTo)}
                        >
                          {t("zhiyu.event.route_action.reassign")}
                        </Button>
                      </div>
                    )}
                  </div>
                );
              }
              // A non-chat row whose content IS the message (the guest
              // greeting, a fleet report, the IM delivery-failure sentence)
              // renders its text; meta-only rows keep the catalog label. A row
              // with neither never reaches here (nonChatVisible keeps it out).
              // Six classes must be tellable apart at a glance (design D3). The
              // receipt is deliberately LIGHTER than a system event: it is
              // process noise ("on it"), while a system event ("the room ended")
              // is a fact. Same for the pass marks — they are the quietest thing
              // in the stream on purpose.
              const isReceipt = key === "commander_receipt";
              const isQuiet = key === "pass" || key === "all_passed";
              // A timeline row, not a centred paragraph (redesign-zhiyu-room-
              // surfaces 1.1). These rows used to be `text-center` minimum-size
              // grey: each carries a 60-100 character sentence, and centred
              // wrapping over that length is unreadable — 171 of them in the
              // live room made a wall you could not scan. Left-aligned with a
              // fixed time gutter, a label, and a ONE-LINE summary; the full
              // text stays available by expanding (1.2).
              const body = row.content?.trim() ? row.content.trim() : t(`zhiyu.event.${key}`, nonChatLabelParams(row, t("common.listSeparator")));
              const isLong = body.length > 72;
              const expanded = expandedEvents.has(row.seq);
              return (
                <div
                  key={row.seq}
                  className={`px-1 py-1 text-xs ${
                    isQuiet ? "text-muted-foreground/60" : isReceipt ? "text-muted-foreground/70" : "text-muted-foreground"
                  }`}
                  data-testid={`zy-event-${key ?? String(row.meta?.event ?? "")}`}
                >
                  <div className="flex items-start gap-2">
                    <time
                      className="shrink-0 tabular-nums opacity-60"
                      dateTime={new Date(row.createdAt).toISOString()}
                    >
                      {clockOf(row.createdAt)}
                    </time>
                    <span aria-hidden="true" className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-muted-foreground/40" />
                    {isReceipt ? <span aria-hidden="true" className="shrink-0 opacity-60">·</span> : null}
                    {isLong && !expanded ? (
                      <Button variant="bare"
                        type="button"
                        className="min-w-0 truncate text-left hover:underline"
                        title={body}
                        onClick={() => setExpandedEvents((s) => new Set(s).add(row.seq))}
                        data-testid={`zy-event-expand-${row.seq}`}
                      >
                        {body}
                      </Button>
                    ) : (
                      <span className="min-w-0 whitespace-pre-wrap break-words">{body}</span>
                    )}
                    {isLong && expanded ? (
                      <Button variant="bare"
                        type="button"
                        className="shrink-0 whitespace-nowrap opacity-60 hover:opacity-100"
                        onClick={() => setExpandedEvents((s) => { const n = new Set(s); n.delete(row.seq); return n; })}
                      >
                        {t("zhiyu.room.collapseEvent")}
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            }
            return (
              <div
                key={row.seq}
                className={`group mb-3 flex items-end gap-2 ${row.kind === "agent" ? "" : "flex-row-reverse"} ${
                  highlightSeq === row.seq ? "rounded-xl bg-primary/5 p-2 ring-2 ring-primary/40" : ""
                }`}
                data-testid={`zy-msg-${row.seq}`}
                data-highlighted={highlightSeq === row.seq ? "true" : undefined}
              >
                {row.kind === "agent" ? (
                  <span aria-hidden="true" className="mb-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full bg-muted text-[11px] font-medium text-muted-foreground">
                    {(label(row) || "·").trim().slice(0, 1).toUpperCase()}
                  </span>
                ) : null}
                <MessageBubble
                  role={row.kind === "agent" ? "assistant" : "user"}
                  className={`max-w-[min(75%,40rem)] px-3.5 py-2 ${
                    row.kind === "agent"
                      ? "[&_p]:my-1 [&_p]:leading-relaxed [&_p:empty]:hidden [&_li]:my-0.5 [&_h1]:my-1 [&_h2]:my-1 [&_h3]:my-1"
                      : ""
                  }`}
                >
                  <div className={`mb-0.5 text-[10px] ${row.kind === "agent" ? "text-muted-foreground" : "text-chat-user-bubble-foreground/60"}`}>
                    {label(row)}
                    {row.kind === "human" && sourceChannelOf(row.meta) ? (
                      <span
                        className="ml-1.5 rounded px-1 py-px text-[9px] font-medium bg-chat-user-bubble-foreground/10 text-chat-user-bubble-foreground/80"
                        data-testid={`zy-source-${row.seq}`}
                        title={sourceChannelOf(row.meta)}
                      >
                        {sourceChannelLabel(row.meta, t)}
                      </span>
                    ) : null}
                    {row.pinned ? (
                      <span
                        className={`ml-1.5 rounded px-1 py-px text-[9px] font-medium ${
                          row.kind === "agent"
                            ? "bg-primary/12 text-primary"
                            : "bg-chat-user-bubble-foreground/10 text-chat-user-bubble-foreground"
                        }`}
                        data-testid={`zy-pinned-badge-${row.seq}`}
                      >
                        {t(row.pinKind === "important" ? "zhiyu.topics.badgeImportant" : "zhiyu.topics.badgeConclusion")}
                      </span>
                    ) : null}
                  </div>
                  {/* Markdown, not pre-wrap: agents answer in Markdown and the
                      room used to show its raw syntax (zhiyu-room-attachments). */}
                  <RoomMessageBody text={row.kind === "agent" ? row.content.replace(/\r\n/g, "\n").replace(/\n{2,}/g, "\n") : row.content} />
                  {row.kind === "agent" && Array.isArray(row.meta?.knowledgeRefs) && row.meta.knowledgeRefs.length ? (
                    <div className="mt-1 flex flex-wrap gap-1" data-testid={`zy-knowledge-refs-${row.seq}`}>
                      <span className="text-xs text-muted-foreground">{t("zhiyu.room.knowledgeRefs")}</span>
                      {row.meta.knowledgeRefs.map((id: unknown) => (
                        <a
                          key={String(id)}
                          data-testid="zy-knowledge-ref"
                          href={`/knowledge?page=${encodeURIComponent(String(id))}`}
                          className="text-xs text-primary underline-offset-2 hover:underline"
                        >
                          {String(id).split("/").pop() || String(id)}
                        </a>
                      ))}
                    </div>
                  ) : null}
                  {row.kind === "agent" && String(row.content ?? "").trim() ? (
                    <div className="mt-1 flex flex-wrap items-center justify-start gap-3">
                      <Button variant="bare"
                        type="button"
                        data-testid={`zy-speak-${row.seq}`}
                        data-state={speakBusy === row.seq ? "loading" : "idle"}
                        onClick={() => void speakRow(row)}
                        disabled={speakBusy !== null}
                        className="text-xs text-muted-foreground underline-offset-2 hover:underline disabled:opacity-50"
                      >
                        {speakBusy === row.seq ? t("zhiyu.room.speaking") : t("zhiyu.room.speak")}
                      </Button>
                      {promoted[row.seq] ? (
                        <span className="text-xs text-success" data-testid={`zy-decision-submitted-${row.seq}`}>
                          {t("zhiyu.room.decisionSubmitted", { id: promoted[row.seq] })}
                        </span>
                      ) : room?.fleetId && isOwner ? (
                        <Button variant="bare"
                          type="button"
                          data-testid={`zy-to-decision-${row.seq}`}
                          data-state={decisionBusy === row.seq ? "loading" : "idle"}
                          onClick={() => void promoteRow(row)}
                          disabled={decisionBusy !== null}
                          className="text-xs text-muted-foreground underline-offset-2 hover:underline disabled:opacity-50"
                        >
                          {decisionBusy === row.seq ? t("zhiyu.room.decisionSubmitting") : t("zhiyu.room.toDecision")}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                  {isTopic && isOwner && row.kind === "agent" && extractSuggestedConclusion(row.content) && !(row.pinned && row.pinKind === "conclusion") ? (
                    <div className="mt-1.5 flex flex-wrap items-center gap-2" data-testid={`zy-suggested-conclusion-${row.seq}`}>
                      <button
                        type="button"
                        data-testid={`zy-adopt-conclusion-${row.seq}`}
                        data-state={adoptBusy === row.seq ? "loading" : "idle"}
                        disabled={adoptBusy !== null}
                        onClick={() => void adoptConclusion(row)}
                        className="inline-flex min-h-7 items-center rounded-md border border-primary/40 bg-primary/10 px-2 py-1 text-xs font-medium text-primary hover:bg-primary/15 disabled:opacity-50"
                      >
                        {adoptBusy === row.seq ? t("zhiyu.topics.adoptingConclusion") : t("zhiyu.topics.adoptConclusion")}
                      </button>
                      <span className="text-[11px] text-muted-foreground">{t("zhiyu.topics.suggestedConclusion")}</span>
                    </div>
                  ) : null}
                  {isTopic && isOwner && (row.kind === "human" || row.kind === "agent") && String(row.content ?? "").trim() ? (
                    <div className="mt-1 flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        data-testid={`zy-pin-${row.seq}`}
                        onClick={() => void togglePin(row, "conclusion")}
                        className={`text-xs underline-offset-2 hover:underline ${
                          row.kind === "agent"
                            ? "text-muted-foreground hover:text-foreground"
                            : "text-chat-user-bubble-foreground/65 hover:text-chat-user-bubble-foreground"
                        }`}
                      >
                        {row.pinned
                          ? row.pinKind === "important"
                            ? t("zhiyu.topics.unpinImportant")
                            : t("zhiyu.topics.unpin")
                          : t("zhiyu.topics.pin")}
                      </button>
                      {!row.pinned ? (
                        <button
                          type="button"
                          data-testid={`zy-pin-important-${row.seq}`}
                          onClick={() => void togglePin(row, "important")}
                          className={`text-xs underline-offset-2 hover:underline ${
                            row.kind === "agent"
                              ? "text-muted-foreground hover:text-foreground"
                              : "text-chat-user-bubble-foreground/65 hover:text-chat-user-bubble-foreground"
                          }`}
                        >
                          {t("zhiyu.topics.pinImportant")}
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                  {row.meta?.attachment ? (
                    <AttachmentRowCard
                      roomId={roomId}
                      meta={row.meta.attachment as { id: string; name: string; mime?: string; bytes?: number; status?: "ready" | "extracting" | "opaque" | "failed" }}
                    />
                  ) : null}
                </MessageBubble>
              </div>
            );  };

  return (
    <div className="flex h-full min-h-0" data-testid="zhiyu-room">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between gap-3 border-b border-border/70 px-4 py-3">
          <div className="flex min-w-0 items-center gap-3">
            <span
              aria-hidden="true"
              className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary/12 text-sm font-semibold text-primary"
            >
              {(room?.title || roomId || "·").trim().slice(0, 1).toUpperCase()}
            </span>
            <div className="min-w-0">
              <h1 className="truncate text-[15px] font-semibold leading-tight text-foreground">{room?.title || roomId}</h1>
              <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${active ? "bg-status-running" : "bg-muted-foreground"}`} aria-hidden="true" />
                <span className="truncate">
                  {t("zhiyu.room.headerMeta", { cap: room?.effectiveReplyCap ?? "—", status: t(`zhiyu.status.${room?.status ?? "active"}`) })}
                </span>
              </div>
            </div>
          </div>
          {/* One header entry point; actions live inside (D3). Testids preserved. */}
          <div className="relative shrink-0">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setMenuOpen((v) => !v)}
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              aria-label={t("zhiyu.room.menu")}
              data-testid="zhiyu-room-menu"
            >
              ⋯
            </Button>
            {menuOpen && (
              <>
                <Button variant="bare" type="button" className="fixed inset-0 z-40 cursor-default" aria-hidden="true" tabIndex={-1} onClick={() => setMenuOpen(false)} />
                <div className="absolute right-0 top-full z-50 mt-1 w-48 rounded-md border bg-popover p-1 text-popover-foreground shadow-md" role="menu" data-testid="zhiyu-room-menu-panel">
                  <Button variant="bare" type="button" role="menuitem" className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-sm hover:bg-muted" data-testid="zhiyu-voice-toggle" data-state={voiceOn ? "on" : "off"} onClick={() => { toggleVoiceOn(); setMenuOpen(false); }}>
                    {voiceOn ? t("zhiyu.room.voiceOn") : t("zhiyu.room.voiceOff")}
                  </Button>
                  <Button variant="bare" type="button" role="menuitem" className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-sm hover:bg-muted" data-testid="zhiyu-private-toggle" onClick={() => { setPrivateOpen((v) => !v); setMenuOpen(false); }}>
                    {t("zhiyu.room.privateWindow")}{privateRows.length ? ` (${privateRows.length})` : ""}
                  </Button>
                  {active && (
                    <Button variant="bare" type="button" role="menuitem" className="w-full rounded px-2 py-1.5 text-left text-sm hover:bg-muted" data-testid="zhiyu-invite-open" onClick={() => { setInviteOpen(true); setMenuOpen(false); }}>
                      {t("zhiyu.room.invite")}
                    </Button>
                  )}
                  {isOwner && (
                    <Button variant="bare" type="button" role="menuitem" className="w-full rounded px-2 py-1.5 text-left text-sm hover:bg-muted" data-testid="zhiyu-settings-open" onClick={() => { setSettingsOpen(true); setMenuOpen(false); }}>
                      {t("zhiyu.room.settings")}
                    </Button>
                  )}
                </div>
              </>
            )}
          </div>
        </header>

        {isTopic ? (
          <TopicPanel
            roomId={roomId}
            isOwner={isOwner}
            refreshKey={topicVersion}
            onJumpToSeq={jumpToSeq}
            onTopicUpdated={() => void load()}
          />
        ) : null}

        {error && <div className="mx-4 mt-2 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</div>}

        {/* Connection honesty (fix-zhiyu-room-live-stream 3.1). A room that
            silently stops receiving looks exactly like a room where nobody is
            talking — that ambiguity is what turned a stream bug into "my
            message didn't arrive". Say it, quietly, above the flow. */}
        {active && !streamOpen && (
          <div className="mx-4 mt-2 rounded-md border border-border bg-muted px-3 py-1.5 text-xs text-muted-foreground" data-testid="zhiyu-stream-offline">
            {t("zhiyu.room.streamOffline")}
          </div>
        )}

        {/* The window is bounded (zhiyu-room-session-scope 3.4). Saying so is the
            difference between "the agent forgot" and "the agent was never given
            that part" — the reader deserves to know which. Quiet, above the
            flow: it is a fact about the room, not an error. */}
        {rows.length > (room?.contextWindow ?? 40) && (
          <div className="mx-4 mt-2 text-center text-xs text-muted-foreground" data-testid="zhiyu-window-hint">
            {t("zhiyu.room.windowTruncated")}
          </div>
        )}

        {/* Stream view switch (redesign-zhiyu-room-surfaces 4.1). A room this
            size mixes 150+ work records with a handful of spoken lines; without
            a cut the reader has to scroll past the machinery to find a person.
            Sits above the flow, quiet — it filters, it does not announce. */}
        {/* Owner view switch (D2): 对话 | 运行. Members get no switch. */}
        <div className="flex items-center gap-1 px-4 pt-2 text-xs" data-testid="zhiyu-stream-filter">
          {isOwner
            ? (runAvailable ? (["talk", "run"] as const) : (["talk"] as const)).map((k) => (
                <Button variant="bare"
                  key={k}
                  type="button"
                  onClick={() => chooseView(k)}
                  data-testid={`zhiyu-view-${k}`}
                  data-state={viewMode === k ? "on" : "off"}
                  className={`inline-flex h-7 items-center rounded px-2 ${
                    viewMode === k ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {t(`zhiyu.room.view.${k}`)}
                </Button>
              ))
            : null}
          {runView ? (
            <label className="ml-1 flex cursor-pointer items-center gap-1 text-muted-foreground" data-testid="zhiyu-filter-abnormal-only">
              <Checkbox unstyled className="h-3 w-3" checked={abnormalOnly} onChange={(e) => setAbnormalOnly(e.target.checked)} />
              {t("zhiyu.room.filter.abnormalOnly")}
            </label>
          ) : null}
          {runView ? (
            <span className="ml-auto tabular-nums text-muted-foreground/60" data-testid="zhiyu-filter-count">
              {visibleRows.length}/{baseRows.filter((r) => readReportData(r.meta)).length}
            </span>
          ) : null}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3" data-testid="zhiyu-stream">
          {hasOlder && (
            <div className="mb-2 flex justify-center">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void loadEarlier()}
                disabled={loadingOlder}
                data-testid="zhiyu-load-earlier"
              >
                {loadingOlder ? t("zhiyu.room.loadingEarlier") : t("zhiyu.room.loadEarlier")}
              </Button>
            </div>
          )}
          {!streamOpen && visibleRows.length === 0 && (
            <div className="flex flex-col gap-2 py-4" data-testid="zhiyu-stream-loading">
              <Skeleton className="h-10 w-3/5" />
              <Skeleton className="ml-auto h-10 w-2/5" />
              <Skeleton className="h-10 w-1/2" />
            </div>
          )}
          {/* A filter that hides everything must SAY so (redesign-zhiyu-room-
              surfaces 7.5). Measured on the live room 2026-11-25: switching to
              「运行」 in a room with no fleet reports left the stream completely
              blank while the counter read 0/4 — indistinguishable from a broken
              stream. The message depends on WHY it is empty: nothing of that
              kind at all, versus everything filtered out by 「只看异常」. */}
          {visibleRows.length === 0 &&
          baseRows.some((r) => (runView ? Boolean(readReportData(r.meta)) : !readReportData(r.meta))) ? (
            <p className="py-6 text-center text-xs text-muted-foreground" data-testid="zhiyu-stream-empty">
              {runView && abnormalOnly
                ? t("zhiyu.room.empty.noAbnormal")
                : t(`zhiyu.room.empty.${runView ? "run" : "talk"}`)}
            </p>
          ) : null}
          {streamOpen && visibleRows.length === 0 && baseRows.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 py-20 text-center" data-testid="zhiyu-stream-welcome">
              <span aria-hidden="true" className="grid h-14 w-14 place-items-center rounded-2xl bg-primary/10 text-primary">
                <MessagesSquare className="h-6 w-6" />
              </span>
              <p className="text-base font-semibold text-foreground">{t("zhiyu.room.spaceEmpty.title")}</p>
              <p className="max-w-xs text-sm leading-6 text-muted-foreground">{t("zhiyu.room.spaceEmpty.hint")}</p>
            </div>
          ) : null}
          {runView ? (
            visibleRows.map(renderRow)
          ) : (
            <>
              {activityRows.length > 0 ? (
                <details className="mb-3 rounded-lg border border-border/70 bg-card/60 px-3 py-1.5" data-testid="zhiyu-activity">
                  <summary className="flex cursor-pointer select-none items-center gap-2 text-xs text-muted-foreground">
                    <span className="font-medium">{t("zhiyu.room.activity", { n: activityRows.length })}</span>
                    {activityRows.some((r) => /异常|失败|error|fail/i.test(String(r.content ?? ""))) ? (
                      <span className="rounded-full bg-warning/15 px-1.5 text-[10px] text-warning">{t("zhiyu.room.activityAbnormal")}</span>
                    ) : null}
                  </summary>
                  <div className="mt-1 space-y-0.5">{activityRows.map(renderRow)}</div>
                </details>
              ) : null}
              {inlineRows.map(renderRow)}
            </>
          )}
          {!runView && Object.values(overlays).map((o) => (
            <div key={o.memberId} className="mb-3 flex" data-testid="zy-overlay">
              <MessageBubble role="assistant" className="max-w-[75%] px-3.5 py-2 opacity-80">
                <div className="mb-0.5 text-xs text-muted-foreground">
                  {o.display} · {t("zhiyu.room.answering")}
                  {/* A room seat can take 5–30s; silence reads as broken. */}
                  {(() => {
                    const waited = Math.max(0, Math.round((nowMs - o.startedAt) / 1000));
                    if (waited < 3) return null;
                    return waited >= 15 ? t("zhiyu.room.waitedLong", { seconds: waited }) : t("zhiyu.room.waited", { seconds: waited });
                  })()}
                </div>
                <div className="whitespace-pre-wrap break-words">{o.text || "…"}</div>
              </MessageBubble>
            </div>
          ))}
          <div ref={bottomRef} />
        </div>

        {!runView && (
          <MeetingPanel roomId={roomId} onError={(m) => setError(m)} onRecordMine={(ctx) => setRecordCtx(ctx)} />
        )}

        {/* Meeting mode of the capture lane (meeting-capture-client-wiring, D4):
            the panel gives the entry, the lane still owns recording, slicing and
            retry. Keyed by meeting so a second meeting starts a fresh session. */}
        <CaptureSession
          open={recordCtx !== null}
          onOpenChange={(o) => {
            if (!o) setRecordCtx(null);
          }}
          meetingId={recordCtx?.meetingId}
          meetingRoomId={recordCtx?.roomId}
        />

        {!runView && privateOpen && (
          <div className="border-t bg-muted/30 px-4 py-3" data-testid="zhiyu-private-panel">
            <h3 className="mb-2 text-xs font-medium">{t("zhiyu.room.privateWindow")}</h3>
            {privateRows.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t("zhiyu.room.privateEmpty")}</p>
            ) : (
              <ul className="max-h-40 space-y-1.5 overflow-y-auto text-sm">
                {privateRows.map((row) => (
                  <li key={row.seq} className="rounded-md bg-background px-2.5 py-1.5">
                    <span className="mr-2 text-xs text-muted-foreground">{label(row)}</span>
                    {row.content}
                  </li>
                ))}
              </ul>
            )}
            {me && me.kind === "user" && (
              <div className="mt-2 flex gap-2" data-testid="zhiyu-private-composer">
                <Input
                  value={privateDraft}
                  onChange={(e) => setPrivateDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void sendPrivate();
                    }
                  }}
                  placeholder={t("zhiyu.room.privatePlaceholder")}
                  className="h-8 text-sm"
                />
                <Button size="sm" onClick={() => void sendPrivate()} disabled={privateBusy || !privateDraft.trim()}>
                  {privateBusy ? "…" : t("zhiyu.room.send")}
                </Button>
              </div>
            )}
          </div>
        )}

        {active && !runView && (
          <div className="relative border-t p-3">
            {mentionCandidates.length > 0 && (
              <div className="absolute bottom-full left-3 mb-1 w-64 rounded-md border bg-popover p-1 shadow-md" data-testid="zy-mentions">
                {mentionCandidates.map((m) => (
                  <Button variant="bare" key={m.id} type="button" className="block w-full rounded-md px-2 py-1 text-left text-sm hover:bg-muted" onClick={() => completeMention(m.display)}>
                    @{m.display} <span className="text-xs text-muted-foreground">{m.kind === "facade" ? `(${m.onBehalfOf})` : m.ref}</span>
                  </Button>
                ))}
              </div>
            )}
            <RoomComposer
              roomId={roomId}
              allowVoice
              // Controlled: the mention picker above reads `composer`, and
              // inserting a candidate only lands if the composer renders it.
              // Left uncontrolled, `composer` stays "" forever — the picker
              // never opens and @ is type-only.
              value={composer}
              onChange={setComposer}
              placeholder={t("zhiyu.room.composerPlaceholder")}
              sendLabel={t("zhiyu.room.send")}
              onSend={(text) => send(text)}
              uploadOne={uploadOne}
            />
          </div>
        )}
      </div>

      <RoomRoster members={members} myMemberId={myMemberId} me={me} isOwner={isOwner} active={active} seatCatalog={seatCatalog} roomId={roomId} act={act} />

      <Dialog open={inviteOpen} onOpenChange={setInviteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("zhiyu.invite.title")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="flex gap-2">
              {(["user", "facade", "agent"] as const).map((k) => (
                <Button key={k} size="sm" variant={inviteForm.kind === k ? "default" : "outline"} onClick={() => setInviteForm((f) => ({ ...f, kind: k }))}>
                  {t(`zhiyu.kind.${k}`)}
                </Button>
              ))}
            </div>
            <div className="space-y-1.5">
              <Label>{inviteForm.kind === "user" ? t("zhiyu.invite.refUser") : t("zhiyu.invite.refAgent")}</Label>
              <Input value={inviteForm.ref} onChange={(e) => setInviteForm((f) => ({ ...f, ref: e.target.value }))} placeholder={inviteForm.kind === "user" ? "someone@corp.com" : "pack-id:agent-id"} />
            </div>
            {inviteForm.kind !== "user" && (
              <div className="space-y-1.5">
                <Label>{t("zhiyu.invite.onBehalfOf")}</Label>
                <Input value={inviteForm.onBehalfOf} onChange={(e) => setInviteForm((f) => ({ ...f, onBehalfOf: e.target.value }))} placeholder="owner@corp.com" />
              </div>
            )}
            <div className="space-y-1.5">
              <Label>{t("zhiyu.invite.display")}</Label>
              <Input value={inviteForm.display} onChange={(e) => setInviteForm((f) => ({ ...f, display: e.target.value }))} placeholder={t("zhiyu.invite.displayPlaceholder")} />
            </div>
            <div className="space-y-1.5">
              <Label>{t("zhiyu.invite.historyGrant")}</Label>
              <div className="flex gap-2">
                {(["join_from", "full"] as const).map((g) => (
                  <Button key={g} size="sm" variant={inviteForm.historyGrant === g ? "default" : "outline"} onClick={() => setInviteForm((f) => ({ ...f, historyGrant: g }))}>
                    {t(`zhiyu.invite.grant.${g}`)}
                  </Button>
                ))}
              </div>
            </div>
            <Button className="w-full" onClick={() => void invite()} data-testid="zhiyu-invite-submit">
              {t("zhiyu.invite.submit")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <ControlDeck open={settingsOpen} onOpenChange={setSettingsOpen} roomId={roomId} navigate={navigate} isOwner={isOwner} active={active} jcall={jcall} act={act} load={load} setError={setError} capForm={capForm} setCapForm={setCapForm} budgetForm={budgetForm} setBudgetForm={setBudgetForm} billingModeForm={billingModeForm} setBillingModeForm={setBillingModeForm} sessionScopeForm={sessionScopeForm} setSessionScopeForm={setSessionScopeForm} endOpen={endOpen} setEndOpen={setEndOpen} widgetStatus={widgetStatus} widgetDomainInput={widgetDomainInput} setWidgetDomainInput={setWidgetDomainInput} widgetBusy={widgetBusy} widgetEnable={widgetEnable} widgetAction={widgetAction} widgetIssued={widgetIssued} shareUrl={shareUrl} copyText={copyText} widgetNote={widgetNote} fleetSubs={fleetSubs} fleetIdDraft={fleetIdDraft} setFleetIdDraft={setFleetIdDraft} summonPlan={summonPlan} setSummonPlan={setSummonPlan} summonResult={summonResult} setSummonResult={setSummonResult} reloadFleetSubs={reloadFleetSubs} memOpen={memOpen} setMemOpen={setMemOpen} memLoading={memLoading} memOff={memOff} memEntries={memEntries} />
    </div>
  );
}
