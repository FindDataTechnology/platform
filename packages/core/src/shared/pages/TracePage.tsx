// TracePage.tsx — per-turn trace viewer. Lists captured turns; the detail view
// renders the turn's full dsh event timeline with expandable raw payloads.
// Read-after-the-fact via REST (no WS involvement by design).

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams } from "react-router-dom";
import { listTraceTurns, getTraceTurn, type TraceTurnSummary, type TraceEvent } from "@platform/core";
import { PageShell } from "../components/ui/page-shell";
import { SkeletonList, EmptyState, ErrorState } from "../components/ui/states-kit";
import { reasonOf, reasonLine } from "../lib/trace-reason";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { Table } from "../components/ui/table";

function fmtTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}
function fmtDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m${Math.round((ms % 60_000) / 1000)}s`;
}

function TurnList({ embedded = false }: { embedded?: boolean } = {}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [turns, setTurns] = useState<TraceTurnSummary[]>([]);
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [total, setTotal] = useState(0);
  const PAGE = 50;

  const load = useCallback(async (off: number) => {
    setLoading(true);
    setError(null);
    try {
      // errorsOnly is a SERVER filter: a single page cannot answer "any error
      // across all turns" — filtering here would hide page 2's error.
      const page = await listTraceTurns({ limit: PAGE, offset: off, errorsOnly });
      setTurns(page.turns);
      setTotal(page.total);
      setOffset(off);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [errorsOnly]);

  useEffect(() => {
    load(0);
  }, [load]);

  return (
    <PageShell
      embedded={embedded}
      title={t("trace.title")}
      subtitle={t("trace.description")}
      filters={
        <label className="flex items-center gap-2 text-sm text-muted-foreground cursor-pointer">
          <Checkbox unstyled checked={errorsOnly} onChange={(e) => setErrorsOnly(e.target.checked)} />
          {t("trace.errorsOnly")}
        </label>
      }
      data-testid="trace-page"
      bodyClassName="py-4"
    >
      <div className="flex flex-col gap-3">
        {loading && <SkeletonList rows={5} />}
        {error && (
          <ErrorState
            message={t("trace.loadFailed", { error })}
            onRetry={() => load(offset)}
            retryLabel={t("common.retry")}
            data-testid="trace-error"
          />
        )}
        {!loading && !error && turns.length === 0 && (
          <EmptyState title={t("trace.empty")} />
        )}
        {turns.length > 0 && (
          <div className="overflow-x-auto">
          <Table unstyled className="w-full text-sm">
            <thead>
              <tr className="text-left text-muted-foreground border-b border-border">
                <th className="py-2 pr-4 font-medium">{t("trace.col.time")}</th>
                <th className="py-2 pr-4 font-medium">{t("trace.col.model")}</th>
                <th className="py-2 pr-4 font-medium">{t("trace.col.duration")}</th>
                <th className="py-2 pr-4 font-medium">{t("trace.col.events")}</th>
                <th className="py-2 pr-4 font-medium">{t("trace.col.session")}</th>
                <th className="py-2 font-medium" />
              </tr>
            </thead>
            <tbody>
              {turns.map((turn) => (
                <tr
                  key={turn.turnId}
                  className="border-b border-border/50 cursor-pointer hover:bg-muted/40"
                  onClick={() => navigate(`/trace/${encodeURIComponent(turn.turnId)}`)}
                  data-testid="trace-turn-row"
                >
                  <td className="py-2 pr-4 whitespace-nowrap">{fmtTime(turn.started)}</td>
                  <td className="py-2 pr-4">{turn.model || "—"}</td>
                  <td className="py-2 pr-4 whitespace-nowrap">{fmtDuration(turn.durationMs)}</td>
                  <td className="py-2 pr-4">{turn.eventCount}</td>
                  <td className="py-2 pr-4 max-w-[160px] truncate text-muted-foreground" title={turn.sessionId}>
                    {turn.sessionId}
                  </td>
                  <td className="py-2">
                    {turn.fleet && (
                      <Button variant="bare"
                        type="button"
                        className="rounded bg-primary/15 px-1.5 py-0.5 text-xs text-primary hover:bg-primary/25"
                        title={t("trace.fleetBadge")}
                        data-testid={`trace-fleet-badge-${turn.turnId}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          navigate(`/fleets/${encodeURIComponent(turn.fleet!.fleetId)}`);
                        }}
                      >
                        {t("trace.fleetBadge")}: {turn.fleet.memberTitle ?? turn.fleet.memberId}
                      </Button>
                    )}
                    {turn.hasError && (
                      <span className="rounded bg-destructive/15 px-1.5 py-0.5 text-xs text-destructive">
                        {t("trace.errorBadge")}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
          </div>
        )}
        {offset > 0 && (
          <Button variant="bare" className="mt-3 mr-3 text-sm underline text-muted-foreground" onClick={() => load(Math.max(offset - PAGE, 0))}>
            {t("trace.prev")}
          </Button>
        )}
        {offset + turns.length < total && (
          <Button variant="bare" className="mt-3 text-sm underline text-muted-foreground" onClick={() => load(offset + PAGE)}>
            {t("trace.next")}
          </Button>
        )}
      </div>
    </PageShell>
  );
}

