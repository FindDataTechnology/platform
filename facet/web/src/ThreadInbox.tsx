// ThreadInbox — which task conversations changed (openspec: facet-task-conversations).
//
// The Slack channel-list / helpdesk inbox shape: one row per thread, newest
// activity first, unread badge from the server's read cursor. Clicking a row
// opens that card's thread panel in place. Reads mount in both postures; the
// server decides which rows are writable and the panel says so.

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { EmptyState, SkeletonList } from "@platform/core/shared/components/ui/states-kit";
import { TaskThreadPanel } from "./TaskThreadPanel";

/** Refresh cadence while the board stays open (new conversations appear). */
const INBOX_POLL_MS = 30_000;

interface InboxHandoff {
  id: number;
  status: "waiting" | "assigned" | "returned" | "closed";
  ticketId: string;
  agentRef: string | null;
  assignee?: string | null;
  conclusion?: string | null;
  closedBy?: string | null;
}

interface InboxRow {
  taskId: string;
  messages: number;
  unread: number;
  ownerKind: "human" | "ai" | "unassigned";
  lastAt: number | null;
  last: { kind: "human" | "ai" | "system"; body: string; author: string } | null;
  handoff?: InboxHandoff | null;
}

// An open service-desk tab is a human agent on duty: keep the presence
// heartbeat fresh so handoff can route to a real online agent (and a closed
// tab stops looking online after the server's presence window).
function heartbeatPresence() {
  void fetch("/api/tide/service-desk/presence", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  }).catch(() => {});
}

export function ThreadInbox() {
  const { t } = useTranslation();
  const [rows, setRows] = useState<InboxRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [openFor, setOpenFor] = useState<string | null>(null);

  const load = useCallback(async () => {
    setErr(null);
    try {
      const r = await fetch("/api/tide/threads", { cache: "no-store" });
      const body = (await r.json().catch(() => null)) as { ok?: boolean; threads?: InboxRow[] } | null;
      if (!body) {
        setErr(`HTTP ${r.status}`);
        return;
      }
      setRows(Array.isArray(body.threads) ? body.threads : []);
    } catch {
      setErr("network");
    }
  }, []);

  useEffect(() => {
    void load();
    heartbeatPresence();
    // The inbox is a LIVE surface: messages land from other tabs (and from the
    // panel's own AI turns) while this card sits mounted. Without a refresh it
    // kept showing the empty state captured at mount (measured in production
    // acceptance: the endpoint had 1 thread, the card still said "none").
    const timer = setInterval(() => {
      void load();
      heartbeatPresence();
    }, INBOX_POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  if (err) return <p className="text-[11px] text-destructive">{err}</p>;
  if (rows === null) return <SkeletonList rows={2} />;
  if (rows.length === 0) return <EmptyState title={t("facetFleets.humanBoard.inboxEmpty")} />;

  return (
    <div className="space-y-1" data-testid="facet-thread-inbox">
      {rows.map((row) => (
        <div key={row.taskId} className="rounded border border-border/60">
          <button
            type="button"
            className="flex w-full flex-wrap items-center gap-2 px-2 py-1.5 text-left text-xs hover:bg-muted/40"
            onClick={() => setOpenFor(openFor === row.taskId ? null : row.taskId)}
            data-testid={`facet-thread-inbox-row-${row.taskId}`}
          >
            <span className="font-mono">{row.taskId}</span>
            <span className="text-muted-foreground">{row.ownerKind}</span>
            {row.handoff?.agentRef ? (
              <span className="text-[10px] text-muted-foreground" data-testid={`facet-thread-inbox-assignee-${row.taskId}`}>
                {row.handoff.agentRef}
              </span>
            ) : null}
            {row.handoff?.status === "waiting" ? (
              <span className="rounded bg-amber-100 px-1.5 text-[10px] font-medium text-amber-800" data-testid={`facet-thread-inbox-handoff-${row.taskId}`}>
                {t("facetFleets.humanBoard.inboxHandoffWaiting")}
              </span>
            ) : row.handoff?.status === "assigned" ? (
              <span className="rounded bg-emerald-100 px-1.5 text-[10px] font-medium text-emerald-800" data-testid={`facet-thread-inbox-handoff-${row.taskId}`}>
                {t("facetFleets.humanBoard.inboxHandoffAssigned")}
              </span>
            ) : row.handoff?.status === "closed" ? (
              <span className="rounded bg-slate-100 px-1.5 text-[10px] font-medium text-slate-700" data-testid={`facet-thread-inbox-handoff-${row.taskId}`}>
                {t("facetFleets.humanBoard.inboxHandoffClosed")}
              </span>
            ) : null}
            {row.unread > 0 ? (
              <span className="rounded-full bg-emerald-600 px-1.5 text-[10px] font-semibold text-white" data-testid={`facet-thread-inbox-unread-${row.taskId}`}>
                {row.unread}
              </span>
            ) : null}
            <span className="ml-auto truncate text-muted-foreground">{row.last?.body?.slice(0, 60) ?? ""}</span>
          </button>
          {openFor === row.taskId ? (
            <div className="px-2 pb-2">
              <TaskThreadPanel taskId={row.taskId} onClose={() => { setOpenFor(null); void load(); }} />
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}
