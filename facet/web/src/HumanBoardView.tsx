// HumanBoardView — the three faces a PERSON reads (openspec:
// add-human-tide-board 2.1; user 2026-12-12 18:30: "coding 方案最大的问题是只有
// 命令行和 skills，不适合人查看").
//
//   我现在该关心什么  GET /api/tide/attention  (default first screen)
//   产品故事全景      GET /api/tide/stories
//   系统活动          GET /api/tide/activity
//
// Layout rules this file MUST keep (spec 人看板三视图):
//   · render rows in the ORDER the response gives them — no client-side sort
//     and no verdict recomputation (the server already ordered by severity and
//     the verdict has exactly one implementation: buildBoard).
//   · 「要求返工」/「追加指令」 appear ONLY when the attention response says
//     `intervention.available` — the server posture decides, never the card
//     (a hosted / non-loopback board must show no write entry point).
//   · `ok:false` renders ErrorState (with the server's reason); a readable but
//     empty face renders EmptyState. Zero is a fact, never a fallback.
//   · every face shows `sources` + `sampledAt`, so a number can be traced.
//
// Deep links: `#/fleets` = attention, `#/fleets?view=stories|activity`. The tab
// clicks write the hash; App.tsx derives the view and passes it down.

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, ErrorState, SkeletonList } from "@/components/ui/states-kit";
import { StatusPill } from "@/components/ui/status-pill";

export type FleetView = "attention" | "stories" | "activity";

interface AttentionVerdict {
  verdict?: string | null;
  settledAt?: number | null;
  missing?: string[];
  open?: Array<{ id: string | null; status: string | null; reason: string | null }>;
}

interface AttentionItem {
  taskId: string;
  waveId?: string | null;
  changeId?: string | null;
  repo?: string | null;
  kind?: string;
  role?: string | null;
  status: string;
  attempt?: number;
  updatedAt?: number | null;
  ageMs?: number | null;
  verdict?: AttentionVerdict | null;
  recovery?: { note?: string | null; commands?: string[] } | null;
  missing?: string[];
  blockers?: Array<{ id: string | null; status: string | null; reason: string | null }>;
  progress?: { claimSeen?: boolean; elapsedMs?: number | null; heartbeatAgeMs?: number | null; lastSeenMs?: number | null } | null;
  awaiting?: string;
}

interface AttentionResponse {
  ok: boolean;
  db?: string | null;
  sampledAt?: number;
  sources?: string[];
  intervention?: { available: boolean; reason?: string | null };
  groups?: Array<{ id: string; label: string; items: AttentionItem[] }>;
  counts?: Record<string, number>;
  total?: number;
  empty?: { reason: string };
  error?: { reason: string; detail?: string };
}

interface StoryRow {
  product: string | null;
  storyId: string | null;
  title: string | null;
  domains: string[];
  verdict: string | null;
  declaredStatus: string | null;
  scenarios: { total: number; covered: number; open: Array<string | null> };
  changes: Array<string | null>;
  reasons: string[];
}

interface StoryProduct {
  productId: string | null;
  name: string | null;
  version?: string | null;
  index: StoryRow[];
  parseError?: string | null;
}

interface StoriesResponse {
  ok: boolean;
  sampledAt?: number;
  sources?: string[];
  gateSource?: string | null;
  verdictSource?: { kind: string; ok: boolean; reason?: string };
  totals?: { products: number; stories: number; verified: number; ready: number; blocked: number; draft: number; domains: number };
  groups?: Array<{ domain: string | null; label: string; count: number; storyIds: string[] }>;
  products?: StoryProduct[];
  empty?: { reason: string };
  error?: { reason: string; detail?: unknown };
}

interface ActivityEvent {
  id: number;
  at: number;
  kind: string;
  taskId: string | null;
  changeId: string | null;
  role: string | null;
  verdict: string | null;
  outcome: string | null;
  reason: string | null;
}

