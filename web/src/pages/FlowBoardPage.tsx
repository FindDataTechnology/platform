// ── Flow board page (add-task-flow, tasks 6.2–6.4) ──────────────────────────
//
// The human's table: five columns, two bypass groups, and four verbs. Every
// card here is a task — nothing is stored on this page that the engine does not
// already own.
//
// Three deliberate silences, each a spec requirement:
//   * "loading failed" and "no cards" never look alike (a blank board is a lie);
//   * dragging is a GESTURE that fires an existing verb, never a fifth verb;
//   * queue depth and admission refusal are shown as the engine reported them,
//     including "unknown".
//
// Route: /flows

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useCronStore } from "@platform/core";
import { useAuthStore } from "@/hooks/useAuth";
import { useProjectsStore } from "@/hooks/useProjectsStore";
import { PageShell } from "@/components/ui/page-shell";
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input";;
import { EmptyState, ErrorState, SkeletonList } from "@/components/ui/states-kit";
import { showToast } from "@/components/ui/toast";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { usePromptDialog } from "@/components/ui/prompt-dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { ObjectFocusBanner, ObjectFocusInspector, useObjectFocus } from "@/components/ObjectFocus";
import { Textarea } from "@/components/ui/textarea";
import { applyFilters, buildBoard, buildFlowDeclaration, buildLanes, columnOf, completionReadout, dropVerb, flowSlugFromName, refreshDelay, sortCards, unscopedNotice, type BoardCard, type BoardColumn, type BypassGroup } from "@/lib/flow-board";
import type { FlowAcceptance, FlowCard, FlowDeclaration } from "@/lib/types";

interface BoardPayload {
  flows: FlowDeclaration[];
  cards: FlowCard[];
  queueDepth: number | null;
  admissionRefusal: { used: number | null; limit: number | null; message: string } | null;
  /** Cards withheld because they belong to someone else. Content never arrives;
   *  the count does, so a board that shows fewer cards than exist explains why. */
  unscoped?: number;
}

/** What `GET /cards/:id/transcript` answers. */
interface TranscriptPayload {
  sessionId: string | null;
  exists: boolean;
  messages: { role: string; content: string; key?: string }[];
  readError?: string;
}

/** The server's assertion vocabulary; the UI never keeps a second list. */
interface AssertionKind { kind: string; requires: string[] }

interface AttemptsPayload {
  attempts: { state: string | null; success: boolean; error: string | null; time: string | null; tokens: unknown }[];
  reassignments: { at: number; from: { flowId: string | null; stationId: string | null }; to: { flowId: string | null; stationId: string | null }; actor: string | null; reason: string | null }[];
  readError: string | null;
}

interface CommentsPayload {
  items: { id: number | string; author: string | null; body: string; at: number }[];
  omitted: number;
  readError?: string | null;
}

interface OverviewItem { label: string; ok: boolean; value?: number; reason?: string }
type OverviewPayload = {
  projectId: string;
  sessions: OverviewItem;
  collections: OverviewItem;
  tasks: OverviewItem;
  cards: OverviewItem;
  pendingSignOff: OverviewItem;
};

const COLUMNS_ORDER: BoardColumn[] = ["backlog", "ready", "running", "review", "done"];
const BYPASS_ORDER: BypassGroup[] = ["failed", "not_executed"];

// View preference key + helpers. localStorage can throw (private mode, quota);
// a failed read/write degrades to the default view rather than taking the page
// down, because the preference is convenience, not state.
const VIEW_KEY = "flows.board.view";

/** 30_137 -> "30.1k". Compact enough for a card line, never rounds to "0". */
function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}
/** DB timestamps are epoch ms; history entries carry ISO strings. */
function formatWhen(value: string | number | null | undefined): string {
  if (!value) return "";
  const at = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(at) ? new Date(at).toLocaleString() : String(value);
}

type ViewMode = "single" | "lanes" | "list";
const readStoredView = (): ViewMode => {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    return v === "lanes" || v === "list" ? v : "single";
  } catch { return "single"; }
};
const writeStoredView = (v: ViewMode) => {
  try { localStorage.setItem(VIEW_KEY, v); } catch { /* preference is best-effort */ }
};

/** No criteria is a choice, never the value the form wakes up with (D4). */
type CriteriaChoice = "unset" | "none" | "criteria";
interface AcceptanceDraft { kind: string; target: string; expect: string; rubric: string }
const emptyAcceptance = (): AcceptanceDraft => ({ kind: "", target: "", expect: "", rubric: "" });

/** Compose-dialog form state. One object so reset is one call. */
interface ComposeState {
  // `edit` reuses the flow form with a pre-filled declaration.
  mode: "flow" | "edit" | "card";
  name: string;
  flowId: string;
  stationLabel: string;
  targetKind: string;
  targetRef: string;
  flowPick: string;
  stationPick: string;
  prompt: string;
  presets: { id: string; name: string }[];
  presetsError: boolean;
  /** The full stored declaration, kept so editing one station never deletes the rest. */
  editFlow: FlowDeclaration | null;
  criteria: CriteriaChoice;
  acceptance: AcceptanceDraft[];
  cardPriority: string;
  cardLabels: string;
  cardDueAt: string;
  cardAssignee: string;
}
const emptyCompose = (): ComposeState => ({
  mode: "flow", name: "", flowId: "", stationLabel: "",
  targetKind: "persona", targetRef: "", flowPick: "", stationPick: "", prompt: "",
  presets: [], presetsError: false, editFlow: null, criteria: "unset", acceptance: [],
  cardPriority: "", cardLabels: "", cardDueAt: "", cardAssignee: "",
});

async function api(method: string, url: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || data.error || `${method} ${url} (${res.status})`) as Error & { code?: string; payload?: unknown };
    err.code = data.error;
    err.payload = data;
    throw err;
  }
  return data;
}

