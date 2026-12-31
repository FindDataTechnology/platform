// InboxPage — 待办 (openspec: owner-inbox).
//
// One screen that answers "what needs me today?" across every lane that parks
// work for a human. Two segments only: 等你 (open, needs a ruling) and 在途
// (ruled but not closed). Every row states, BEFORE any button is pressed, what
// approving it will do — that sentence comes from the SERVER, derived from the
// same detail fields the approval callback reads, so the copy cannot drift from
// the behaviour.
//
// Deliberate absences, each one a spec requirement:
//   • no "approve all" — a batch is N independent rulings (runBatch fires the
//     lane's own endpoint per item and reports per-item receipts);
//   • no client-side lane logic — every action's endpoint came back in the
//     envelope, so this page cannot invent a second path into any lane;
//   • a lane that failed to read renders as failed, never as "nothing here".

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { objectUrl, decisionSummaryText } from "@/lib/object-links";
import { Inbox as InboxIcon, RefreshCw } from "lucide-react";
import { PageShell } from "@/components/ui/page-shell";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, SkeletonList } from "@/components/ui/states-kit";
import {
  classifyInboxFailure,
  fetchInbox,
  INBOX_LANES,
  inboxActionBody,
  itemsInBucket,
  resolveInboxChoice,
  runAction,
  runBatch,
  type BatchReceipt,
  type InboxAction,
  type InboxItem,
  type InboxPayload,
} from "@platform/core";
import { Select } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";

type Segment = "waiting" | "inflight";

// "此刻" aggregate (unify-run-now-view): inbox contributes waiting/inflight and
// failed lanes. Fleet reads only supply the top-decision jump target now — the
// waiting COUNT must come from the inbox envelope alone (a fleet's owner-routed
// decisions already appear there; adding /api/fleets' openDecisions double-counted
// them and made 等我 disagree with the 等你 tab).
interface FleetsNow { fleetId?: string; topDecisionId?: string | null; at: number }
let fleetsNowCache: { at: number; data: FleetsNow } | null = null;
const NOW_TTL_MS = 60_000;

function severityClass(sev: string): string {
  if (sev === "high") return "bg-destructive/15 text-destructive";
  if (sev === "low") return "bg-muted text-muted-foreground";
  return "bg-muted text-foreground";
}