interface ActivityResponse {
  ok: boolean;
  sampledAt?: number;
  sources?: string[];
  limit: number;
  count: number;
  total: number;
  events: ActivityEvent[];
  empty?: { reason: string };
  error?: { reason: string; detail?: string };
}

interface ActionResult {
  taskId: string;
  status: number;
  body: {
    ok?: boolean;
    eventId?: number | null;
    code?: string;
    error?: { reason?: string };
    trigger?: { ok?: boolean; mode?: string; note?: string | null; error?: string | null };
  } | null;
}

/** Server verdict string → shared pill kind. Unknown words stay "unknown". */
function pillOf(status: string): "failed" | "waiting" | "running" | "unknown" | "neutral" {
  if (status === "failed") return "failed";
  if (status === "blocked") return "waiting";
  if (status === "running") return "running";
  if (status === "awaiting-verdict") return "unknown";
  return "neutral";
}

function stamp(ms?: number | null): string {
  return ms ? new Date(ms).toLocaleString() : "—";
}

function SourcesLine({ sources, sampledAt }: { sources?: string[]; sampledAt?: number }) {
  const { t } = useTranslation();
  return (
    <p className="mt-2 text-[11px] text-muted-foreground">
      {t("facetFleets.humanBoard.sources")}: {(sources ?? []).join(", ") || "—"} ·{" "}
      {t("facetFleets.humanBoard.sampledAt")}: {stamp(sampledAt)}
    </p>
  );
}

