// Task detail drawer (openspec facet-task-dashboard-interaction 1.3): click a
// task row on the human board to read the card and act on it.
//
//   read  GET  /api/tide/tasks/:id        acceptance / fileWhitelist / runCwd /
//                                          event timeline — same ledger the CLI reads
//   write POST /api/tide/tasks/:id/ask    follow-up through tide's session resume
//         POST /api/tide/tasks/:id/cancel tide's own cancel path: transition +
//                                          audit event; hosted posture ⇒ 403
//                                          (write_face_hosted), never a silent no-op.
//
// Layout follows PreviewDrawer: fixed right panel, Escape closes. Write buttons
// render only when the board's server posture says intervention is available —
// the same flag the attention face already gates its buttons on. An UNREAD
// posture (attention fetch failed / answered ok:false) renders as its own
// "unknown" state, never as the hosted no-writes claim.

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { Button } from "@platform/core/shared/components/ui/button";
import { ConfirmDialog } from "@platform/core/shared/components/ui/confirm-dialog";
import { ErrorState, SkeletonList } from "@platform/core/shared/components/ui/states-kit";
import { StatusPill } from "@platform/core/shared/components/ui/status-pill";
// The card timeline's ordering / 20-row cap / latest-gate guarantee is a tested
// model contract (human-board-model.mjs, pinned by node --test); the drawer only
// maps the ledger's nested `detail` onto it and renders the result. The model
// ships as plain ESM without a .d.mts — the node suite is its type contract.
// @ts-expect-error -- untyped ESM model (add a .d.mts if facet/web ever gets typechecked)
import { cardTimelineOf } from "./human-board-model.mjs";

export interface TaskDetail {
  ok: boolean;
  taskId?: string;
  changeId?: string | null;
  kind?: string | null;
  status?: string | null;
  attempt?: number;
  repo?: string | null;
  baseSha?: string | null;
  branch?: string | null;
  deliverable?: string;
  needs?: string[];
  acceptance?: Array<Record<string, unknown>>;
  fileWhitelist?: string[];
  runCwd?: string | null;
  createdAt?: number | null;
  updatedAt?: number | null;
  events?: Array<{
    id: number | null;
    kind: string | null;
    at: number | null;
    attempt: number | null;
    // Ledger event payload: the cancel/transition/audit reasons and the gate
    // verdict all live here (nested), so the field is wider than `reason`.
    detail?: Record<string, unknown> | null;
  }>;
  code?: string;
  error?: { reason?: string } | string;
}

/** Refusals arrive in two shapes on these routes: the ledger's `fail()` sends
 *  `{code, error:{reason}}`, while the auth wall answers bare
 *  `{error:"Authentication required"}` (tide-task-routes.js:175). Read both so
 *  the reader always sees the reason, never a dangling `HTTP 401 · `. */
export function reasonOf(error: unknown): string {
  // Error shape A: { code: string, error: { reason: string } } — ledger fail()
  // Error shape B: { error: string } — auth wall "Authentication required"
  // Error shape C: string — bare reason string from some callers
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && typeof (error as { reason?: unknown }).reason === "string") {
    return (error as { reason: string }).reason;
  }
  return "";
}

/** Ledger status → shared pill kind. Board row and drawer header MUST use this
 *  one mapper: two copies drifted once already (`ready` read as "unknown" in
 *  the drawer while the row said neutral). StatusPill reserves "unknown" for
 *  could-not-read, so every TASK_STATES word (lib/wave-ledger.js) is named
 *  here: `offered` rows sit on the attention 待裁决 group for real, and
 *  `leased` is a canonical state, so neither may render as dashed "unknown". */
export function pillOf(status: string): "failed" | "waiting" | "running" | "unknown" | "neutral" {
  if (status === "failed") return "failed";
  if (status === "blocked" || status === "awaiting-verdict") return "waiting";
  if (status === "running" || status === "leased") return "running";
  if (status === "queued" || status === "offered" || status === "ready" || status === "done" || status === "cancelled") return "neutral";
  return "unknown";
}

export function stamp(ms?: number | null): string {
  return ms ? new Date(ms).toLocaleString() : "—";
}