export function FlowBoardPage() {
  const { t } = useTranslation();
  const { prompt: promptDialog, dialog: promptDialogEl } = usePromptDialog();
  const [payload, setPayload] = useState<BoardPayload | null>(null);
  const flowFocus = useObjectFocus("flow-card");
  const focusedCardId = flowFocus.id;
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  // The open card and its transcript. `null` card = closed. The transcript load
  // is per-open so a stale conversation never shows against another card.
  const [opened, setOpened] = useState<BoardCard | null>(null);
  const [transcript, setTranscript] = useState<TranscriptPayload | null>(null);
  const [transcriptLoading, setTranscriptLoading] = useState(false);
  // Board view: one axis (columns only) or lanes (columns × flow·station). The
  // choice is per-user UI state only — localStorage, no server write, because a
  // view preference is not a fact about the card.
  const [view, setViewMode] = useState<ViewMode>(() => readStoredView());
  // The compose dialog. Two modes share it: no flow yet → declare one; flows
  // exist → add a card to one. Both end by re-reading the board.
  const [composeOpen, setComposeOpen] = useState(false);
  const [compose, setCompose] = useState<ComposeState>(() => emptyCompose());
  const [composeIssues, setComposeIssues] = useState<string[]>([]);
  const [composeBusy, setComposeBusy] = useState(false);
  // Read-only vocabulary from the server; no local copy of the kinds (D11).
  const [assertionKinds, setAssertionKinds] = useState<AssertionKind[]>([]);
  // View preferences: labels/search/mine are client-side (D8); project is not.
  const [query, setQuery] = useState("");
  const [labelFilter, setLabelFilter] = useState("");
  const [mineOnly, setMineOnly] = useState(false);
  const [projectFilter, setProjectFilter] = useState("all");
  const [editPick, setEditPick] = useState("");
  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  // Detail sections load independently: one broken ledger must not blank the
  // transcript or the attempts.
  const [attempts, setAttempts] = useState<AttemptsPayload | null>(null);
  const [comments, setComments] = useState<CommentsPayload | null>(null);
  const [commentBody, setCommentBody] = useState("");
  const [dragged, setDragged] = useState<BoardCard | null>(null);
  const projects = useProjectsStore((s) => s.projects);
  const viewer = useAuthStore((s) => s.email);

  const openCard = useCallback(async (card: BoardCard) => {
    const seq = ++detailSeq.current;
    setOpened(card);
    setTranscript(null);
    setTranscriptLoading(true);
    setAttempts(null);
    setComments(null);
    setCommentBody("");
    const cardId = card.id;
    // Three separate reads, three separate failure states. A dead comment
    // table must not take the transcript or the attempt history with it.
    void api("GET", `/api/flows/cards/${cardId}/attempts`)
      .then((d: AttemptsPayload) => { if (seq === detailSeq.current) setAttempts(d); })
      .catch((err: Error) => {
        if (seq === detailSeq.current) setAttempts({ attempts: [], reassignments: [], readError: err.message });
      });
    void api("GET", `/api/flows/cards/${cardId}/comments`)
      .then((d: CommentsPayload) => { if (seq === detailSeq.current) setComments(d); })
      .catch((err: Error) => {
        if (seq === detailSeq.current) setComments({ items: [], omitted: 0, readError: err.message });
      });
    try {
      const data = (await api("GET", `/api/flows/cards/${cardId}/transcript`)) as TranscriptPayload;
      // Stamp a stable key once, at the moment the payload lands: the list never
      // reorders, and a content-derived key would collide on two identical turns.
      if (seq === detailSeq.current) {
        setTranscript({ ...data, messages: data.messages.map((m, i) => ({ ...m, key: `${cardId}-${i}` })) });
      }
    } catch (err) {
      // The failure is shown INSIDE the panel; the card itself stays usable.
      if (seq === detailSeq.current) {
        setTranscript({ sessionId: null, exists: false, messages: [], readError: (err as Error).message });
      }
    } finally {
      if (seq === detailSeq.current) setTranscriptLoading(false);
    }
  }, []);

  const load = useCallback(async ({ quiet = false }: { quiet?: boolean } = {}) => {
    // A background refresh (triggered by a task broadcast) must not flash the
    // skeleton over a board the user is reading — only the first read shows it.
    if (!quiet) setLoading(true);
    setError(null);
    try {
      // Direct read, no local mirror: a cached board that disagrees with the
      // server is the "two truths" defect in UI clothing. Project scoping is a
      // SERVER read (D8): `default` is a real value, not "no filter".
      const scope = projectFilter === "all" ? "" : `?projectId=${encodeURIComponent(projectFilter)}`;
      const data = (await api("GET", `/api/flows/board${scope}`)) as BoardPayload;
      setPayload(data);
    } catch (err) {
      // A read failure must render as a failure, never as an empty board.
      setError((err as Error).message);
      setPayload(null);
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [projectFilter]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => { void useProjectsStore.getState().load(); }, []);

  useEffect(() => {
    // An unreadable vocabulary leaves the criterion picker empty; the form
    // still works with "no criteria" chosen explicitly.
    void api("GET", "/api/flows/assertion-kinds")
      .then((d: { kinds?: AssertionKind[] }) => setAssertionKinds(d.kinds ?? []))
      .catch(() => setAssertionKinds([]));
  }, []);

  useEffect(() => {
    if (projectFilter === "all") {
      setOverview(null);
      setOverviewError(null);
      return undefined;
    }
    let alive = true;
    setOverview(null);
    setOverviewError(null);
    void api("GET", `/api/projects/${encodeURIComponent(projectFilter)}/overview`)
      .then((d: OverviewPayload) => { if (alive) setOverview(d); })
      .catch((err: Error) => { if (alive) setOverviewError(err.message); });
    return () => { alive = false; };
  }, [projectFilter]);

  // Live refresh over the EXISTING WS lane (same trigger FleetsPage uses): the
  // cron store updates on every cron_status/cron_completed broadcast, and a
  // card's state rides those. Watching it means a dispatch or a finished turn
  // shows up without a manual reload — no second polling loop, no new event.
  const cronJobsVersion = useCronStore((st) => st.jobs.map((j) => `${j.id}:${j.state ?? ""}:${j.paused ? 1 : 0}`).join("|"));
  const lastFetchRef = useRef(0);
  const detailSeq = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: cronJobsVersion is the intentional external refresh signal
  useEffect(() => {
    const wait = refreshDelay(lastFetchRef.current, Date.now());
    if (wait > 0) {
      const timer = setTimeout(() => { lastFetchRef.current = Date.now(); void load({ quiet: true }); }, wait);
      return () => clearTimeout(timer);
    }
    lastFetchRef.current = Date.now();
    void load({ quiet: true });
  }, [cronJobsVersion, load]);

  const board = useMemo(
    () => (payload ? buildBoard({ cards: payload.cards, queueDepth: payload.queueDepth, admissionRefusal: payload.admissionRefusal }) : null),
    [payload],
  );
  // Lanes are a pure cut of the SAME cards; the flat board stays the source of
  // every column decision.
  const lanes = useMemo(
    () => (payload ? buildLanes({ cards: payload.cards, flows: payload.flows, queueDepth: payload.queueDepth, admissionRefusal: payload.admissionRefusal }) : []),
    [payload],
  );
  // List-view filters are view preferences: they narrow the SAME cards and
  // never rewrite them, so buildBoard still owns every column decision (D8).
  const visibleCards = useMemo(
    () => applyFilters(payload?.cards ?? [], {
      q: query,
      labels: labelFilter ? [labelFilter] : [],
      mineOnly,
      owner: viewer,
    }),
    [payload, query, labelFilter, mineOnly, viewer],
  );
  const listBoard = useMemo(
    () => (payload ? buildBoard({ cards: sortCards(visibleCards), queueDepth: payload.queueDepth, admissionRefusal: payload.admissionRefusal }) : null),
    [payload, visibleCards],
  );
  const allLabels = useMemo(
    () => [...new Set((payload?.cards ?? []).flatMap((c) => c.card?.labels ?? []))].sort(),
    [payload],
  );
  const pickView = useCallback((v: ViewMode) => {
    setViewMode(v);
    writeStoredView(v);
  }, []);

  const openCompose = useCallback(() => {
    const hasFlows = (payload?.flows.length ?? 0) > 0;
    setCompose({ ...emptyCompose(), mode: hasFlows ? "card" : "flow", flowPick: payload?.flows[0]?.flowId ?? "" });
    setComposeIssues([]);
    setComposeOpen(true);
    // The persona picker is convenience: when the roster cannot be read the
    // reference is typed by hand rather than blocking card creation.
    void api("GET", "/api/agent/presets")
      .then((d: { presets?: { id: string; name: string }[] }) => {
        setCompose((c) => ({ ...c, presets: d.presets ?? [] }));
      })
      .catch(() => setCompose((c) => ({ ...c, presetsError: true })));
  }, [payload]);

  const openFlowEdit = useCallback((flow: FlowDeclaration) => {
    const station = flow.stations[0];
    const existing = station?.acceptance ?? [];
    setCompose({
      ...emptyCompose(),
      mode: "edit", name: flow.name, flowId: flow.flowId,
      stationLabel: station?.label ?? station?.stationId ?? "",
      targetKind: station?.target?.kind ?? "persona", targetRef: station?.target?.ref ?? "",
      editFlow: flow,
      // A stored declaration already made the choice: non-empty = criteria,
      // empty = explicitly no criteria. Only NEW flows start unset.
      criteria: existing.length ? "criteria" : "none",
      acceptance: existing.map((a) => ({
        kind: a.kind, target: a.target ?? "", expect: a.expect == null ? "" : String(a.expect), rubric: a.rubric ?? "",
      })),
    });
    setComposeIssues([]);
    setComposeOpen(true);
  }, []);

  const submitCompose = useCallback(async () => {
    if (compose.mode !== "card" && compose.criteria === "unset") {
      setComposeIssues([t("flows.compose.criteriaRequired")]);
      return;
    }
    setComposeBusy(true);
    setComposeIssues([]);
    try {
      if (compose.mode === "flow" || compose.mode === "edit") {
        const acceptance: FlowAcceptance[] = compose.criteria === "criteria"
          ? compose.acceptance.map((a, i) => {
              const item: FlowAcceptance = { id: `a${i + 1}`, kind: a.kind };
              // Only send the fields the evaluator reads for this kind; the
              // vocabulary comes from the server, not a local copy (D11).
              const requires = assertionKinds.find((k) => k.kind === a.kind)?.requires ?? ["target", "expect", "rubric"];
              if (requires.includes("target")) item.target = a.target || null;
              if (requires.includes("expect")) {
                item.expect = a.expect === "" ? null : a.kind === "exit-code" ? Number(a.expect) : a.expect;
              }
              if (requires.includes("rubric")) item.rubric = a.rubric;
              return item;
            })
          : [];
        const decl = buildFlowDeclaration({
          name: compose.name,
          flowId: compose.editFlow?.flowId || compose.flowId || flowSlugFromName(compose.name),
          station: { label: compose.stationLabel, kind: compose.targetKind, ref: compose.targetRef },
          acceptance,
        });
        if (compose.editFlow) {
          // PUT replaces the whole declaration. Editing station 1 must not
          // silently delete the later stations or move cards already parked on
          // this one — keep its id and the rest of the list verbatim.
          const first = decl.stations[0];
          if (first) {
            first.stationId = compose.editFlow.stations[0]?.stationId ?? first.stationId;
            decl.stations.push(...compose.editFlow.stations.slice(1));
          }
        }
        await api("PUT", `/api/flows/${encodeURIComponent(decl.flowId)}`, decl);
      } else {
        // create = arrange only. The card exists and is addressable; nothing is
        // enqueued until someone dispatches it (task-flow-board: "建卡不启跑").
        const cardBlock = {
          priority: compose.cardPriority.trim() || null,
          labels: compose.cardLabels.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
          dueAt: compose.cardDueAt || null,
          assignee: compose.cardAssignee.trim() || null,
        };
        await api("POST", `/api/flows/${encodeURIComponent(compose.flowPick)}/cards`, {
          prompt: compose.prompt,
          stationId: compose.stationPick || undefined,
          card: cardBlock,
          projectId: projectFilter === "all" || projectFilter === "default" ? null : projectFilter,
        });
      }
      setComposeOpen(false);
      await load({ quiet: true });
    } catch (err) {
      // The server's refusals are structured and already name the field + the
      // legal values — shown verbatim rather than re-worded.
      const e = err as Error & { payload?: { issues?: { field?: string; error?: string }[] } };
      const issues = e.payload?.issues?.map((i) => [i.field, i.error].filter(Boolean).join(": ")) ?? [];
      setComposeIssues(issues.length ? issues : [e.message]);
    } finally {
      setComposeBusy(false);
    }
  }, [compose, assertionKinds, projectFilter, load, t]);

  const run = useCallback(
    async (label: string, fn: () => Promise<unknown>) => {
      setBusy(label);
      try {
        await fn();
        await load();
      } catch (err) {
        const e = err as Error & { code?: string; payload?: unknown };
        // The refusal reasons are the teaching surface: a blocked card names
        // its blocker, an unreviewed card names the failed criterion.
        const detail = JSON.stringify((e.payload as { blockedBy?: unknown })?.blockedBy ?? "");
        showToast({ severity: "error", title: e.code === "card_blocked" ? `${t("flows.error.blocked")}${detail}` : e.message });
      } finally {
        setBusy(null);
      }
    },
    [load, t],
  );

  const dispatch = (c: BoardCard) => run(`dispatch:${c.id}`, () => api("POST", `/api/flows/cards/${c.id}/dispatch`, {}));
  const accept = (c: BoardCard) =>
    run(`accept:${c.id}`, () =>
      api("POST", `/api/flows/cards/${c.id}/accept`, { artifacts: (c.history ?? []).length ? [] : [] }).catch(async (err) => {
        const e = err as Error & { code?: string };
        // "no criteria" and "criteria failed" are both routable to the signed
        // override — but only with a reason, which is the whole point.
        if (e.code === "no_criteria" || e.code === "criteria_failed") {
          const reason = (await promptDialog({ title: t("flows.error.overrridePrompt") })) ?? "";
          if (!reason.trim()) throw new Error(t("flows.error.cancelNoReason"));
          return api("POST", `/api/flows/cards/${c.id}/accept`, { override: { reason } });
        }
        throw err;
      }),
    );
  const sendBack = (c: BoardCard) =>
    run(`return:${c.id}`, async () => {
      const reason = (await promptDialog({ title: t("flows.error.returnPrompt") })) ?? "";
      if (!reason.trim()) throw new Error(t("flows.error.cancelNoReturn"));
      return api("POST", `/api/flows/cards/${c.id}/return`, { reason });
    });

  const addComment = useCallback(async () => {
    const cardId = opened?.id;
    const body = commentBody.trim();
    if (!cardId || !body) return;
    try {
      await api("POST", `/api/flows/cards/${cardId}/comments`, { body });
      setComments(await api("GET", `/api/flows/cards/${cardId}/comments`) as CommentsPayload);
      setCommentBody("");
    } catch (err) {
      // A failed append is a toast; the existing comments stay readable.
      showToast({ severity: "error", title: (err as Error).message });
    }
  }, [opened?.id, commentBody]);

  const renderCard = (c: BoardCard, stationLabel: string) => {
    // Completion economics, from the card alone. USD is only shown when the
    // server could attribute a real settlement; otherwise the price-table
    // estimate carries a "≈" so it is never mistaken for a billed amount.
    const { cost } = completionReadout(c);
    const usdText = cost.usd !== null ? `$${cost.usd.toFixed(4)}` : null;
    const estimateText = cost.value_usd !== null ? `≈$${cost.value_usd.toFixed(4)}` : null;
    const tokenText = cost.tokens !== null ? `${formatCount(cost.tokens)} tok` : null;
    const costText = usdText ?? estimateText ?? t("flows.cost.unknown");
    const costTitle = cost.reason ?? cost.basis ?? "";
    return (
    <div
      key={c.id}
      className={`cursor-grab rounded-md border bg-card p-3 ${
        c.id === focusedCardId ? "border-primary ring-2 ring-primary/30" : "border-border"
      }`}
      data-testid="flow-card"
      data-card-id={c.id}
      data-focused={c.id === focusedCardId ? "true" : undefined}
      draggable
      onDragStart={(e) => {
        setDragged(c);
        e.dataTransfer.setData("text/plain", c.id);
        e.dataTransfer.effectAllowed = "move";
      }}
      onDragEnd={() => setDragged(null)}
      // Whole card opens the detail; the verb buttons below stop the event so
      // a dispatch click never doubles as "open".
      onClick={() => void openCard(c)}
    >
      <p className="line-clamp-2 text-sm">{c.title || c.prompt}</p>
      {c.card?.priority || c.card?.assignee || c.card?.dueAt || c.card?.labels?.length ? (
        <p className="mt-1 text-xs text-muted-foreground" data-testid="flow-card-attrs">
          {[c.card?.priority, c.card?.assignee, c.card?.dueAt, ...(c.card?.labels ?? []).map((l) => `#${l}`)]
            .filter(Boolean).join(" · ")}
        </p>
      ) : null}
      {stationLabel ? <p className="mt-1 text-xs text-muted-foreground">{stationLabel}</p> : null}
      {c.blocked ? (
        <p className="mt-1 text-xs text-warning">{t("flows.blockedBy", { names: c.blockedByTitles.join(t("common.listSeparator")) })}</p>
      ) : null}
      {c.error ? <p className="mt-1 line-clamp-2 text-xs text-destructive">{c.error}</p> : null}
      {cost.tokens !== null || cost.value_usd !== null || cost.usd !== null ? (
        <p className="mt-1 text-xs text-muted-foreground" data-testid="flow-card-cost" title={costTitle}>
          {costText}
          {tokenText ? ` · ${tokenText}` : ""}
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap gap-1" onClick={(e) => e.stopPropagation()}>
        {!c.flow?.dispatchedAt && !c.blocked ? (
          <Button size="sm" variant="outline" disabled={busy === `dispatch:${c.id}`} onClick={() => dispatch(c)}>{t("flows.actions.dispatch")}</Button>
        ) : null}
        {/* Accept belongs to the REVIEW state only. Rendering it on a card
            that already carries a passing verdict invites a second signature
            on a closed card, and on an in-flight one it offers a button the
            server will refuse anyway. Caught on the real board (2026-11-20):
            two accepted cards in Done still showed "Accept". */}
        {c.state === "done" && c.flow?.verdict?.outcome !== "pass" ? (
          <Button size="sm" variant="outline" disabled={busy === `accept:${c.id}`} onClick={() => accept(c)}>{t("flows.actions.accept")}</Button>
        ) : null}
        {c.flow?.dispatchedAt ? (
          <Button size="sm" variant="ghost" disabled={busy === `return:${c.id}`} onClick={() => sendBack(c)}>{t("flows.actions.return")}</Button>
        ) : null}
      </div>
    </div>
    );
  };

  const stationLabelOf = (c: BoardCard): string => {
    if (!c.flow?.flowId || !c.flow.stationId) return "";
    const flow = payload?.flows.find((f) => f.flowId === c.flow?.flowId);
    const station = flow?.stations.find((s) => s.stationId === c.flow?.stationId);
    return [flow?.name, station?.label ?? station?.stationId].filter(Boolean).join(" · ");
  };

  const overviewCells: [string, OverviewItem][] = overview
    ? [
        ["sessions", overview.sessions],
        ["collections", overview.collections],
        ["tasks", overview.tasks],
        ["cards", overview.cards],
        ["pendingSignOff", overview.pendingSignOff],
      ]
    : [];

  // Plain functions, not memoized: dispatch/sendBack are recreated each render,
  // so a useCallback here would either lie about its deps or capture a stale
  // verb. Only two columns accept a drop (D10); the others never highlight.
  const canDrop = (col: BoardColumn) =>
    !!dragged && columnOf(dragged) !== col && dropVerb(col, dragged) !== null;
  const dropInto = (col: BoardColumn) => {
    const card = dragged;
    setDragged(null);
    if (!card || !canDrop(col)) return;
    if (dropVerb(col, card) === "dispatch") void dispatch(card);
    else void sendBack(card);
  };

  return (
    <PageShell title={t("flows.title")} titleTestId="flow-board-title">
      <div className="mb-3 flex flex-wrap items-center justify-end gap-2">
        <Select unstyled
          value={projectFilter}
          onChange={(e) => setProjectFilter(e.target.value)}
          className="h-7 rounded-md border border-input bg-background px-2 text-xs"
          data-testid="flow-project-filter"
          aria-label={t("flows.project.filter")}
        >
          <option value="all">{t("flows.project.all")}</option>
          <option value="default">{t("sidebar.defaultProject")}</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
        <Select
          value={editPick}
          onChange={(e) => setEditPick(e.target.value)}
          className="h-7 w-auto text-xs"
          data-testid="flow-edit-pick"
          aria-label={t("flows.compose.editFlow")}
        >
          <option value="">{t("flows.compose.editFlow")}</option>
          {(payload?.flows ?? []).map((f) => <option key={f.flowId} value={f.flowId}>{f.name}</option>)}
        </Select>
        <Button
          size="sm"
          variant="outline"
          disabled={!editPick}
          data-testid="flow-edit-open"
          onClick={() => {
            const flow = payload?.flows.find((f) => f.flowId === editPick);
            if (flow) openFlowEdit(flow);
          }}
        >
          {t("flows.compose.edit")}
        </Button>
        <Button size="sm" onClick={openCompose} data-testid="flow-compose-open">{t("flows.compose.title")}</Button>
      </div>
      {loading ? <SkeletonList rows={6} /> : null}
      <ObjectFocusBanner
        show={
          Boolean(focusedCardId) &&
          !loading &&
          !error &&
          payload !== null &&
          !(payload.cards ?? []).some((c) => c.id === focusedCardId)
        }
      />
      <ObjectFocusInspector
        kind="flow-card"
        id={focusedCardId}
        skip={
          !loading &&
          !error &&
          payload !== null &&
          !(payload.cards ?? []).some((c) => c.id === focusedCardId)
        }
      />
      {!loading && error ? (
        <ErrorState message={t("flows.error.readWithDetail", { detail: error })} onRetry={() => void load()} />
      ) : null}
      {!loading && !error && board ? (
        <div className="space-y-4">
          {/* Queue truth: depth and refusal are the engine's numbers. "unknown"
              stays unknown — it is not 0. */}
          <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
            <span>{t("flows.queue.depthLine", { value: board.queueDepth === null ? t("flows.queue.unknown") : board.queueDepth })}</span>
            <div className="flex items-center gap-1" data-testid="flow-view-toggle" aria-label={t("flows.view.toggle")}>
              <Button size="sm" variant={view === "single" ? "outline" : "ghost"} onClick={() => pickView("single")} data-testid="flow-view-single">
                {t("flows.view.single")}
              </Button>
              <Button size="sm" variant={view === "lanes" ? "outline" : "ghost"} onClick={() => pickView("lanes")} data-testid="flow-view-lanes">
                {t("flows.view.lanes")}
              </Button>
              <Button size="sm" variant={view === "list" ? "outline" : "ghost"} onClick={() => pickView("list")} data-testid="flow-view-list">
                {t("flows.view.list")}
              </Button>
            </div>
            {board.admissionRefusal ? (
              <span className="text-warning">{board.admissionRefusal.message}</span>
            ) : null}
            {/* The withheld count explains a shorter board. It is not rendered at
                zero: a line that is always there stops being read. */}
            {unscopedNotice(payload?.unscoped) !== null ? (
              <span data-testid="flow-unscoped">{t("flows.unscoped", { count: unscopedNotice(payload?.unscoped) })}</span>
            ) : null}
          </div>

          {projectFilter !== "all" ? (
            <div className="rounded-md border border-border p-3" data-testid="flow-project-overview">
              <h3 className="text-xs font-medium text-muted-foreground">{t("flows.project.overview")}</h3>
              {overviewError ? <p className="mt-1 text-xs text-destructive">{t("flows.project.readError")}{overviewError}</p> : null}
              {!overview && !overviewError ? <p className="mt-1 text-xs text-muted-foreground">…</p> : null}
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                {overviewCells.map(([key, item]) => (
                  <span key={key} data-testid={`flow-overview-${key}`} title={item.reason ?? ""}>
                    {t("flows.project.cell", { label: t(`flows.project.${key}`), value: item.ok ? item.value : t("flows.project.unknown") })}
                  </span>
                ))}
              </div>
            </div>
          ) : null}

          {view === "list" ? (
            <div className="flex flex-wrap items-center gap-2" data-testid="flow-filters">
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("flows.filter.search")}
                aria-label={t("flows.filter.search")}
                className="h-8 w-48 text-xs"
                data-testid="flow-filter-q"
              />
              <Select
                value={labelFilter}
                onChange={(e) => setLabelFilter(e.target.value)}
                className="h-8 w-auto text-xs"
                aria-label={t("flows.filter.labels")}
                data-testid="flow-filter-label"
              >
                <option value="">{t("flows.filter.allLabels")}</option>
                {allLabels.map((label) => <option key={label} value={label}>{label}</option>)}
              </Select>
              <label className="flex items-center gap-1 text-xs">
                <Checkbox unstyled
                  checked={mineOnly}
                  onChange={(e) => setMineOnly(e.target.checked)}
                  data-testid="flow-filter-mine"
                />
                {t("flows.filter.mineOnly")}
              </label>
            </div>
          ) : null}

          {view === "list" && listBoard && visibleCards.length === 0 ? (
            <EmptyState title={t("flows.filter.noMatch")} hint={t("flows.filter.noMatchHint")} />
          ) : view === "list" && listBoard ? (
            <div className="space-y-3" data-testid="flow-list">
              {COLUMNS_ORDER.map((col) => (
                <section key={col} className="rounded-md border border-border p-2">
                  <h3 className="mb-1 text-xs font-medium text-muted-foreground">
                    {t("flows.withCount", { label: t(`flows.columns.${col}`), count: listBoard.columns[col].length })}
                  </h3>
                  <ul className="divide-y divide-border">
                    {listBoard.columns[col].map((c) => (
                      <li key={c.id} className="flex flex-wrap items-center gap-2 py-2 text-xs" data-testid="flow-list-row" data-card-id={c.id}>
                        <Button variant="bare" className="text-left font-medium hover:underline" onClick={() => void openCard(c)}>
                          {c.title || c.prompt}
                        </Button>
                        <span className="text-muted-foreground">{stationLabelOf(c)}</span>
                        {c.card?.labels?.length ? <span>{c.card.labels.map((l) => `#${l}`).join(" ")}</span> : null}
                        {c.card?.dueAt ? <span className="text-muted-foreground">{c.card.dueAt}</span> : null}
                        <span className="ml-auto text-muted-foreground">{t(`flows.columns.${columnOf(c) as BoardColumn}`)}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
              {BYPASS_ORDER.map((g) => listBoard.bypass[g].length ? (
                <section key={g} className="rounded-md border border-border p-2">
                  <h3 className="mb-1 text-xs font-medium text-muted-foreground">{t("flows.withCount", { label: t(`flows.bypass.${g}`), count: listBoard.bypass[g].length })}</h3>
                  <ul className="divide-y divide-border">
                    {listBoard.bypass[g].map((c) => (
                      <li key={c.id} className="flex flex-wrap items-center gap-2 py-2 text-xs" data-testid="flow-list-row" data-card-id={c.id}>
                        <Button variant="bare" className="text-left font-medium hover:underline" onClick={() => void openCard(c)}>
                          {c.title || c.prompt}
                        </Button>
                        <span className="text-muted-foreground">{stationLabelOf(c)}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null)}
            </div>
          ) : payload?.cards.length === 0 ? (
            <EmptyState title={t("flows.empty.title")} hint={t("flows.empty.hint")} />
          ) : view === "lanes" ? (
            <div className="space-y-3" data-testid="flow-lanes">
              {lanes.map((lane) => (
                <section key={lane.key} className="rounded-md border border-border p-2" data-testid="flow-lane" data-lane-key={lane.key}>
                  <h3 className="mb-2 text-xs font-medium text-muted-foreground">{lane.label}</h3>
                  <div className="grid gap-3 md:grid-cols-5">
                    {COLUMNS_ORDER.map((col) => (
                      <div
                        key={col}
                        className={`rounded-lg bg-muted/30 p-2 ${canDrop(col) ? "ring-1 ring-inset ring-primary/40" : ""}`}
                        onDragOver={(e) => { if (canDrop(col)) e.preventDefault(); }}
                        onDrop={(e) => { e.preventDefault(); dropInto(col); }}
                      >
                        <h4 className="mb-1 flex items-center justify-between gap-2 text-[11px] font-medium text-foreground"><span>{t(`flows.columns.${col}`)}</span><span className="rounded-full bg-muted px-1.5 font-normal text-muted-foreground">{lane.board.columns[col].length}</span></h4>
                        <div className="space-y-2">
                          {lane.board.columns[col].map((c) => renderCard(c, ""))}
                        </div>
                      </div>
                    ))}
                  </div>
                  {BYPASS_ORDER.map((g) =>
                    lane.board.bypass[g].length ? (
                      <div key={g} className="mt-2">
                        <h4 className="mb-1 text-[11px] text-muted-foreground">{t("flows.withCount", { label: t(`flows.bypass.${g}`), count: lane.board.bypass[g].length })}</h4>
                        <div className="grid gap-2 md:grid-cols-4">
                          {lane.board.bypass[g].map((c) => renderCard(c, ""))}
                        </div>
                      </div>
                    ) : null,
                  )}
                </section>
              ))}
            </div>
          ) : (
            <>
              <div className="grid gap-3 md:grid-cols-5">
                {COLUMNS_ORDER.map((col) => (
                  <section
                    key={col}
                    className={`rounded-lg border border-border/70 bg-muted/30 p-2 ${canDrop(col) ? "ring-1 ring-inset ring-primary/40" : ""}`}
                    onDragOver={(e) => { if (canDrop(col)) e.preventDefault(); }}
                    onDrop={(e) => { e.preventDefault(); dropInto(col); }}
                  >
                    <h3 className="mb-2 flex items-center justify-between gap-2 text-xs font-semibold text-foreground">
                      <span>{t(`flows.columns.${col}`)}</span>
                      <span className="rounded-full bg-muted px-1.5 text-[11px] font-normal text-muted-foreground">{board.columns[col].length}</span>
                    </h3>
                    <div className="space-y-2">
                      {board.columns[col].map((c) => renderCard(c, stationLabelOf(c)))}
                    </div>
                  </section>
                ))}
              </div>

              {BYPASS_ORDER.map((g) =>
                board.bypass[g].length ? (
                  <section key={g} className="rounded-md border border-border p-2">
                    <h3 className="mb-2 text-xs font-medium text-muted-foreground">{t("flows.withCount", { label: t(`flows.bypass.${g}`), count: board.bypass[g].length })}</h3>
                    <div className="grid gap-2 md:grid-cols-4">
                      {board.bypass[g].map((c) => (
                        <div key={c.id}>
                          {renderCard(c, stationLabelOf(c))}
                          {g === "not_executed" && c.state === "skipped" ? (
                            <p className="mt-1 text-xs text-muted-foreground">
                              {/* The reason rides the record; an unreasoned skip is itself
                                  a defect worth showing rather than hiding. */}
                              {c.error || t("flows.noReason")}
                            </p>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </section>
                ) : null,
              )}
            </>
          )}
        </div>
      ) : null}

      {/* The card's detail: what it says, and the same four verbs. Read-only
          transcript — this dialog adds no write path of its own. */}
      {/* Compose: declare a minimal flow, or add a card to one. The two modes
          are one dialog because they are one act — arranging work — and the
          form is the only path that makes /flows grow a card at all. */}
      <Dialog open={composeOpen} onOpenChange={(o) => { if (!o) setComposeOpen(false); }}>
        <DialogContent data-testid="flow-compose-dialog">
          <DialogHeader>
            <DialogTitle>
              {compose.mode === "card"
                ? t("flows.compose.cardTitle")
                : compose.mode === "edit"
                  ? t("flows.compose.editFlowTitle")
                  : t("flows.compose.flowTitle")}
            </DialogTitle>
          </DialogHeader>
          {/* With flows present the dialog opens on "add a card", which has no
              criteria input — the declaration is where criteria live. Without
              this escape hatch a user who clicked 新建 could never declare one. */}
          {compose.mode === "card" ? (
            <Button
              size="sm"
              variant="ghost"
              className="self-start"
              data-testid="compose-switch-to-flow"
              onClick={() => setCompose((c) => ({ ...emptyCompose(), presets: c.presets, presetsError: c.presetsError }))}
            >
              {t("flows.compose.switchToFlow")}
            </Button>
          ) : null}
          <div className="mt-3 space-y-2">
            {compose.mode === "flow" || compose.mode === "edit" ? (
              <>
                <Label>{t("flows.compose.name")}</Label>
                <Input value={compose.name} onChange={(e) => setCompose((c) => ({ ...c, name: e.target.value }))} data-testid="compose-name" />
                <Label>{t("flows.compose.flowId")}</Label>
                <Input
                  value={compose.flowId}
                  onChange={(e) => setCompose((c) => ({ ...c, flowId: e.target.value }))}
                  placeholder={flowSlugFromName(compose.name)}
                  disabled={compose.mode === "edit"}
                  data-testid="compose-flow-id"
                />
                <Label>{t("flows.compose.stationLabel")}</Label>
                <Input value={compose.stationLabel} onChange={(e) => setCompose((c) => ({ ...c, stationLabel: e.target.value }))} data-testid="compose-station" />
                <Label>{t("flows.compose.targetKind")}</Label>
                <Select value={compose.targetKind} onChange={(e) => setCompose((c) => ({ ...c, targetKind: e.target.value }))} data-testid="compose-kind">
                  <option value="persona">persona</option>
                  <option value="a2a">a2a</option>
                  <option value="cluster">cluster</option>
                  <option value="tool">tool</option>
                </Select>
                <Label>{t("flows.compose.targetRef")}</Label>
                <Input value={compose.targetRef} onChange={(e) => setCompose((c) => ({ ...c, targetRef: e.target.value }))} data-testid="compose-ref" list="compose-preset-list" />
                <datalist id="compose-preset-list">
                  {compose.presets.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </datalist>
                {compose.presetsError ? <p className="text-xs text-warning">{t("flows.compose.noPresets")}</p> : null}
                <Label>{t("flows.compose.criteria.label")}</Label>
                {/* No criteria is a choice the operator makes, not the value
                    the form falls into (D4): empty acceptance demands a human
                    signature and must never be the silent default. */}
                <div className="flex flex-wrap gap-2" data-testid="compose-criteria-choice">
                  {(["none", "criteria"] as const).map((choice) => (
                    <Button
                      key={choice}
                      size="sm"
                      variant={compose.criteria === choice ? "outline" : "ghost"}
                      data-testid={`compose-criteria-${choice}`}
                      onClick={() => setCompose((c) => ({
                        ...c,
                        criteria: choice,
                        acceptance: choice === "criteria" && c.acceptance.length === 0
                          ? [{ ...emptyAcceptance(), kind: assertionKinds[0]?.kind ?? "" }]
                          : c.acceptance,
                      }))}
                    >
                      {t(`flows.compose.criteria.${choice}`)}
                    </Button>
                  ))}
                </div>
                {compose.criteria === "criteria" ? (
                  <div className="space-y-2" data-testid="compose-acceptance">
                    {compose.acceptance.map((a, i) => {
                      const requires = assertionKinds.find((k) => k.kind === a.kind)?.requires ?? [];
                      const patch = (p: Partial<AcceptanceDraft>) => setCompose((c) => ({
                        ...c,
                        acceptance: c.acceptance.map((row, j) => (j === i ? { ...row, ...p } : row)),
                      }));
                      return (
                        // biome-ignore lint/suspicious/noArrayIndexKey: the acceptance rows are an ordered form draft; position is the row identity
                        <div key={i} className="space-y-1 rounded-md border border-border p-2" data-testid="compose-acceptance-row">
                          <div className="flex items-center gap-2">
                            <Select
                              value={a.kind}
                              onChange={(e) => patch({ kind: e.target.value })}
                              className="h-8 text-xs"
                              data-testid="compose-acceptance-kind"
                            >
                              <option value="">{t("flows.compose.criteria.pickKind")}</option>
                              {assertionKinds.map((k) => <option key={k.kind} value={k.kind}>{k.kind}</option>)}
                            </Select>
                            <Button size="sm" variant="ghost" onClick={() => setCompose((c) => ({
                              ...c, acceptance: c.acceptance.filter((_, j) => j !== i),
                            }))}>
                              {t("flows.compose.criteria.remove")}
                            </Button>
                          </div>
                          {requires.includes("target") ? (
                            <Input value={a.target} onChange={(e) => patch({ target: e.target.value })}
                              placeholder={t("flows.compose.criteria.target")} className="h-8 text-xs"
                              data-testid="compose-acceptance-target" />
                          ) : null}
                          {requires.includes("expect") ? (
                            <Input value={a.expect} onChange={(e) => patch({ expect: e.target.value })}
                              placeholder={t("flows.compose.criteria.expect")} className="h-8 text-xs"
                              data-testid="compose-acceptance-expect" />
                          ) : null}
                          {requires.includes("rubric") ? (
                            <Textarea value={a.rubric} onChange={(e) => patch({ rubric: e.target.value })}
                              placeholder={t("flows.compose.criteria.rubric")} className="text-xs"
                              data-testid="compose-acceptance-rubric" />
                          ) : null}
                        </div>
                      );
                    })}
                    <Button size="sm" variant="outline" onClick={() => setCompose((c) => ({
                      ...c, acceptance: [...c.acceptance, { ...emptyAcceptance(), kind: assertionKinds[0]?.kind ?? "" }],
                    }))}>
                      {t("flows.compose.criteria.add")}
                    </Button>
                  </div>
                ) : null}
              </>
            ) : (
              <>
                <Label>{t("flows.compose.pickFlow")}</Label>
                <Select value={compose.flowPick} onChange={(e) => setCompose((c) => ({ ...c, flowPick: e.target.value, stationPick: "" }))} data-testid="compose-flow-pick">
                  {(payload?.flows ?? []).map((f) => <option key={f.flowId} value={f.flowId}>{f.name}</option>)}
                </Select>
                <Label>{t("flows.compose.pickStation")}</Label>
                <Select value={compose.stationPick} onChange={(e) => setCompose((c) => ({ ...c, stationPick: e.target.value }))} data-testid="compose-station-pick">
                  <option value="">—</option>
                  {(payload?.flows.find((f) => f.flowId === compose.flowPick)?.stations ?? []).map((s) => (
                    <option key={s.stationId} value={s.stationId}>{s.label ?? s.stationId}</option>
                  ))}
                </Select>
                <Label>{t("flows.compose.cardPrompt")}</Label>
                <Textarea value={compose.prompt} onChange={(e) => setCompose((c) => ({ ...c, prompt: e.target.value }))} data-testid="compose-prompt" />
                {/* The criteria the new card inherits from its station. Stated
                    here so the card is never written against an unknown bar. */}
                {(() => {
                  const flow = payload?.flows.find((f) => f.flowId === compose.flowPick);
                  const station = flow?.stations.find((s) => s.stationId === (compose.stationPick || flow?.stations[0]?.stationId));
                  const list = station?.acceptance ?? [];
                  return (
                    <div data-testid="compose-card-acceptance">
                      <Label>{t("flows.card.acceptance")}</Label>
                      {list.length ? (
                        <ul className="space-y-1 rounded-md border border-border p-2 text-xs">
                          {list.map((a) => (
                            <li key={a.id}>
                              <span className="font-medium">{a.kind}</span>
                              {a.target ? ` · ${a.target}` : ""}
                              {a.expect != null && a.expect !== "" ? ` · ${String(a.expect)}` : ""}
                              {a.rubric ? ` · ${a.rubric}` : ""}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="rounded-md border border-border p-2 text-xs text-muted-foreground">{t("flows.card.noAcceptance")}</p>
                      )}
                    </div>
                  );
                })()}
                <div className="grid gap-2 md:grid-cols-2">
                  <Label>{t("flows.compose.cardPriority")}</Label>
                  <Input value={compose.cardPriority} onChange={(e) => setCompose((c) => ({ ...c, cardPriority: e.target.value }))} data-testid="compose-card-priority" />
                  <Label>{t("flows.compose.cardLabels")}</Label>
                  <Input value={compose.cardLabels} onChange={(e) => setCompose((c) => ({ ...c, cardLabels: e.target.value }))} data-testid="compose-card-labels" />
                  <Label>{t("flows.compose.cardDueAt")}</Label>
                  <Input type="date" value={compose.cardDueAt} onChange={(e) => setCompose((c) => ({ ...c, cardDueAt: e.target.value }))} data-testid="compose-card-due" />
                  <Label>{t("flows.compose.cardAssignee")}</Label>
                  <Input value={compose.cardAssignee} onChange={(e) => setCompose((c) => ({ ...c, cardAssignee: e.target.value }))} data-testid="compose-card-assignee" />
                </div>
              </>
            )}
            {composeIssues.length ? (
              <ul className="space-y-1 text-xs text-destructive" data-testid="compose-issues">
                {composeIssues.map((m) => <li key={m}>{m}</li>)}
              </ul>
            ) : null}
          </div>
          <DialogFooter className="mt-4">
            <Button variant="outline" size="sm" onClick={() => setComposeOpen(false)}>{t("flows.compose.cancel")}</Button>
            <Button size="sm" disabled={composeBusy} onClick={() => void submitCompose()} data-testid="compose-submit">
              {compose.mode === "card" ? t("flows.compose.submitCard") : compose.mode === "edit" ? t("flows.compose.save") : t("flows.compose.submitFlow")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={opened !== null} onOpenChange={(o) => { if (!o) setOpened(null); }}>
        {opened ? (
          <DialogContent data-testid="flow-card-dialog">
            <DialogHeader>
              <DialogTitle>{opened.title || opened.prompt}</DialogTitle>
              <DialogDescription>
                {[stationLabelOf(opened), t(`flows.columns.${columnOf(opened) as BoardColumn}`)].filter(Boolean).join(" · ")}
              </DialogDescription>
            </DialogHeader>

            {/* The criteria the card will be signed off against. Read-only here:
                they are stamped onto the card at creation from the station, so
                this dialog never edits them — it just stops the worker from
                discovering the bar only after the work is done. */}
            <h4 className="mt-4 text-xs font-medium text-muted-foreground">{t("flows.card.acceptance")}</h4>
            {opened.flow?.acceptance?.length ? (
              <ul className="mt-2 space-y-1 rounded-md border border-border p-2 text-xs" data-testid="flow-card-acceptance">
                {opened.flow.acceptance.map((a) => (
                  <li key={a.id} data-testid="flow-card-acceptance-item">
                    <span className="font-medium">{a.kind}</span>
                    {a.target ? ` · ${a.target}` : ""}
                    {a.expect != null && a.expect !== "" ? ` · ${String(a.expect)}` : ""}
                    {a.rubric ? ` · ${a.rubric}` : ""}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 rounded-md border border-border p-2 text-xs text-muted-foreground" data-testid="flow-card-acceptance-empty">
                {t("flows.card.noAcceptance")}
              </p>
            )}

            <h4 className="mt-4 text-xs font-medium text-muted-foreground">{t("flows.card.transcript")}</h4>
            <div className="mt-2 max-h-64 space-y-2 overflow-y-auto rounded-md border border-border p-2" data-testid="flow-card-transcript">
              {transcriptLoading ? <p className="text-xs text-muted-foreground">…</p> : null}
              {!transcriptLoading && transcript?.readError ? (
                <p className="text-xs text-destructive">{t("flows.card.readError")}{transcript.readError}</p>
              ) : null}
              {!transcriptLoading && transcript && !transcript.readError && !transcript.exists ? (
                // Never-dispatched and empty read the same to the server; the copy
                // says which one it is without pretending it failed.
                <p className="text-xs text-muted-foreground">{t("flows.card.empty")}</p>
              ) : null}
              {/* The transcript is immutable per open, so a positional key is
                  stable; a content-derived key would collide on two identical
                  turns. The key is assigned when the payload lands. */}
              {transcript?.messages.map((m) => (
                <div key={m.key} className={m.role === "user" ? "text-xs" : "text-xs text-muted-foreground"}>
                  <span className="font-medium">{m.role === "user" ? "▸" : "◂"}</span> {m.content}
                </div>
              ))}
            </div>

            {/* Attempts and comments are two ledgers, not one stream. Each
                section keeps its own failure state: a broken comments table
                never hides the execution history or the transcript. */}
            <h4 className="mt-4 text-xs font-medium text-muted-foreground">{t("flows.card.attempts")}</h4>
            <div className="mt-2 max-h-40 space-y-1 overflow-y-auto rounded-md border border-border p-2 text-xs" data-testid="flow-card-attempts">
              {attempts?.readError ? <p className="text-destructive">{t("flows.card.readError")}{attempts.readError}</p> : null}
              {attempts && !attempts.readError && !attempts.attempts.length && !attempts.reassignments.length ? (
                <p className="text-muted-foreground">{t("flows.card.noAttempts")}</p>
              ) : null}
              {attempts?.attempts.map((a, i) => (
                <div key={`${a.time}-${a.state ?? ""}-${a.success}`} data-testid="flow-card-attempt">
                  #{i + 1} · {a.state ?? "—"} · {a.success ? t("flows.card.attemptPass") : t("flows.card.attemptFail")}
                  {a.time ? ` · ${formatWhen(a.time)}` : ""}
                  {a.error ? <span className="text-destructive"> · {a.error}</span> : null}
                </div>
              ))}
              {attempts?.reassignments.map((r) => (
                <div key={`${r.at}-${r.from?.stationId ?? ""}-${r.to?.stationId ?? ""}`} className="text-muted-foreground" data-testid="flow-card-reassignment">
                  {t("flows.card.reassignedLine", { from: r.from?.stationId ?? "—", to: r.to?.stationId ?? "—" })}
                  {r.reason ? ` · ${r.reason}` : ""} · {formatWhen(r.at)}
                </div>
              ))}
            </div>

            <h4 className="mt-4 text-xs font-medium text-muted-foreground">{t("flows.card.comments")}</h4>
            <div className="mt-2 max-h-40 space-y-2 overflow-y-auto rounded-md border border-border p-2 text-xs" data-testid="flow-card-comments">
              {comments?.readError ? <p className="text-destructive">{t("flows.card.readError")}{comments.readError}</p> : null}
              {comments && !comments.readError && !comments.items.length ? (
                <p className="text-muted-foreground">{t("flows.card.noComments")}</p>
              ) : null}
              {comments?.items.map((c) => (
                <div key={c.id} data-testid="flow-card-comment">
                  <span className="text-muted-foreground">{c.author ?? t("flows.card.unknownAuthor")} · {formatWhen(c.at)}</span>
                  <p className="whitespace-pre-wrap">{c.body}</p>
                </div>
              ))}
              {comments && comments.omitted > 0 ? (
                <p className="text-muted-foreground">{t("flows.card.omitted", { count: comments.omitted })}</p>
              ) : null}
            </div>
            <div className="mt-2 flex gap-2">
              <Input
                value={commentBody}
                onChange={(e) => setCommentBody(e.target.value)}
                placeholder={t("flows.card.commentPlaceholder")}
                className="h-8 text-xs"
                data-testid="flow-card-comment-input"
              />
              <Button size="sm" disabled={!commentBody.trim()} onClick={() => void addComment()} data-testid="flow-card-comment-submit">
                {t("flows.card.commentSubmit")}
              </Button>
            </div>

            <DialogFooter className="mt-4">
              <Button variant="outline" size="sm" onClick={() => setOpened(null)}>{t("flows.card.close")}</Button>
            </DialogFooter>
          </DialogContent>
        ) : null}
      </Dialog>
      {promptDialogEl}
    </PageShell>
  );
}