export function HumanBoardView({ view = "attention" }: { view?: FleetView } = {}) {
  const { t } = useTranslation();
  const [attention, setAttention] = useState<AttentionResponse | null>(null);
  const [attnLoading, setAttnLoading] = useState(false);
  const [attnErr, setAttnErr] = useState<string | null>(null);
  const [stories, setStories] = useState<StoriesResponse | null>(null);
  const [storiesErr, setStoriesErr] = useState<string | null>(null);
  const [activity, setActivity] = useState<ActivityResponse | null>(null);
  const [activityErr, setActivityErr] = useState<string | null>(null);
  const [changeFilter, setChangeFilter] = useState("");
  const [changeApplied, setChangeApplied] = useState<string | null>(null);
  const [askFor, setAskFor] = useState<string | null>(null);
  const [askText, setAskText] = useState("");
  const [acting, setActing] = useState<string | null>(null);
  const [result, setResult] = useState<ActionResult | null>(null);

  const loadAttention = useCallback(async () => {
    setAttnLoading(true);
    setAttnErr(null);
    try {
      const r = await fetch("/api/tide/attention", { cache: "no-store" });
      const body = (await r.json().catch(() => null)) as AttentionResponse | null;
      if (!body) {
        setAttention(null);
        setAttnErr(`HTTP ${r.status}`);
        return;
      }
      setAttention(body);
      if (!body.ok) setAttnErr(body.error?.reason ?? `HTTP ${r.status}`);
    } catch {
      setAttention(null);
      setAttnErr("network");
    } finally {
      setAttnLoading(false);
    }
  }, []);

  const loadStories = useCallback(async () => {
    setStoriesErr(null);
    try {
      const r = await fetch("/api/tide/stories", { cache: "no-store" });
      const body = (await r.json().catch(() => null)) as StoriesResponse | null;
      if (!body) {
        setStories(null);
        setStoriesErr(`HTTP ${r.status}`);
        return;
      }
      setStories(body);
      if (!body.ok) setStoriesErr(body.error?.reason ?? `HTTP ${r.status}`);
    } catch {
      setStories(null);
      setStoriesErr("network");
    }
  }, []);

  const loadActivity = useCallback(async (change: string | null) => {
    setActivityErr(null);
    try {
      const q = change ? `?change=${encodeURIComponent(change)}` : "";
      const r = await fetch(`/api/tide/activity${q}`, { cache: "no-store" });
      const body = (await r.json().catch(() => null)) as ActivityResponse | null;
      if (!body) {
        setActivity(null);
        setActivityErr(`HTTP ${r.status}`);
        return;
      }
      setActivity(body);
      if (!body.ok) setActivityErr(body.error?.reason ?? `HTTP ${r.status}`);
    } catch {
      setActivity(null);
      setActivityErr("network");
    }
  }, []);

  // Each view requests ONLY its own face: the first screen is attention, not
  // the flat task table and not the (expensive) board rebuild. `*Err === null`
  // guards the retry loop: a failed load must wait for the user's Retry, not
  // refetch on every render tick.
  useEffect(() => {
    if (view === "attention" && attention === null && !attnLoading && attnErr === null) void loadAttention();
    if (view === "stories" && stories === null && storiesErr === null) void loadStories();
    if (view === "activity" && activity === null && activityErr === null) void loadActivity(changeApplied);
  }, [view, attention, attnLoading, attnErr, loadAttention, stories, storiesErr, loadStories, activity, activityErr, changeApplied, loadActivity]);

  const goto = (next: FleetView) => {
    window.location.hash = next === "attention" ? "#/fleets" : `#/fleets?view=${next}`;
  };

  const intervene = async (taskId: string, action: "rework" | "ask", text?: string) => {
    setActing(taskId);
    setResult(null);
    try {
      const r = await fetch("/api/tide/intervene", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ taskId, action, ...(text ? { text } : {}) }),
      });
      const body = (await r.json().catch(() => null)) as ActionResult["body"];
      setResult({ taskId, status: r.status, body });
      if (r.status === 202) {
        setAskFor(null);
        setAskText("");
      }
      await loadAttention();
    } catch {
      setResult({ taskId, status: 0, body: null });
    } finally {
      setActing(null);
    }
  };

  const tabs: Array<{ id: FleetView; label: string }> = [
    { id: "attention", label: t("facetFleets.humanBoard.tabAttention") },
    { id: "stories", label: t("facetFleets.humanBoard.tabStories") },
    { id: "activity", label: t("facetFleets.humanBoard.tabActivity") },
  ];

  return (
    <section className="space-y-3" data-testid="facet-human-board">
      <div role="tablist" className="flex flex-wrap items-center gap-1" data-testid="facet-human-board-tabs">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={view === tab.id}
            onClick={() => goto(tab.id)}
            data-testid={`facet-human-board-tab-${tab.id}`}
            className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
              view === tab.id ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:bg-muted/60"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {view === "attention" ? (
        <Card
          title={t("facetFleets.humanBoard.attentionTitle")}
          actions={
            <Button size="xs" variant="outline" onClick={() => void loadAttention()} disabled={attnLoading} data-testid="facet-human-board-refresh">
              {t("facetFleets.humanBoard.refresh")}
            </Button>
          }
          data-testid="facet-human-board-attention"
        >
          {attnErr ? (
            <ErrorState
              message={`${t("facetFleets.humanBoard.errorRead")}: ${attnErr}`}
              onRetry={() => void loadAttention()}
              retryLabel={t("common.retry")}
            />
          ) : attention === null ? (
            <SkeletonList rows={3} />
          ) : attention.empty && (attention.total ?? 0) === 0 ? (
            <EmptyState
              title={t("facetFleets.humanBoard.emptyAttention")}
              hint={attention.empty.reason}
            />
          ) : (
            <div className="space-y-4">
              {attention.intervention?.available !== true ? (
                <p className="text-[11px] text-muted-foreground" data-testid="facet-human-board-readonly">
                  {t("facetFleets.humanBoard.interventionOff", { reason: attention.intervention?.reason ?? "—" })}
                </p>
              ) : null}
              {(attention.groups ?? []).map((group) => (
                <div key={group.id} data-testid={`facet-human-board-group-${group.id}`}>
                  <h3 className="mb-1.5 text-xs font-semibold text-foreground">
                    {t(`facetFleets.humanBoard.groups.${group.id}`, { defaultValue: group.label })} · {group.items.length}
                  </h3>
                  {group.items.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground">{t("facetFleets.humanBoard.groupEmpty")}</p>
                  ) : (
                    <ul className="space-y-1.5">
                      {group.items.map((item) => (
                        <li key={item.taskId} className="rounded border border-border/60 p-2" data-testid={`facet-human-board-item-${item.taskId}`}>
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <StatusPill status={pillOf(item.status)} label={item.status} />
                            <span className="font-mono">{item.changeId ?? item.taskId}</span>
                            <span className="text-muted-foreground">{item.role ?? item.kind ?? "—"}</span>
                            {item.verdict?.verdict ? (
                              <span className="text-muted-foreground">
                                {t("facetFleets.humanBoard.verdict")}: {item.verdict.verdict}
                              </span>
                            ) : null}
                          </div>
                          <p className="mt-1 font-mono text-[11px] text-muted-foreground">{item.taskId} · {item.waveId ?? "—"}</p>
                          {(item.missing?.length ?? 0) > 0 ? (
                            <p className="mt-1 text-[11px] text-destructive">
                              {t("facetFleets.humanBoard.missing")}: {item.missing?.join(", ")}
                            </p>
                          ) : null}
                          {(item.blockers?.length ?? 0) > 0 ? (
                            <p className="mt-1 text-[11px] text-muted-foreground">
                              {item.blockers?.map((b) => `${b.id ?? "?"}=${b.status ?? "?"}`).join(" · ")}
                            </p>
                          ) : null}
                          {item.recovery?.note ? (
                            <p className="mt-1 text-[11px] text-muted-foreground">
                              {t("facetFleets.humanBoard.recovery")}: {item.recovery.note}
                            </p>
                          ) : null}
                          {item.progress ? (
                            <p className="mt-1 text-[11px] text-muted-foreground">
                              {t("facetFleets.humanBoard.progress")}:{" "}
                              {item.progress.claimSeen
                                ? `claim · elapsed ${Math.round((item.progress.elapsedMs ?? 0) / 1000)}s · heartbeat ${Math.round((item.progress.heartbeatAgeMs ?? 0) / 1000)}s`
                                : `no claim · last seen ${Math.round((item.progress.lastSeenMs ?? 0) / 1000)}s`}
                            </p>
                          ) : null}

                          {/* Write entry points: server posture only (spec:
                              intervention.available). A hosted board must not
                              show these even for a failed card. */}
                          {attention.intervention?.available === true && (item.status === "failed" || item.status === "blocked") ? (
                            <div className="mt-2 flex flex-wrap items-center gap-2">
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={acting === item.taskId}
                                onClick={() => void intervene(item.taskId, "rework")}
                                data-testid={`facet-human-board-rework-${item.taskId}`}
                              >
                                {t("facetFleets.humanBoard.rework")}
                              </Button>
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={acting === item.taskId}
                                onClick={() => {
                                  setAskFor(askFor === item.taskId ? null : item.taskId);
                                  setAskText("");
                                }}
                                data-testid={`facet-human-board-ask-${item.taskId}`}
                              >
                                {t("facetFleets.humanBoard.ask")}
                              </Button>
                            </div>
                          ) : null}
                          {askFor === item.taskId ? (
                            <div className="mt-2 space-y-1">
                              <textarea
                                className="w-full rounded border border-border bg-background px-2 py-1 text-xs"
                                rows={2}
                                value={askText}
                                placeholder={t("facetFleets.humanBoard.askPlaceholder")}
                                onChange={(e) => setAskText(e.target.value)}
                                data-testid={`facet-human-board-ask-input-${item.taskId}`}
                              />
                              <Button
                                size="xs"
                                disabled={acting === item.taskId || !askText.trim()}
                                onClick={() => void intervene(item.taskId, "ask", askText.trim())}
                                data-testid={`facet-human-board-ask-send-${item.taskId}`}
                              >
                                {t("facetFleets.humanBoard.askSend")}
                              </Button>
                            </div>
                          ) : null}
                          {result?.taskId === item.taskId ? (
                            <p className="mt-1 text-[11px]" data-testid={`facet-human-board-result-${item.taskId}`}>
                              {result.status === 202
                                ? `${t("facetFleets.humanBoard.actionDone")} #${result.body?.eventId ?? "?"}${
                                    result.body?.trigger?.note ? ` · ${result.body.trigger.note}` : ""
                                  }${result.body?.trigger?.ok === false ? ` · ${t("facetFleets.humanBoard.triggerFailed")}: ${result.body.trigger.error ?? ""}` : ""}`
                                : `${t("facetFleets.humanBoard.actionFailed")} (${result.status || "network"}) · ${
                                    result.body?.error?.reason ?? result.body?.code ?? ""
                                  }`}
                            </p>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
              <SourcesLine sources={attention.sources} sampledAt={attention.sampledAt} />
            </div>
          )}
        </Card>
      ) : null}

      {view === "stories" ? (
        <Card title={t("facetFleets.humanBoard.storiesTitle")} data-testid="facet-human-board-stories">
          {storiesErr ? (
            <ErrorState message={`${t("facetFleets.humanBoard.errorRead")}: ${storiesErr}`} onRetry={() => void loadStories()} retryLabel={t("common.retry")} />
          ) : stories === null ? (
            <SkeletonList rows={3} />
          ) : stories.empty && (stories.totals?.stories ?? 0) === 0 ? (
            <EmptyState title={t("facetFleets.humanBoard.emptyStories")} hint={stories.empty.reason} />
          ) : (
            <div className="space-y-3">
              {stories.verdictSource && stories.verdictSource.ok !== true ? (
                <p className="text-[11px] text-destructive" data-testid="facet-human-board-verdict-source">
                  {t("facetFleets.humanBoard.verdictSourceOff")}: {stories.verdictSource.reason ?? stories.gateSource ?? "unknown"}
                </p>
              ) : null}
              {stories.totals ? (
                <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3 lg:grid-cols-6" data-testid="facet-human-board-story-totals">
                  {([
                    ["products", stories.totals.products],
                    ["stories", stories.totals.stories],
                    ["verified", stories.totals.verified],
                    ["ready", stories.totals.ready],
                    ["blocked", stories.totals.blocked],
                    ["draft", stories.totals.draft],
                  ] as const).map(([key, n]) => (
                    <div key={key} className="rounded border border-border/60 p-2">
                      <div className="text-[11px] text-muted-foreground">{t(`facetFleets.humanBoard.totals.${key}`)}</div>
                      <div className="text-sm font-semibold">{n}</div>
                    </div>
                  ))}
                </div>
              ) : null}
              <div className="flex flex-wrap gap-1" data-testid="facet-human-board-domains">
                {(stories.groups ?? []).map((g) => (
                  <span key={g.domain ?? "__none"} className="rounded border border-border/60 px-2 py-0.5 text-[11px] text-muted-foreground">
                    {g.domain ?? t("facetFleets.humanBoard.noDomain")} · {g.count}
                  </span>
                ))}
              </div>
              {(stories.products ?? []).map((p) => (
                <div key={p.productId ?? p.name ?? "product"} className="rounded border border-border/60 p-2">
                  <div className="mb-1 flex flex-wrap items-baseline gap-2">
                    <span className="text-sm font-medium">{p.name ?? p.productId ?? "—"}</span>
                    <span className="text-[11px] text-muted-foreground">{p.version ?? ""}</span>
                    {p.parseError ? <span className="text-[11px] text-destructive">{p.parseError}</span> : null}
                  </div>
                  <div className="grid grid-cols-1 gap-1 sm:grid-cols-2 lg:grid-cols-3">
                    {(p.index ?? []).map((s) => {
                      const tone =
                        s.verdict === "verified" || s.verdict === "pass"
                          ? "border-emerald-600/40"
                          : s.verdict === "blocked" || s.verdict === "fail"
                            ? "border-destructive/50"
                            : "border-border/60";
                      return (
                        <div key={`${s.product ?? "-"}/${s.storyId ?? "-"}`} className={`rounded border p-1.5 text-[11px] ${tone}`} title={s.reasons.join("; ")}>
                          <div className="truncate font-medium text-foreground">{s.title ?? s.storyId ?? "—"}</div>
                          <div className="mt-0.5 text-muted-foreground">
                            {t("facetFleets.humanBoard.verdict")}: {s.verdict ?? "—"} · {t("facetFleets.humanBoard.declaredStatus")}: {s.declaredStatus ?? "—"}
                          </div>
                          <div className="text-muted-foreground">
                            {t("facetFleets.humanBoard.coverage", { covered: s.scenarios.covered, total: s.scenarios.total })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
              <SourcesLine sources={stories.sources} sampledAt={stories.sampledAt} />
            </div>
          )}
        </Card>
      ) : null}

      {view === "activity" ? (
        <Card
          title={t("facetFleets.humanBoard.activityTitle")}
          actions={
            <Button size="xs" variant="outline" onClick={() => void loadActivity(changeApplied)} data-testid="facet-human-board-activity-refresh">
              {t("facetFleets.humanBoard.refresh")}
            </Button>
          }
          data-testid="facet-human-board-activity"
        >
          {activityErr ? (
            <ErrorState message={`${t("facetFleets.humanBoard.errorRead")}: ${activityErr}`} onRetry={() => void loadActivity(changeApplied)} retryLabel={t("common.retry")} />
          ) : activity === null ? (
            <SkeletonList rows={3} />
          ) : (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  className="rounded border border-border bg-background px-2 py-1 text-xs"
                  value={changeFilter}
                  placeholder={t("facetFleets.humanBoard.changePlaceholder")}
                  onChange={(e) => setChangeFilter(e.target.value)}
                  data-testid="facet-human-board-change-filter"
                />
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    const next = changeFilter.trim() || null;
                    setChangeApplied(next);
                    void loadActivity(next);
                  }}
                  data-testid="facet-human-board-change-apply"
                >
                  {t("facetFleets.humanBoard.filterApply")}
                </Button>
                <span className="text-[11px] text-muted-foreground">
                  {t("facetFleets.humanBoard.activityCount", { count: activity.count, total: activity.total, limit: activity.limit })}
                </span>
              </div>
              {activity.empty && activity.count === 0 ? (
                <EmptyState title={t("facetFleets.humanBoard.emptyActivity")} hint={activity.empty.reason} />
              ) : (
                <ul className="space-y-1" data-testid="facet-human-board-activity-list">
                  {activity.events.map((e) => (
                    <li key={e.id} className="flex flex-wrap items-baseline gap-2 border-b border-border/40 pb-1 text-[11px]">
                      <span className="font-mono text-muted-foreground">{stamp(e.at)}</span>
                      <span className="font-mono">{e.kind}</span>
                      <span className="text-muted-foreground">{e.changeId ?? e.taskId ?? "—"}</span>
                      {e.role ? <span className="text-muted-foreground">{e.role}</span> : null}
                      {e.verdict ? <span>{t("facetFleets.humanBoard.verdict")}: {e.verdict}</span> : null}
                      {e.outcome ? <span className="text-muted-foreground">→ {e.outcome}</span> : null}
                      {e.reason ? <span className="text-muted-foreground">{e.reason}</span> : null}
                    </li>
                  ))}
                </ul>
              )}
              <SourcesLine sources={activity.sources} sampledAt={activity.sampledAt} />
            </div>
          )}
        </Card>
      ) : null}
    </section>
  );
}