export function InboxPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [payload, setPayload] = useState<InboxPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [segment, setSegment] = useState<Segment>("waiting");
  const [busy, setBusy] = useState<string | null>(null);
  const [receipts, setReceipts] = useState<BatchReceipt[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [choiceByItem, setChoiceByItem] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const body = await fetchInbox({ lanes: INBOX_LANES });
      setPayload(body);
      setError(null);
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 60_000);
    return () => clearInterval(timer);
  }, [load]);

  const items = useMemo(() => itemsInBucket(payload, segment), [payload, segment]);
  // Age grouping (age-and-batch-inbox-stale-items): the server derives the
  // bucket; the page only splits and folds. Stale/ancient items sink into a
  // collapsed group; new work stays at the top.
  const staleItems = useMemo(
    () => items.filter((it) => it.staleness === "stale" || it.staleness === "ancient"),
    [items],
  );
  const staleWaiting = useMemo(
    () => (segment === "waiting" ? staleItems : []),
    [segment, staleItems],
  );
  const listItems = useMemo(
    () => (segment === "waiting" ? items.filter((it) => !staleItems.includes(it)) : items),
    [segment, items, staleItems],
  );
  const failed = useMemo(() => (payload?.lanes ?? []).filter((l) => l.status === "error"), [payload]);

  // Failure meaning is shared with the phone clients: 409 first-resolution-wins
  // and 403 not-owner are states (say what happened, the refresh shows it),
  // not opaque "✗ HTTP 409" strings.
  const receiptError = (r: BatchReceipt): string => {
    if (r.ok) return "";
    const fail = classifyInboxFailure(r.status ?? 0, { error: r.error });
    const detail = r.error ?? fail.detail;
    if (fail.kind === "conflict") return `${t("inbox.receipt.conflict")}（${detail}）`;
    if (fail.kind === "forbidden") return `${t("inbox.receipt.forbidden")}（${detail}）`;
    if (fail.kind === "not_found") return `${t("inbox.receipt.notFound")}（${detail}）`;
    return detail;
  };

  const typeLabel = (it: InboxItem) => {
    const key = `inbox.type.${it.itemType}`;
    const tx = t(key);
    return tx === key ? it.itemType : tx;
  };

  const runOne = async (item: InboxItem, action: InboxAction) => {
    setBusy(`${item.itemRef}:${action.op}`);
    setReceipts(null);
    try {
      const res = await runAction(action, inboxActionBody(item, action, choiceByItem[item.itemRef]), item.actions);
      setReceipts([
        {
          itemRef: item.itemRef,
          ok: res.ok,
          status: res.status,
          error: res.ok ? undefined : classifyInboxFailure(res.status, res.data).detail,
        },
      ]);
      await load();
    } catch (e) {
      setReceipts([{ itemRef: item.itemRef, ok: false, error: String((e as Error)?.message ?? e) }]);
    } finally {
      setBusy(null);
    }
  };

  // Batch: the SAME op across the selected rows, one independent ruling each.
  const runSelected = async (op: string) => {
    const jobs = items
      .filter((it) => selected.has(it.itemRef))
      .map((it) => {
        const action = it.actions.find((a) => a.op === op);
        return action
          ? {
              itemRef: it.itemRef,
              action,
              body: inboxActionBody(it, action, choiceByItem[it.itemRef]),
            }
          : null;
      })
      .filter((j): j is { itemRef: string; action: InboxAction; body: Record<string, unknown> } => Boolean(j));
    if (!jobs.length) return;
    setBusy("batch");
    try {
      setReceipts(await runBatch(jobs));
      setSelected(new Set());
      await load();
    } finally {
      setBusy(null);
    }
  };

  // One click for the whole stale set: same reject op each lane already offers,
  // one independent ruling per item, per-item receipts (runBatch).
  const runStaleReject = async () => {
    const jobs = staleWaiting
      .map((it) => {
        const action = it.actions.find((a) => a.op === "reject");
        return action ? { itemRef: it.itemRef, action, body: {} } : null;
      })
      .filter((j): j is { itemRef: string; action: InboxAction; body: Record<string, unknown> } => Boolean(j));
    if (!jobs.length) return;
    setBusy("batch");
    try {
      setReceipts(await runBatch(jobs));
      await load();
    } finally {
      setBusy(null);
    }
  };

  const toggle = (ref: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(ref)) next.delete(ref);
      else next.add(ref);
      return next;
    });

  const counts = payload?.counts ?? { waiting: 0, inflight: 0 };

  // "此刻": the fleet read now only supplies the top-decision jump target for
  // the 等我 card. The waiting COUNT no longer comes from here (it double-counted
  // owner-routed decisions already in the inbox envelope).
  const [fleetsNow, setFleetsNow] = useState<FleetsNow | null>(null);
  const loadFleetsNow = useCallback(() => {
    if (fleetsNowCache && Date.now() - fleetsNowCache.at < NOW_TTL_MS) {
      setFleetsNow(fleetsNowCache.data);
      return;
    }
    fetch("/api/fleets")
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => {
        if (!b) return;
        const fs = Array.isArray(b.fleets) ? b.fleets : [];
        const withDecision = fs.find((f: { topDecisionId?: string | null }) => f.topDecisionId);
        const data: FleetsNow = {
          fleetId: withDecision?.id ?? null,
          topDecisionId: withDecision?.topDecisionId ?? null,
          at: Date.now(),
        };
        fleetsNowCache = { at: data.at, data };
        setFleetsNow(data);
      })
      .catch(() => {
        /* fleet source unavailable — waiting falls back to inbox-only */
      });
  }, []);
  useEffect(() => {
    loadFleetsNow();
  }, [loadFleetsNow]);

  // A revoked decision changes both the inbox lanes and the fleet aggregate;
  // drop the short cache so neither waits out its TTL.
  useEffect(() => {
    const onRevoked = () => {
      fleetsNowCache = null;
      loadFleetsNow();
      void load();
    };
    window.addEventListener("decision_revoked", onRevoked);
    return () => window.removeEventListener("decision_revoked", onRevoked);
  }, [load, loadFleetsNow]);

  const nowRunning = counts.inflight;
  // 等我 == the 等你 tab, by construction: both are the envelope's own
  // counts.waiting (which already includes owner-routed fleet decisions).
  const nowWaiting = counts.waiting;
  const nowBlocked = failed.length;
  const nowAsOf = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  const renderItem = (it: InboxItem) => {
    const approve = it.actions.find((a) => a.op === "approve" || a.op === "accept");
    const reject = it.actions.find((a) => a.op === "reject");
    const primary = it.actions.find((a) => a.op !== "approve" && a.op !== "accept" && a.op !== "reject" && a.op !== "amend");
    // Reject-only lanes (e.g. skill candidates) are batchable too: selectable
    // means "has a batch op", not "has an approve button".
    const selectable = segment === "waiting" && Boolean(approve || reject);
    return (
      <li key={`${it.laneId}:${it.itemRef}`} className="rounded-md border border-border bg-card p-3" data-testid={`inbox-item-${it.itemRef}`}>
        <div className="flex flex-wrap items-center gap-2">
          {selectable ? (
            <Checkbox unstyled
              checked={selected.has(it.itemRef)}
              onChange={() => toggle(it.itemRef)}
              aria-label={it.title}
              data-testid={`inbox-select-${it.itemRef}`}
            />
          ) : null}
          <span className={`rounded-full px-2 py-0.5 text-[11px] ${severityClass(it.severity)}`}>
            {t(`inbox.severity.${it.severity}`) || it.severity}
          </span>
          <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">{typeLabel(it)}</span>
          <span className="text-xs text-muted-foreground">{it.originLabel}</span>
          {it.submittedAt ? (
            <span className="ml-auto text-[11px] text-muted-foreground">{new Date(it.submittedAt).toLocaleString()}</span>
          ) : null}
        </div>

        <p className="mt-2 text-sm font-medium text-foreground" data-testid={`inbox-title-${it.itemRef}`}>{it.title}</p>

        {/* The whole point of the surface: the consequence is stated
            before the button, and it came from the server. */}
        <p className="mt-1 text-xs leading-5 text-muted-foreground" data-testid={`inbox-consequence-${it.itemRef}`}>
          {it.consequence}
        </p>

        {it.evaluation && it.evaluation.status !== "passed" ? (
          <p className="mt-1 text-xs text-status-waiting" data-testid={`inbox-eval-${it.itemRef}`}>
            {t(`inbox.eval.${it.evaluation.status}`)}
            {it.evaluation.reason ? ` · ${it.evaluation.reason}` : ""}
          </p>
        ) : null}

        {it.unevaluableReason ? (
          <p className="mt-1 text-xs text-status-waiting" data-testid={`inbox-unevaluable-${it.itemRef}`}>
            {t("inbox.eval.unevaluable")}
          </p>
        ) : null}

        {it.evidence ? <EvidenceBlock item={it} /> : null}

        <div className="mt-2 flex flex-wrap items-center gap-2">
          {segment === "waiting" && it.options && it.options.length > 0 && (approve || it.actions.some((a) => a.op === "amend")) ? (
            <Select recipe="field.sm"
              value={resolveInboxChoice(it, choiceByItem[it.itemRef])}
              onChange={(e) => setChoiceByItem((m) => ({ ...m, [it.itemRef]: e.target.value }))}
              data-testid={`inbox-choice-${it.itemRef}`}
            >
              {it.options.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </Select>
          ) : null}
          {approve ? (
            <Button
              size="sm"
              disabled={busy === `${it.itemRef}:${approve.op}`}
              onClick={() => void runOne(it, approve)}
              data-testid={`inbox-approve-${it.itemRef}`}
            >
              {approve.label}
            </Button>
          ) : null}
          {primary ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy === `${it.itemRef}:${primary.op}`}
              onClick={() => (primary.op === "answer" ? navigate(`/chat/${encodeURIComponent(String(it.originRefs.sessionId ?? ""))}`) : void runOne(it, primary))}
              data-testid={`inbox-action-${primary.op}-${it.itemRef}`}
            >
              {primary.label}
            </Button>
          ) : null}
          {reject ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy === `${it.itemRef}:${reject.op}`}
              onClick={() => void runOne(it, reject)}
              data-testid={`inbox-reject-${it.itemRef}`}
            >
              {reject.label}
            </Button>
          ) : null}
          {/* A candidate that can never be evaluated gets no dead re-run button. */}
          {it.actions.some((a) => a.op === "evaluate") && !it.unevaluableReason ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy === `${it.itemRef}:evaluate`}
              onClick={() => {
                const ev = it.actions.find((a) => a.op === "evaluate")!;
                void runOne(it, ev);
              }}
              data-testid={`inbox-evaluate-${it.itemRef}`}
            >
              {t("inbox.rerunEval")}
            </Button>
          ) : null}
        </div>
      </li>
    );
  };

  return (
    <PageShell
      title={t("inbox.title")}
      titleTestId="inbox-title"
      subtitle={t("inbox.subtitle")}
      actions={
        <Button variant="outline" size="sm" onClick={() => void load()} data-testid="inbox-refresh">
          <RefreshCw className={loading ? "h-3 w-3 animate-spin" : "h-3 w-3"} aria-hidden="true" />
          {t("inbox.refresh")}
        </Button>
      }
      filters={
        <div className="flex flex-wrap items-center gap-2" data-testid="inbox-segments">
          {(["waiting", "inflight"] as const).map((s) => (
            <Button variant="bare"
              key={s}
              type="button"
              onClick={() => setSegment(s)}
              data-testid={`inbox-segment-${s}`}
              className={`inline-flex h-7 items-center rounded-md border px-2.5 text-xs ${
                segment === s ? "border-primary bg-primary/10 font-medium text-primary" : "border-border text-muted-foreground hover:bg-muted"
              }`}
            >
              {t(`inbox.segment.${s}`)} · {s === "waiting" ? counts.waiting : counts.inflight}
              {s === "waiting" && staleWaiting.length > 0 ? t("inbox.segment.staleSuffix", { count: staleWaiting.length }) : ""}
            </Button>
          ))}
          {segment === "waiting" && staleWaiting.length > 0 ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy === "batch"}
              onClick={() => void runStaleReject()}
              data-testid="inbox-batch-reject-stale"
            >
              {t("inbox.batch.rejectStale", { count: staleWaiting.length })}
            </Button>
          ) : null}
          {segment === "waiting" && selected.size > 0 ? (
            <span className="ml-auto flex items-center gap-2" data-testid="inbox-batch-bar">
              <span className="text-xs text-muted-foreground">{t("inbox.batch.selected", { count: selected.size })}</span>
              <Button size="sm" disabled={busy === "batch"} onClick={() => void runSelected("approve")} data-testid="inbox-batch-approve">
                {t("inbox.batch.approve")}
              </Button>
              <Button size="sm" variant="outline" disabled={busy === "batch"} onClick={() => void runSelected("reject")} data-testid="inbox-batch-reject">
                {t("inbox.batch.reject")}
              </Button>
            </span>
          ) : null}
        </div>
      }
    >
      <div
        className="w-full px-4 pb-10 md:px-6"
        data-testid="inbox-page"
        data-page-state={error ? "error" : loading && !payload ? "loading" : "ready"}
      >
        {error ? (
          <ErrorState message={t("inbox.loadError", { message: error })} onRetry={() => void load()} retryLabel={t("inbox.refresh")} />
        ) : loading && !payload ? (
          <SkeletonList rows={4} />
        ) : (
          <>
            <div className="mb-4 grid grid-cols-3 gap-2" data-testid="inbox-now">
              <Button variant="bare"
                type="button"
                onClick={() => setSegment("inflight")}
                className="flex flex-col items-start rounded-md border border-border bg-card px-3 py-2 text-left hover:bg-muted/60"
                data-testid="inbox-now-running"
              >
                <span className="text-lg font-semibold tabular-nums text-foreground">{nowRunning}</span>
                <span className="text-xs text-muted-foreground">{t("inbox.now.running")}</span>
              </Button>
              <Button variant="bare"
                type="button"
                onClick={() => {
                  const href =
                    fleetsNow?.topDecisionId && fleetsNow.fleetId
                      ? objectUrl("decision", fleetsNow.topDecisionId, { fleetId: fleetsNow.fleetId })
                      : null;
                  if (href) navigate(href);
                  else navigate("/fleets");
                }}
                title={decisionSummaryText({ question: "等待拍板", severity: "normal" })}
                className="flex flex-col items-start rounded-md border border-border bg-card px-3 py-2 text-left hover:bg-muted/60"
                data-testid="inbox-now-waiting"
              >
                <span className="text-lg font-semibold tabular-nums text-foreground">{nowWaiting}</span>
                <span className="text-xs text-muted-foreground">{t("inbox.now.waiting")}</span>
              </Button>
              <Button variant="bare"
                type="button"
                onClick={() => navigate("/fleets")}
                className={`flex flex-col items-start rounded-md border bg-card px-3 py-2 text-left hover:bg-muted/60 ${nowBlocked > 0 ? "border-status-failed/40" : "border-border"}`}
                data-testid="inbox-now-blocked"
              >
                <span className={`text-lg font-semibold tabular-nums ${nowBlocked > 0 ? "text-status-failed" : "text-foreground"}`}>{nowBlocked}</span>
                <span className="text-xs text-muted-foreground">{t("inbox.now.blocked")}</span>
              </Button>
              <span className="col-span-3 text-[11px] text-muted-foreground/60" data-testid="inbox-now-asof">
                {t("inbox.now.asOf", { time: nowAsOf })}
              </span>
            </div>
            {failed.length > 0 ? (
              <div className="mb-4 rounded-md border border-status-failed/40 bg-card px-3 py-2 text-xs text-status-failed" data-testid="inbox-lane-errors">
                {failed.map((l) => (
                  <div key={l.id}>
                    {t("inbox.laneError", { lane: l.label, message: l.error ?? "" })}
                  </div>
                ))}
              </div>
            ) : null}

            {receipts ? (
              <div className="mb-4 rounded-md border border-border bg-card px-3 py-2 text-xs" data-testid="inbox-receipts">
                {receipts.map((r) => (
                  <div key={r.itemRef} className={r.ok ? "text-success" : "text-destructive"}>
                    {r.ok ? t("inbox.receipt.ok", { ref: r.itemRef }) : t("inbox.receipt.failed", { ref: r.itemRef, error: receiptError(r) })}
                  </div>
                ))}
              </div>
            ) : null}

            {items.length === 0 ? (
              <EmptyState
                icon={<InboxIcon className="h-5 w-5" />}
                title={segment === "waiting" ? t("inbox.empty.waiting") : t("inbox.empty.inflight")}
                hint={t("inbox.empty.hint")}
              />
            ) : (
              <>
                <ul className="flex flex-col gap-3" data-testid="inbox-list">
                  {listItems.map(renderItem)}
                </ul>
                {segment === "waiting" && staleWaiting.length > 0 ? (
                  <details className="mt-3 rounded-md border border-border bg-card/50 p-2" data-testid="inbox-stale-group">
                    <summary className="cursor-pointer select-none text-xs text-muted-foreground">
                      {t("inbox.stale.fold", { count: staleWaiting.length })}
                    </summary>
                    <ul className="mt-2 flex flex-col gap-3">
                      {staleWaiting.map(renderItem)}
                    </ul>
                  </details>
                ) : null}
              </>
            )}
          </>
        )}
      </div>
    </PageShell>
  );
}