export function TaskDetailDrawer({
  taskId,
  canAct,
  canActReason = null,
  onClose,
  onActed,
}: {
  taskId: string | null;
  /** Server posture: true/false is a READ posture; null = the board could not
   *  read it (attention failed or is absent), which is not the same fact as
   *  "hosted, writes are off" — the drawer must not assert the latter. */
  canAct: boolean | null;
  canActReason?: string | null;
  onClose: () => void;
  onActed?: () => void;
}) {
  const { t } = useTranslation();
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [acting, setActing] = useState<"ask" | "cancel" | null>(null);
  const [askText, setAskText] = useState("");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  // Monotonic load sequence: a slow response for an earlier taskId must not
  // overwrite the drawer after the reader clicked a different row.
  const loadSeqRef = useRef(0);
  // The drawer is a non-modal dialog: opening it (or following another row)
  // must move focus into the panel — otherwise a keyboard/screen-reader user
  // gets no signal that the drawer appeared. Escape already closes it.
  const panelRef = useRef<HTMLElement | null>(null);

  const load = useCallback(async () => {
    if (!taskId) return;
    const seq = ++loadSeqRef.current;
    setErr(null);
    setDetail(null);
    try {
      const r = await fetch(`/api/tide/tasks/${encodeURIComponent(taskId)}`, { cache: "no-store" });
      const body = (await r.json().catch(() => null)) as TaskDetail | null;
      if (seq !== loadSeqRef.current) return; // a newer row click superseded this fetch
      if (!body) {
        setErr(`HTTP ${r.status}`);
        return;
      }
      if (!body.ok) {
        setErr([body.code ?? `HTTP ${r.status}`, reasonOf(body.error)].filter(Boolean).join(" · "));
        return;
      }
      setDetail(body);
    } catch {
      if (seq !== loadSeqRef.current) return;
      setErr("network");
    }
  }, [taskId]);

  useEffect(() => {
    if (!taskId) return;
    setResult(null);
    setAskText("");
    panelRef.current?.focus();
    void load();
  }, [taskId, load]);

  useEffect(() => {
    // While the cancel confirmation is open, Escape belongs to that dialog
    // (it closes the dialog, not the whole drawer).
    if (!taskId || confirmingCancel) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [taskId, confirmingCancel, onClose]);

  const act = async (action: "ask" | "cancel", text?: string) => {
    if (!taskId) return;
    setActing(action);
    setResult(null);
    try {
      const r = await fetch(`/api/tide/tasks/${encodeURIComponent(taskId)}/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(action === "ask" ? { text } : {}),
      });
      const body = (await r.json().catch(() => null)) as {
        ok?: boolean;
        eventId?: number | null;
        status?: string | null;
        noop?: boolean;
        trigger?: { ok?: boolean; mode?: string; note?: string | null; error?: string | null };
        code?: string;
        error?: { reason?: string } | string;
      } | null;
      // Any 2xx means the ledger wrote: the routes answer 202, but a proxy or
      // a future variant may answer 200 — only a non-2xx is a refusal.
      if (r.ok && body?.ok) {
        setResult({
          ok: true,
          text:
            action === "cancel"
              ? t("facetFleets.humanBoard.detailCancelled", {
                  defaultValue: "已取消（{{status}}）",
                  status: body.noop ? "已处于终态" : body.status ?? "cancelled",
                })
              : `${t("facetFleets.humanBoard.actionDone")} #${body.eventId ?? "?"}${
                  body.trigger?.note ? ` · ${body.trigger.note}` : ""
                }${body.trigger?.ok === false ? ` · ${t("facetFleets.humanBoard.triggerFailed")}: ${body.trigger.error ?? ""}` : ""}`,
        });
        setAskText("");
        onActed?.();
        await load();
      } else {
        // A named refusal (ask_requires_session / write_face_hosted / …) is shown
        // verbatim: the reader must see WHY nothing was written.
        const why = reasonOf(body?.error);
        setResult({
          ok: false,
          text: `${t("facetFleets.humanBoard.actionFailed")} (${body?.code ?? `HTTP ${r.status}`})${why ? ` · ${why}` : ""}`,
        });
      }
    } catch {
      setResult({ ok: false, text: `${t("facetFleets.humanBoard.actionFailed")} (network)` });
    } finally {
      setActing(null);
      setConfirmingCancel(false);
    }
  };

  if (!taskId) return null;
  const acceptance = detail?.acceptance ?? [];
  const whitelist = detail?.fileWhitelist ?? [];
  const needs = detail?.needs ?? [];
  // The timeline is the shared model contract, not ad-hoc reversing: at-desc
  // order, a 20-row cap and the latest gate kept on screen even when older than
  // the cap (human-board-model.test.mjs pins all three). The model reads
  // `verdict`/`reason` flat; ledger events nest them under `detail`. taskId is
  // injected because the detail route already scoped these rows to this card.
  const timeline = cardTimelineOf(
    taskId,
    (detail?.events ?? []).map((e) => ({
      ...e,
      taskId,
      verdict: typeof e.detail?.verdict === "string" ? e.detail.verdict : null,
      reason: typeof e.detail?.reason === "string" ? e.detail.reason : null,
    })),
  );
  const events = timeline.visible;
  const none = t("facetFleets.humanBoard.groupEmpty");

  return (
    <aside
      ref={panelRef}
      id="facet-task-detail-drawer"
      tabIndex={-1}
      role="dialog"
      aria-modal={false}
      data-testid="facet-task-detail-drawer"
      aria-label={t("facetFleets.humanBoard.detailTitle", { defaultValue: "任务详情" })}
      className="fixed inset-y-0 right-0 z-40 flex w-full max-w-xl animate-in flex-col border-l border-border bg-background shadow-xl outline-none slide-in-from-right"
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-border bg-card px-3 py-2">
        <span className="min-w-0 flex-1 truncate font-mono text-xs" data-testid="facet-task-drawer-id">
          {detail?.taskId ?? taskId}
        </span>
        {detail?.status ? <StatusPill status={pillOf(detail.status)} label={detail.status} /> : null}
        <button
          type="button"
          onClick={onClose}
          data-testid="facet-task-drawer-close"
          aria-label={t("common.close")}
          title={t("common.close")}
          className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-auto p-3">
        {err ? (
          <ErrorState
            message={`${t("facetFleets.humanBoard.errorRead")}: ${err}`}
            onRetry={() => void load()}
            retryLabel={t("common.retry")}
          />
        ) : detail === null ? (
          <SkeletonList rows={4} />
        ) : (
          <div className="space-y-3">
            <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-[11px]">
              <dt className="text-muted-foreground">change</dt>
              <dd className="break-all font-mono">{detail.changeId ?? "—"}</dd>
              <dt className="text-muted-foreground">{t("facetFleets.humanBoard.detailKind", { defaultValue: "kind" })}</dt>
              <dd className="font-mono">
                {detail.kind ?? "—"}
                {typeof detail.attempt === "number" ? ` · attempt ${detail.attempt}` : ""}
              </dd>
              <dt className="text-muted-foreground">{t("facetFleets.humanBoard.detailRepo", { defaultValue: "仓库" })}</dt>
              <dd className="break-all font-mono">
                {detail.repo ?? "—"}
                {detail.branch ? ` · ${detail.branch}` : ""}
              </dd>
              <dt className="text-muted-foreground">{t("facetFleets.humanBoard.detailRunCwd", { defaultValue: "工作目录" })}</dt>
              <dd className="break-all font-mono" data-testid="facet-task-drawer-runcwd">
                {detail.runCwd ?? "—"}
              </dd>
              <dt className="text-muted-foreground">{t("facetFleets.humanBoard.detailDeliverable", { defaultValue: "交付物" })}</dt>
              <dd className="font-mono">{detail.deliverable ?? "—"}</dd>
              <dt className="text-muted-foreground">{t("facetFleets.humanBoard.detailUpdated", { defaultValue: "最近更新" })}</dt>
              <dd className="font-mono">{stamp(detail.updatedAt)}</dd>
            </dl>

            <section data-testid="facet-task-drawer-needs">
              <h4 className="mb-1 text-[11px] font-semibold">
                {t("facetFleets.humanBoard.detailNeeds", { defaultValue: "前置依赖" })}
              </h4>
              {needs.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">{none}</p>
              ) : (
                <ul className="flex flex-wrap gap-1">
                  {needs.map((n) => (
                    <li key={n} className="rounded border border-border/60 px-1.5 py-0.5 font-mono text-[11px]">
                      {n}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section data-testid="facet-task-drawer-acceptance">
              <h4 className="mb-1 text-[11px] font-semibold">
                {t("facetFleets.humanBoard.detailAcceptance", { defaultValue: "验收判据" })}
              </h4>
              {acceptance.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">{none}</p>
              ) : (
                <ul className="space-y-1">
                  {acceptance.map((a, i) => {
                    const label = String(a.id ?? a.target ?? a.rubric ?? a.kind ?? `#${i + 1}`);
                    return (
                      <li key={`${label}-${String(a.kind ?? "")}`} className="rounded border border-border/60 p-1.5 text-[11px]">
                        <span className="font-mono">{label}</span>
                        {typeof a.kind === "string" ? <span className="text-muted-foreground"> · {a.kind}</span> : null}
                        {typeof a.command === "string" && a.command ? (
                          <code className="mt-0.5 block break-all rounded bg-muted px-1 py-0.5 font-mono">{a.command}</code>
                        ) : null}
                        {typeof a.note === "string" && a.note ? (
                          <p className="mt-0.5 text-muted-foreground">{a.note}</p>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section data-testid="facet-task-drawer-whitelist">
              <h4 className="mb-1 text-[11px] font-semibold">
                {t("facetFleets.humanBoard.detailWhitelist", { defaultValue: "文件白名单" })}
              </h4>
              {whitelist.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">{none}</p>
              ) : (
                <ul className="space-y-0.5 font-mono text-[11px]">
                  {whitelist.map((f) => (
                    <li key={f} className="break-all">
                      {f}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section data-testid="facet-task-drawer-timeline">
              <h4 className="mb-1 text-[11px] font-semibold">
                {t("facetFleets.humanBoard.detailTimeline", { defaultValue: "事件时间线" })}
              </h4>
              {events.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">{none}</p>
              ) : (
                <>
                  {timeline.events.length > events.length ? (
                    <p className="mb-1 text-[11px] text-muted-foreground" data-testid="facet-task-drawer-timeline-truncated">
                      {t("facetFleets.humanBoard.detailTimelineTruncated", {
                        defaultValue: "显示 {{shown}} / 共 {{total}} 条事件",
                        shown: events.length,
                        total: timeline.events.length,
                      })}
                    </p>
                  ) : null}
                  <ul className="space-y-0.5">
                    {events.map((e) => (
                      <li
                        key={e.id ?? `${e.at}-${e.kind}`}
                        className="flex flex-wrap items-baseline gap-1.5 border-b border-border/40 pb-0.5 text-[11px]"
                      >
                        <span className="font-mono text-muted-foreground">{stamp(e.at)}</span>
                        <span className="font-mono">{e.kind ?? "—"}</span>
                        {e.verdict ? (
                          <span className={`text-[11px] ${
                            e.verdict === "pass" ? "text-emerald-600" :
                            e.verdict === "fail" ? "text-destructive" :
                            "text-muted-foreground"
                          }`}>{e.verdict}</span>
                        ) : null}
                        {e.reason ? <span className="text-muted-foreground">{e.reason}</span> : null}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </section>

            {canAct === true ? (
              <div className="space-y-2 border-t border-border pt-2" data-testid="facet-task-drawer-actions">
                <textarea
                  className="w-full rounded border border-border bg-background px-2 py-1 font-mono text-xs"
                  rows={2}
                  value={askText}
                  placeholder={t("facetFleets.humanBoard.askPlaceholder")}
                  onChange={(e) => setAskText(e.target.value)}
                  data-testid="facet-task-drawer-ask-input"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="xs"
                    disabled={acting !== null || !askText.trim()}
                    onClick={() => void act("ask", askText.trim())}
                    data-testid="facet-task-drawer-ask-send"
                  >
                    {t("facetFleets.humanBoard.askSend")}
                  </Button>
                  <Button
                    size="xs"
                    variant="destructive"
                    disabled={acting !== null}
                    onClick={() => setConfirmingCancel(true)}
                    data-testid="facet-task-drawer-cancel"
                  >
                    {t("facetFleets.humanBoard.detailCancel", { defaultValue: "取消任务" })}
                  </Button>
                </div>
                {result ? (
                  <p
                    className={`text-[11px] ${result.ok ? "text-emerald-600" : "text-destructive"}`}
                    data-testid="facet-task-drawer-result"
                  >
                    {result.text}
                  </p>
                ) : null}
              </div>
            ) : canAct === null ? (
              <p className="border-t border-border pt-2 text-[11px] text-muted-foreground" data-testid="facet-task-drawer-posture-unknown">
                {t("facetFleets.humanBoard.detailPostureUnknown", {
                  defaultValue: "写面姿态未读到（{{reason}}）：动作暂不可用，不是托管面禁止写",
                  reason: canActReason ?? "—",
                })}
              </p>
            ) : (
              <p className="border-t border-border pt-2 text-[11px] text-muted-foreground" data-testid="facet-task-drawer-readonly">
                {t("facetFleets.humanBoard.detailReadonly", {
                  defaultValue: "只读看板（{{reason}}）：托管面不提供写动作",
                  reason: canActReason ?? "—",
                })}
              </p>
            )}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmingCancel}
        onOpenChange={setConfirmingCancel}
        title={t("facetFleets.humanBoard.detailCancelTitle", { defaultValue: "取消这个任务？" })}
        description={t("facetFleets.humanBoard.detailCancelBody", {
          defaultValue: "取消走 tide 的 cancel 路径：写 transition + 审计事件，worker 会被通知停止。",
        })}
        confirmLabel={t("common.confirm")}
        cancelLabel={t("common.cancel")}
        variant="danger"
        onConfirm={() => void act("cancel")}
      />
    </aside>
  );
}
