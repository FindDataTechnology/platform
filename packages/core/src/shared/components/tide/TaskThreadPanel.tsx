// TaskThreadPanel — the per-card conversation (openspec: facet-task-conversations).
//
// Slack's skeleton is list → open thread; the board already carries a taskId
// on every row, so the thread opens INLINE on a card instead of a new page.
// Messages come from GET /api/tide/tasks/:id/thread (facet's own threads.db),
// the ledger stays its own read face — this panel never merges the two server
// side; the header shows the thread state (owner, unread) only.
//
// Write posture: the server answers 403 write_face_hosted on a hosted
// deployment; the panel then renders the composer DISABLED with the reason
// (the multi-agent-surface B convention) instead of pretending.
//
// While an AI turn is running the panel polls (3s). Reply turns are
// background on the server (the POST answers 202 immediately), so polling is
// the honest transport until a thread has its own stream.

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
// Renderer components come from the web tree's chat-kit (the same imports the
// sibling ConversationTranscript uses): the published package ships fd-* CSS
// classes that neither host imports, so its bubbles would render unstyled here.
import { MessageBubble } from "@platform/core/shared/components/chat-kit/MessageBubble";
import { ComposerShell } from "@platform/core/shared/components/chat-kit/ComposerShell";
import { Button } from "@platform/core/shared/components/ui/button";

interface ThreadMessage {
  id: number;
  taskId: string;
  kind: "human" | "ai" | "system";
  author: string;
  body: string;
  meta: Record<string, unknown> | null;
  createdAt: number;
}

interface ThreadState {
  taskId: string;
  ownerKind: "human" | "ai" | "unassigned";
  ownerRef: string | null;
  lastReadCursor: number;
  updatedAt: number | null;
}

interface ThreadHandoff {
  id: number;
  taskId: string;
  status: "waiting" | "assigned" | "returned" | "closed";
  ticketId: string;
  requestedBy: string | null;
  agentRef: string | null;
  assignee?: string | null;
  assignedBy?: string | null;
  note: string | null;
  conclusion?: string | null;
  closedBy?: string | null;
  closedAt?: number | null;
}

interface ThreadResponse {
  ok: boolean;
  taskId?: string;
  state?: ThreadState;
  handoff?: ThreadHandoff | null;
  messages?: ThreadMessage[];
  turnRunning?: boolean;
  code?: string;
  error?: { reason?: string };
}

const activeHandoff = (h: ThreadHandoff | null | undefined) =>
  h && (h.status === "waiting" || h.status === "assigned") ? h : null;

const POLL_MS = 3000;