/** Evidence in a disclosure. Unrenderable shapes fall back to readable text —
 *  the spec forbids dropping evidence just because a client cannot style it. */
function EvidenceBlock({ item }: { item: InboxItem }) {
  const { t } = useTranslation();
  const detail = (item.evidence?.detail ?? null) as { changes?: unknown; diff?: unknown } | null;
  const changes = detail?.changes ?? null;
  const diff = detail?.diff ?? null;
  const card = item.evidence?.card ?? null;
  const amended = item.evidence?.amended ?? null;
  if (!changes && !diff && !card && !amended) return null;
  return (
    <details className="mt-1" data-testid={`inbox-evidence-${item.itemRef}`}>
      <summary className="cursor-pointer select-none text-xs text-muted-foreground">{t("inbox.evidence")}</summary>
      <div className="mt-1 space-y-1">
        {changes ? (
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 text-[11px]">
            {JSON.stringify(changes, null, 2)}
          </pre>
        ) : null}
        {diff ? (
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 text-[11px]">
            {typeof diff === "string" ? diff : JSON.stringify(diff, null, 2)}
          </pre>
        ) : null}
        {card ? (
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 text-[11px]">
            {JSON.stringify(card, null, 2)}
          </pre>
        ) : null}
        {amended ? (
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 text-[11px]">
            {String(amended)}
          </pre>
        ) : null}
      </div>
    </details>
  );
}