function TraceEventRow({ ev }: { ev: TraceEvent }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  // `Finish (error)` carries the failure in its summary, not its kind — look at
  // both so the reason renders on the rows where it actually matters.
  const isError = /error|retry/i.test(ev.eventType ?? "") || /\(error\)|failed/i.test(ev.summary ?? "");
  // The reason is stored (payload.event.data.failure.message); the summary is
  // often EMPTY on exactly these rows. Read it, never invent one.
  const derived = isError ? reasonOf(ev.payload) : { reason: null, code: null };
  const line = reasonLine(derived, t("trace.reasonUnknown"));
  const reasonText = line || t("trace.reasonUnknown");
  const shown = reasonText.length > 200 ? `${reasonText.slice(0, 200)}…` : reasonText;
  return (
    <div className="border-b border-border/50" data-testid="trace-event-row">
      <Button variant="bare"
        className="w-full flex items-baseline gap-3 py-1.5 text-left hover:bg-muted/40"
        onClick={() => setOpen((v) => !v)}
      >
        <span className="w-[72px] shrink-0 text-xs text-muted-foreground tabular-nums">{fmtTime(ev.ts)}</span>
        <span className="w-[170px] shrink-0 text-xs font-mono text-muted-foreground truncate">{ev.eventType ?? ev.method}</span>
        <span className="flex-1 min-w-0">
          <span className={`block truncate text-sm ${isError ? "text-destructive" : ""}`}>
            {ev.summary || (isError ? shown : "")}
          </span>
          {isError && ev.summary ? (
            <span className="block truncate text-xs text-destructive" title={reasonText} data-testid="trace-event-reason">
              {shown}
            </span>
          ) : null}
        </span>
      </Button>
      {open && (
        <pre className="mx-[88px] mb-2 max-h-72 overflow-auto rounded border border-border bg-muted/40 p-2 text-xs">
          {JSON.stringify(ev.payload, null, 2)}
        </pre>
      )}
    </div>
  );
}

function TurnDetail() {
  const { turnId = "" } = useParams();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [events, setEvents] = useState<TraceEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    getTraceTurn(decodeURIComponent(turnId))
      .then((evs) => setEvents(evs))
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  }, [turnId]);

  // Derived aggregates over the raw stream (counts only — no replay).
  const toolCalls = events.filter((e) => e.eventType === "tool/call").length;
  const retries = events.filter((e) => e.eventType === "llm/retry").length;
  // Text volume comes from the terminal assistant/message blocks: streaming
  // deltas are no longer stored (openspec: bound-trace-storage), and the
  // terminal message carries the same text in full.
  const textChars = events
    .filter((e) => e.eventType === "assistant/message")
    .reduce((n, e) => {
      const blocks = (
        e.payload as { event?: { data?: { message?: { content?: Array<{ type?: string; text?: string }> } } } }
      )?.event?.data?.message?.content;
      if (!Array.isArray(blocks)) return n;
      return n + blocks.filter((b) => b?.type === "text").reduce((m, b) => m + (b.text ?? "").length, 0);
    }, 0);

  return (
    <PageShell
      title={<span className="font-mono break-all">{decodeURIComponent(turnId)}</span>}
      subtitle={
        events.length > 0 ? (
          <>
            {events.length} {t("trace.col.events")}
            {toolCalls > 0 && ` · ${toolCalls} ${t("trace.toolCalls")}`}
            {retries > 0 && ` · ${retries} ${t("trace.retries")}`}
            {textChars > 0 && ` · ${textChars} ${t("trace.textChars")}`}
          </>
        ) : undefined
      }
      actions={
        <Button variant="bare"
          className="text-sm text-muted-foreground hover:text-foreground"
          onClick={() => navigate("/trace")}
        >
          ← {t("trace.back")}
        </Button>
      }
      data-testid="trace-detail-page"
      bodyClassName="py-2"
    >
      {loading && <SkeletonList rows={6} />}
      {error && <ErrorState message={error} />}
      {events.map((ev) => (
        <TraceEventRow key={ev.seq} ev={ev} />
      ))}
    </PageShell>
  );
}

export function TracePage({ embedded = false }: { embedded?: boolean } = {}) {
  return <TurnList embedded={embedded} />;
}
export function TraceDetailPage() {
  return <TurnDetail />;
}