export function TaskThreadPanel({ taskId, onClose }: { taskId: string; onClose?: () => void }) {
  const { t } = useTranslation();
  const [messages, setMessages] = useState<ThreadMessage[] | null>(null);
  const [state, setState] = useState<ThreadState | null>(null);
  const [handoff, setHandoff] = useState<ThreadHandoff | null>(null);
  const [turnRunning, setTurnRunning] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [hosted, setHosted] = useState(false);
  const [draft, setDraft] = useState("");
  const [assigneeDraft, setAssigneeDraft] = useState("");
  const [conclusionDraft, setConclusionDraft] = useState("");
  const [sending, setSending] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef(0);

  const load = useCallback(async () => {
    setErr(null);
    try {
      const r = await fetch(`/api/tide/tasks/${encodeURIComponent(taskId)}/thread?all=1`, { cache: "no-store" });
      const body = (await r.json().catch(() => null)) as ThreadResponse | null;
      if (!body) {
        setErr(`HTTP ${r.status}`);
        return;
      }
      if (!body.ok) {
        setErr(body.error?.reason ?? body.code ?? `HTTP ${r.status}`);
        return;
      }
      setMessages(body.messages ?? []);
      setState(body.state ?? null);
      setHandoff(body.handoff ?? null);
      setTurnRunning(body.turnRunning === true);
      const last = (body.messages ?? []).at(-1);
      if (last && last.id > cursorRef.current) {
        cursorRef.current = last.id;
        // Read cursor advance is itself a write — only attempt when local.
        void fetch(`/api/tide/tasks/${encodeURIComponent(taskId)}/thread/read`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ cursor: last.id }),
        }).catch(() => {});
      }
    } catch {
      setErr("network");
    }
  }, [taskId]);

  useEffect(() => {
    setMessages(null);
    cursorRef.current = 0;
    void load();
  }, [load]);

  // Poll while a turn is in flight or a human handoff is active (waiting for
  // an agent, or assigned and the customer is waiting for the agent's reply) —
  // an idle thread costs nothing.
  const handoffLive = handoff?.status === "waiting" || handoff?.status === "assigned";
  useEffect(() => {
    if (!turnRunning && !handoffLive) return;
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [turnRunning, handoffLive, load]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "nearest" });
  }, []);

  const send = useCallback(async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    setDraft("");
    try {
      const r = await fetch(`/api/tide/tasks/${encodeURIComponent(taskId)}/thread`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, clientMsgId: crypto.randomUUID() }),
      });
      const body = (await r.json().catch(() => null)) as (ThreadResponse & { reply?: { state?: string } }) | null;
      if (r.status === 403 || body?.code === "write_face_hosted") {
        setHosted(true);
        setDraft(text);
        return;
      }
      if (!body?.ok) {
        setErr(body?.error?.reason ?? body?.code ?? `HTTP ${r.status}`);
        setDraft(text);
        return;
      }
      if (body.reply?.state === "running") setTurnRunning(true);
      await load();
    } catch {
      setErr("network");
      setDraft(text);
    } finally {
      setSending(false);
    }
  }, [draft, sending, taskId, load]);

  const requestHandoff = useCallback(async () => {
    try {
      const r = await fetch(`/api/tide/tasks/${encodeURIComponent(taskId)}/thread/handoff`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      const body = (await r.json().catch(() => null)) as (ThreadResponse & { mode?: string }) | null;
      if (r.status === 403 || body?.code === "write_face_hosted") {
        setHosted(true);
        return;
      }
      if (!body?.ok) {
        setErr(body?.error?.reason ?? body?.code ?? `HTTP ${r.status}`);
        return;
      }
      await load();
    } catch {
      setErr("network");
    }
  }, [taskId, load]);

  const assignTicket = useCallback(async () => {
    const assignee = assigneeDraft.trim();
    if (!assignee) return;
    try {
      const r = await fetch(`/api/tide/tasks/${encodeURIComponent(taskId)}/thread/ticket/assign`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ assignee }),
      });
      const body = (await r.json().catch(() => null)) as (ThreadResponse & { ticket?: ThreadHandoff }) | null;
      if (r.status === 403 || body?.code === "write_face_hosted") {
        setHosted(true);
        return;
      }
      if (!body?.ok) {
        setErr(body?.error?.reason ?? body?.code ?? `HTTP ${r.status}`);
        return;
      }
      setAssigneeDraft("");
      await load();
    } catch {
      setErr("network");
    }
  }, [assigneeDraft, taskId, load]);

  const closeTicket = useCallback(async () => {
    const conclusion = conclusionDraft.trim();
    if (!conclusion) return;
    try {
      const r = await fetch(`/api/tide/tasks/${encodeURIComponent(taskId)}/thread/ticket/close`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ conclusion }),
      });
      const body = (await r.json().catch(() => null)) as (ThreadResponse & { ticket?: ThreadHandoff }) | null;
      if (r.status === 403 || body?.code === "write_face_hosted") {
        setHosted(true);
        return;
      }
      if (!body?.ok) {
        setErr(body?.error?.reason ?? body?.code ?? `HTTP ${r.status}`);
        return;
      }
      setConclusionDraft("");
      await load();
    } catch {
      setErr("network");
    }
  }, [conclusionDraft, taskId, load]);

  const setOwner = useCallback(
    async (kind: "claim" | "release") => {
      try {
        const r = await fetch(`/api/tide/tasks/${encodeURIComponent(taskId)}/thread/${kind}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        });
        if (r.status === 403) {
          setHosted(true);
          return;
        }
        await load();
      } catch {
        setErr("network");
      }
    },
    [taskId, load],
  );

  const bubbleRole = (m: ThreadMessage) =>
    m.kind === "human" ? "user" : "assistant";

  return (
    <div className="mt-2 space-y-2 rounded border border-border/60 bg-muted/20 p-2" data-testid={`facet-task-thread-${taskId}`}>
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
        <span className="font-medium text-foreground">{t("facetFleets.humanBoard.threadTitle")}</span>
        {state ? (
          <span data-testid="facet-task-thread-owner">
            {t("facetFleets.humanBoard.threadOwner")}: {state.ownerKind}
            {state.ownerRef ? ` · ${state.ownerRef}` : ""}
          </span>
        ) : null}
        {turnRunning ? (
          <span className="text-amber-600" data-testid="facet-task-thread-running">
            {t("facetFleets.humanBoard.threadRunning")}
          </span>
        ) : null}
        <span className="ml-auto flex gap-1">
          {!activeHandoff(handoff) ? (
            <Button size="xs" variant="outline" disabled={hosted} onClick={() => void requestHandoff()} data-testid="facet-task-thread-handoff">
              {t("facetFleets.humanBoard.threadHandoff")}
            </Button>
          ) : null}
          {state?.ownerKind !== "human" ? (
            <Button size="xs" variant="outline" disabled={hosted} onClick={() => void setOwner("claim")} data-testid="facet-task-thread-claim">
              {t("facetFleets.humanBoard.threadClaim")}
            </Button>
          ) : (
            <Button size="xs" variant="outline" disabled={hosted} onClick={() => void setOwner("release")} data-testid="facet-task-thread-release">
              {t("facetFleets.humanBoard.threadRelease")}
            </Button>
          )}
          {onClose ? (
            <Button size="xs" variant="outline" onClick={onClose} aria-label="close" data-testid="facet-task-thread-close">
              ✕
            </Button>
          ) : null}
        </span>
      </div>

      {handoff?.status === "waiting" ? (
        <p className="text-[11px] text-amber-600" data-testid="facet-task-thread-handoff-status">
          {t("facetFleets.humanBoard.threadHandoffWaiting", { id: handoff.ticketId ?? handoff.id })}
        </p>
      ) : handoff?.status === "assigned" ? (
        <p className="text-[11px] text-emerald-600" data-testid="facet-task-thread-handoff-status">
          {t("facetFleets.humanBoard.threadHandoffAssigned", { agent: handoff.agentRef ?? "human" })}
        </p>
      ) : handoff?.status === "closed" ? (
        <p className="text-[11px] text-slate-600" data-testid="facet-task-thread-ticket-closed">
          {t("facetFleets.humanBoard.threadTicketClosed", {
            id: handoff.ticketId ?? handoff.id,
            conclusion: handoff.conclusion ?? "",
            operator: handoff.closedBy ?? "—",
          })}
        </p>
      ) : null}

      {!hosted && handoff?.status !== "closed" ? (
        <div className="flex flex-wrap items-center gap-1" data-testid="facet-task-thread-ticket-controls">
          <input
            className="rounded border border-border/60 bg-background px-1.5 py-0.5 text-[11px]"
            value={assigneeDraft}
            placeholder={t("facetFleets.humanBoard.threadTicketAssignPlaceholder")}
            onChange={(e) => setAssigneeDraft(e.target.value)}
            data-testid="facet-task-thread-assign-input"
          />
          <Button
            size="xs"
            variant="outline"
            disabled={!assigneeDraft.trim()}
            onClick={() => void assignTicket()}
            data-testid="facet-task-thread-assign-btn"
          >
            {t("facetFleets.humanBoard.threadTicketAssign")}
          </Button>
          {activeHandoff(handoff) ? (
            <>
              <input
                className="rounded border border-border/60 bg-background px-1.5 py-0.5 text-[11px]"
                value={conclusionDraft}
                placeholder={t("facetFleets.humanBoard.threadTicketClosePlaceholder")}
                onChange={(e) => setConclusionDraft(e.target.value)}
                data-testid="facet-task-thread-close-input"
              />
              <Button
                size="xs"
                variant="outline"
                disabled={!conclusionDraft.trim()}
                onClick={() => void closeTicket()}
                data-testid="facet-task-thread-close-btn"
              >
                {t("facetFleets.humanBoard.threadTicketClose")}
              </Button>
            </>
          ) : null}
        </div>
      ) : null}

      {err ? (
        <p className="text-[11px] text-destructive" data-testid="facet-task-thread-error">
          {t("facetFleets.humanBoard.errorRead")}: {err}
        </p>
      ) : messages === null ? (
        <p className="text-[11px] text-muted-foreground">…</p>
      ) : messages.length === 0 ? (
        <p className="text-[11px] text-muted-foreground" data-testid="facet-task-thread-empty">
          {t("facetFleets.humanBoard.threadEmpty")}
        </p>
      ) : (
        <div className="max-h-72 space-y-1.5 overflow-y-auto" data-testid="facet-task-thread-messages">
          {messages.map((m) => (
            <MessageBubble key={m.id} role={bubbleRole(m)}>
              <div className="text-[10px] text-muted-foreground">
                {m.kind === "human" ? m.author : m.kind === "ai" ? (m.author || "ai") : "system"}
                {m.meta?.code ? ` · ${String(m.meta.code)}` : ""}
                {" · "}
                {new Date(m.createdAt).toLocaleTimeString()}
              </div>
              <div className="whitespace-pre-wrap text-xs">{m.body}</div>
            </MessageBubble>
          ))}
          <div ref={bottomRef} />
        </div>
      )}

      {hosted ? (
        <p className="text-[11px] text-amber-600" data-testid="facet-task-thread-hosted">
          {t("facetFleets.humanBoard.threadHosted")}
        </p>
      ) : null}
      <div data-testid="facet-task-thread-composer">
        <ComposerShell
          controls={
            <Button
              size="xs"
              disabled={hosted || sending || !draft.trim()}
              onClick={() => void send()}
              data-testid="facet-task-thread-send"
            >
              {t("facetFleets.humanBoard.threadSend")}
            </Button>
          }
        >
          <textarea
            className="w-full resize-none bg-transparent text-xs outline-none disabled:opacity-50"
            rows={2}
            value={draft}
            disabled={hosted || sending}
            placeholder={hosted ? t("facetFleets.humanBoard.threadHosted") : t("facetFleets.humanBoard.threadPlaceholder")}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              void send();
            }}
            data-testid="facet-task-thread-input"
          />
        </ComposerShell>
      </div>
    </div>
  );
}
