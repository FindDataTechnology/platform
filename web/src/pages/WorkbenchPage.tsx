// WorkbenchPage — /workbench, the default landing of the five-zone IA
// (redesign-tide-workbench D2/D4).
//
// Four fixed blocks, each assembled from EXISTING read-only surfaces:
//   ① 等我处理   inbox waiting bucket (top 5, with the server-offered actions)
//   ② 正在进行   per-source activity: flows / teams / inbox inflight / cron
//   ③ 卡住异常   failed inbox lanes / machines offline / flows blocked / cron failed
//   ④ 我的工作空间 projects (+overview) / machines / recent outputs / recent chats
//
// Honesty rules: sources never sum into one total, every source reports its
// own loading / error / "not loaded" state (no fake 0), pack-gated surfaces
// are not queried, and data is re-read on a 60s TTL with an explicit as-of
// stamp. All links are built through the shared object address authority.

import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Activity, ArrowUpRight, FolderKanban, Inbox as InboxIcon, RefreshCw, TriangleAlert } from "lucide-react";
import { PageShell } from "@ds/blocks/page-shell";
import { EmptyState, ErrorState, SkeletonList } from "@ds/blocks/states-kit";
import { Button } from "@ds/atoms/button";
import {
  classifyInboxFailure,
  fetchInbox,
  INBOX_LANES,
  inboxActionBody,
  runAction,
  useChatStore,
  useCronStore,
  type InboxAction,
  type InboxItem,
  type InboxPayload,
} from "@platform/core";
import { useProjectsStore, type ProjectRow } from "@/hooks/useProjectsStore";
import { useResourcesStore } from "@/hooks/useResourcesStore";
import { objectUrl } from "@/lib/object-links";
import {
  activeFleets,
  asOfLabel,
  failedInboxLanes,
  idleSource,
  inflightCount,
  projectOverviewCounts,
  recentResources,
  recentSessions,
  summarizeCron,
  summarizeFlows,
  summarizeMachines,
  topWaiting,
  waitingCount,
  type FleetLike,
  type MachineLike,
  type ProjectOverviewLike,
  type SourceState,
} from "@/lib/workbench";
import type { FlowCard } from "@/lib/types";

interface FlowsPayload {
  cards?: FlowCard[];
}
interface FleetsPayload {
  fleets?: FleetLike[];
}
interface MachinesPayload {
  machines?: MachineLike[];
}

async function readJson<T>(url: string): Promise<T> {
  const r = await fetch(url, { credentials: "same-origin" });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return (await r.json()) as T;
}

function statusFrom<T>(data: T, isEmpty: (d: T) => boolean, asOf: number): SourceState<T> {
  return { status: isEmpty(data) ? "empty" : "ready", data, error: null, asOf };
}

export function WorkbenchPage() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const [refreshTick, setRefreshTick] = useState(0);
  const [inbox, setInbox] = useState<SourceState<InboxPayload>>(idleSource);
  const [flows, setFlows] = useState<SourceState<FlowsPayload>>(idleSource);
  const [fleets, setFleets] = useState<SourceState<FleetsPayload>>(idleSource);
  const [machines, setMachines] = useState<SourceState<MachinesPayload>>(idleSource);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // ── Independent read surfaces (each keeps its own status + asOf) ──────────
  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshTick is the explicit manual-refresh trigger.
  useEffect(() => {
    let alive = true;
    const load = async () => {
      const tasks: Promise<void>[] = [];

      const inboxTask = (async () => {
        setInbox((s) => ({ ...s, status: s.data ? s.status : "loading" }));
        try {
          const payload = await fetchInbox({ lanes: INBOX_LANES });
          if (!alive) return;
          setInbox({
            status: waitingCount(payload) + inflightCount(payload) > 0 ? "ready" : "empty",
            data: payload,
            error: null,
            asOf: typeof payload.sampledAt === "number" ? payload.sampledAt : Date.now(),
          });
        } catch (err) {
          if (!alive) return;
          setInbox((s) => ({ ...s, status: "error", error: (err as Error).message || String(err), asOf: s.asOf ?? Date.now() }));
        }
      })();
      tasks.push(inboxTask);

      const flowsTask = (async () => {
        try {
          const data = await readJson<FlowsPayload>("/api/flows/board");
          if (!alive) return;
          setFlows(statusFrom(data, (d) => !(d.cards?.length), Date.now()));
        } catch (err) {
          if (!alive) return;
          setFlows((s) => ({ ...s, status: "error", error: (err as Error).message || String(err), asOf: s.asOf ?? Date.now() }));
        }
      })();
      tasks.push(flowsTask);

      const fleetsTask = (async () => {
        try {
          const data = await readJson<FleetsPayload>("/api/fleets");
          if (!alive) return;
          setFleets(statusFrom(data, (d) => !(d.fleets?.length), Date.now()));
        } catch (err) {
          if (!alive) return;
          setFleets((s) => ({ ...s, status: "error", error: (err as Error).message || String(err), asOf: s.asOf ?? Date.now() }));
        }
      })();
      tasks.push(fleetsTask);

      const machinesTask = (async () => {
        try {
          const data = await readJson<MachinesPayload>("/api/machines");
          if (!alive) return;
          setMachines(statusFrom(data, (d) => !(d.machines?.length), Date.now()));
        } catch (err) {
          if (!alive) return;
          setMachines((s) => ({ ...s, status: "error", error: (err as Error).message || String(err), asOf: s.asOf ?? Date.now() }));
        }
      })();
      tasks.push(machinesTask);

      await Promise.all(tasks);
    };
    void load();
    const timer = setInterval(() => void load(), 60_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [refreshTick]);

  // ── Shared stores (projects / outputs / chats / automations) ──────────────
  const projects = useProjectsStore((s) => s.projects);
  const projectsLoaded = useProjectsStore((s) => s.loaded);
  const projectsLoading = useProjectsStore((s) => s.loading);
  const projectsError = useProjectsStore((s) => s.error);
  const loadProjects = useProjectsStore((s) => s.load);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshTick is the explicit manual-refresh trigger.
  useEffect(() => {
    void loadProjects();
  }, [loadProjects, refreshTick]);

  const resourceItems = useResourcesStore((s) => s.items);
  const resourceTotal = useResourcesStore((s) => s.total);
  const resourcesLoading = useResourcesStore((s) => s.loading);
  const resourcesError = useResourcesStore((s) => s.error);
  const loadResources = useResourcesStore((s) => s.load);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshTick is the explicit manual-refresh trigger.
  useEffect(() => {
    void loadResources();
  }, [loadResources, refreshTick]);

  const sessions = useChatStore((s) => s.sessions);
  const cronJobs = useCronStore((s) => s.jobs);
  const cronLoaded = useCronStore((s) => s.loaded);

  // Per-project overviews for the first few projects (independent degrade).
  const topProjects = useMemo(() => projects.slice(0, 5), [projects]);
  const [overviews, setOverviews] = useState<Record<string, ProjectOverviewLike | null>>({});
  const topProjectIds = useMemo(() => topProjects.slice(0, 3).map((p) => p.id).join("|"), [topProjects]);
  useEffect(() => {
    if (!topProjectIds) return;
    let alive = true;
    const ids = topProjectIds.split("|");
    void Promise.all(
      ids.map(async (id) => {
        try {
          const data = await readJson<ProjectOverviewLike>(`/api/projects/${encodeURIComponent(id)}/overview`);
          if (alive) setOverviews((prev) => ({ ...prev, [id]: data }));
        } catch {
          if (alive) setOverviews((prev) => ({ ...prev, [id]: null }));
        }
      }),
    );
    return () => {
      alive = false;
    };
  }, [topProjectIds]);

  const retryAll = useCallback(() => setRefreshTick((n) => n + 1), []);

  const handleInboxAction = useCallback(
    async (item: InboxItem, action: InboxAction) => {
      setActionError(null);
      setBusyAction(`${item.itemRef}:${action.op}`);
      try {
        const res = await runAction(action, inboxActionBody(item, action), item.actions);
        if (!res.ok) {
          const fail = classifyInboxFailure(res.status, res.data);
          setActionError(fail.detail || t("workbench.waiting.actionFailed"));
        } else {
          setRefreshTick((n) => n + 1);
        }
      } catch (err) {
        setActionError((err as Error).message || t("workbench.waiting.actionFailed"));
      } finally {
        setBusyAction(null);
      }
    },
    [t],
  );

  const waiting = useMemo(() => topWaiting(inbox.data, 5), [inbox.data]);
  const waitingTotal = waitingCount(inbox.data);
  const inboxFailed = failedInboxLanes(inbox.data);
  const flowsSummary = summarizeFlows(flows.data?.cards);
  const machineSummary = summarizeMachines(machines.data?.machines);
  const cronSummary = summarizeCron(cronJobs, cronLoaded);
  const fleetActive = activeFleets(fleets.data?.fleets);
  const mySessions = useMemo(() => recentSessions(sessions, 5), [sessions]);
  const myResources = useMemo(() => recentResources(resourceItems, 5), [resourceItems]);

  const latestAsOf = useMemo(() => {
    const values = [inbox.asOf, flows.asOf, fleets.asOf, machines.asOf].filter(
      (x): x is number => typeof x === "number" && x > 0,
    );
    return values.length ? Math.max(...values) : null;
  }, [inbox.asOf, flows.asOf, fleets.asOf, machines.asOf]);
  const asOfText = asOfLabel(latestAsOf, locale);

  const sourceError = (state: SourceState<unknown>) =>
    state.status === "error" ? t("workbench.blocked.sourceError") : null;

  const loadingText = t("workbench.loading");
  const notLoadedText = t("workbench.notLoaded");

  return (
    <PageShell
      data-testid="workbench-page"
      title={t("workbench.title")}
      titleTestId="workbench-title"
      subtitle={asOfText ? t("workbench.asOf", { time: asOfText }) : t("workbench.subtitle")}
      actions={
        <Button variant="outline" size="sm" onClick={retryAll} data-testid="workbench-refresh">
          <RefreshCw className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
          {t("workbench.refresh")}
        </Button>
      }
    >
      <div className="grid gap-4 lg:grid-cols-2" data-testid="workbench-grid">
        {/* ① 等我处理 */}
        <section
          className="flex min-w-0 flex-col rounded-lg border border-border bg-card p-4"
          data-testid="workbench-block-waiting"
        >
          <header className="mb-3 flex items-center gap-2">
            <InboxIcon className="h-4 w-4 text-primary" aria-hidden="true" />
            <h2 className="text-sm font-semibold">{t("workbench.waiting.title")}</h2>
            {inbox.status !== "loading" && inbox.status !== "error" ? (
              <span className="rounded-full bg-primary/15 px-2 py-1 text-xs font-medium text-primary" data-testid="workbench-waiting-count">
                {waitingTotal}
              </span>
            ) : null}
            <Link to="/inbox" className="ml-auto inline-flex items-center gap-0.5 text-xs text-muted-foreground hover:text-foreground max-md:min-h-11 max-md:px-2" data-testid="workbench-waiting-link">
              {t("workbench.viewAll")} <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
            </Link>
          </header>
          {inbox.status === "loading" ? (
            <SkeletonList rows={3} />
          ) : inbox.status === "error" ? (
            <ErrorState message={inbox.error || t("workbench.blocked.sourceError")} onRetry={retryAll} retryLabel={t("workbench.retry")} data-testid="workbench-waiting-error" />
          ) : waiting.length === 0 ? (
            <div data-testid="workbench-waiting-empty">
              <EmptyState title={t("workbench.waiting.empty")} hint={t("workbench.waiting.emptyHint")} />
            </div>
          ) : (
            <ul className="flex flex-col gap-2" data-testid="workbench-waiting-list">
              {waiting.map((item) => (
                <li key={item.itemRef} className="rounded-md border border-border bg-background p-3" data-testid="workbench-waiting-item">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium">{item.title}</span>
                    {item.severity === "high" ? (
                      <span className="rounded bg-destructive/15 px-1.5 py-1 text-[11px] text-destructive">{t("workbench.waiting.high")}</span>
                    ) : null}
                    <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">{item.originLabel}</span>
                  </div>
                  {item.consequence ? (
                    <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{item.consequence}</p>
                  ) : null}
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {item.actions.slice(0, 2).map((action) => (
                      <Button
                        key={`${item.itemRef}:${action.op}`}
                        size="xs"
                        variant="outline"
                        disabled={busyAction === `${item.itemRef}:${action.op}`}
                        onClick={() => void handleInboxAction(item, action)}
                        data-testid={`workbench-action-${action.op}`}
                      >
                        {action.label}
                      </Button>
                    ))}
                    <Link to="/inbox" className="ml-auto text-xs text-primary hover:underline max-md:inline-flex max-md:min-h-11 max-md:items-center max-md:px-2">
                      {t("workbench.waiting.open")}
                    </Link>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {inboxFailed.length > 0 ? (
            <p className="mt-2 text-xs text-warning" data-testid="workbench-waiting-lane-errors">
              {t("workbench.waiting.laneErrors", { n: inboxFailed.length })}
            </p>
          ) : null}
          {actionError ? (
            <p className="mt-2 text-xs text-destructive" data-testid="workbench-action-error">{actionError}</p>
          ) : null}
        </section>

        {/* ② 正在进行 */}
        <section
          className="flex min-w-0 flex-col rounded-lg border border-border bg-card p-4"
          data-testid="workbench-block-active"
        >
          <header className="mb-3 flex items-center gap-2">
            <Activity className="h-4 w-4 text-primary" aria-hidden="true" />
            <h2 className="text-sm font-semibold">{t("workbench.active.title")}</h2>
          </header>
          <ul className="flex flex-col divide-y divide-border text-sm" data-testid="workbench-active-list">
            <li className="flex items-center justify-between gap-2 py-2">
              <Link to="/flows" className="text-muted-foreground hover:text-foreground max-md:inline-flex max-md:min-h-11 max-md:items-center max-md:px-2">{t("workbench.active.flows")}</Link>
              <span className="text-right">
                {flows.status === "loading"
                  ? loadingText
                  : flows.status === "error"
                    ? sourceError(flows)
                    : t("workbench.active.count", { n: flowsSummary.active })}
              </span>
            </li>
            <li className="flex items-center justify-between gap-2 py-2">
              <Link to="/fleets" className="text-muted-foreground hover:text-foreground max-md:inline-flex max-md:min-h-11 max-md:items-center max-md:px-2">{t("workbench.active.fleets")}</Link>
              <span>
                {fleets.status === "loading"
                  ? loadingText
                  : fleets.status === "error"
                    ? sourceError(fleets)
                    : t("workbench.active.count", { n: fleetActive })}
              </span>
            </li>
            <li className="flex items-center justify-between gap-2 py-2">
              <Link to="/inbox" className="text-muted-foreground hover:text-foreground max-md:inline-flex max-md:min-h-11 max-md:items-center max-md:px-2">{t("workbench.active.inbox")}</Link>
              <span>
                {inbox.status === "loading"
                  ? loadingText
                  : inbox.status === "error"
                    ? sourceError(inbox)
                    : t("workbench.active.count", { n: inflightCount(inbox.data) })}
              </span>
            </li>
            <li className="flex items-center justify-between gap-2 py-2">
              <Link to="/tasks" className="text-muted-foreground hover:text-foreground max-md:inline-flex max-md:min-h-11 max-md:items-center max-md:px-2">{t("workbench.active.cron")}</Link>
              <span>
                {!cronSummary.loaded
                  ? notLoadedText
                  : t("workbench.active.count", { n: cronSummary.running })}
              </span>
            </li>
          </ul>
        </section>

        {/* ③ 卡住异常 */}
        <section
          className="flex min-w-0 flex-col rounded-lg border border-border bg-card p-4"
          data-testid="workbench-block-blocked"
        >
          <header className="mb-3 flex items-center gap-2">
            <TriangleAlert className="h-4 w-4 text-warning" aria-hidden="true" />
            <h2 className="text-sm font-semibold">{t("workbench.blocked.title")}</h2>
          </header>
          <ul className="flex flex-col divide-y divide-border text-sm" data-testid="workbench-blocked-list">
            <li className="flex items-center justify-between gap-2 py-2">
              <Link to="/inbox" className="text-muted-foreground hover:text-foreground max-md:inline-flex max-md:min-h-11 max-md:items-center max-md:px-2">{t("workbench.blocked.inboxLanes")}</Link>
              <span>
                {inbox.status === "loading"
                  ? loadingText
                  : inbox.status === "error"
                    ? sourceError(inbox)
                    : inboxFailed.length > 0
                      ? t("workbench.active.count", { n: inboxFailed.length })
                      : t("workbench.blocked.none")}
              </span>
            </li>
            <li className="flex items-center justify-between gap-2 py-2">
              <Link to="/machines" className="text-muted-foreground hover:text-foreground max-md:inline-flex max-md:min-h-11 max-md:items-center max-md:px-2">{t("workbench.blocked.machines")}</Link>
              <span>
                {machines.status === "loading"
                  ? loadingText
                  : machines.status === "error"
                    ? sourceError(machines)
                    : machineSummary.offline.length > 0
                      ? t("workbench.active.count", { n: machineSummary.offline.length })
                      : t("workbench.blocked.none")}
              </span>
            </li>
            <li className="flex items-center justify-between gap-2 py-2">
              <Link to="/flows" className="text-muted-foreground hover:text-foreground max-md:inline-flex max-md:min-h-11 max-md:items-center max-md:px-2">{t("workbench.blocked.flows")}</Link>
              <span>
                {flows.status === "loading"
                  ? loadingText
                  : flows.status === "error"
                    ? sourceError(flows)
                    : flowsSummary.blocked > 0
                      ? t("workbench.active.count", { n: flowsSummary.blocked })
                      : t("workbench.blocked.none")}
              </span>
            </li>
            <li className="flex items-center justify-between gap-2 py-2">
              <Link to="/tasks" className="text-muted-foreground hover:text-foreground max-md:inline-flex max-md:min-h-11 max-md:items-center max-md:px-2">{t("workbench.blocked.cron")}</Link>
              <span>
                {!cronSummary.loaded
                  ? notLoadedText
                  : cronSummary.failed.length > 0
                    ? t("workbench.active.count", { n: cronSummary.failed.length })
                    : t("workbench.blocked.none")}
              </span>
            </li>
          </ul>
          {machineSummary.offline.length > 0 && machines.status !== "loading" && machines.status !== "error" ? (
            <div className="mt-2 flex flex-wrap gap-1.5" data-testid="workbench-offline-machines">
              {machineSummary.offline.slice(0, 3).map((m) => {
                const href = objectUrl("machine", m.deviceId);
                return href ? (
                  <Link key={m.deviceId} to={href} className="rounded-full border border-border px-2 py-1 text-xs text-muted-foreground hover:text-foreground max-md:inline-flex max-md:min-h-11 max-md:items-center max-md:px-3">
                    {m.label || m.deviceId}
                  </Link>
                ) : null;
              })}
            </div>
          ) : null}
          {cronSummary.failed.length > 0 && cronSummary.loaded ? (
            <div className="mt-2 flex flex-wrap gap-1.5" data-testid="workbench-failed-cron">
              {cronSummary.failed.slice(0, 3).map((job) => {
                const href = objectUrl("task", job.id);
                return href ? (
                  <Link key={job.id} to={href} className="max-w-full truncate rounded-full border border-border px-2 py-1 text-xs text-destructive hover:bg-muted max-md:inline-flex max-md:min-h-11 max-md:items-center max-md:px-3">
                    {job.sessionTitle || job.prompt}
                  </Link>
                ) : null;
              })}
            </div>
          ) : null}
        </section>

        {/* ④ 我的工作空间 */}
        <section
          className="flex min-w-0 flex-col rounded-lg border border-border bg-card p-4"
          data-testid="workbench-block-workspace"
        >
          <header className="mb-3 flex items-center gap-2">
            <FolderKanban className="h-4 w-4 text-primary" aria-hidden="true" />
            <h2 className="text-sm font-semibold">{t("workbench.workspace.title")}</h2>
          </header>

          <div className="flex flex-col gap-4" data-testid="workbench-workspace-body">
            <div data-testid="workbench-workspace-projects">
              <div className="mb-1 flex items-center justify-between text-xs text-muted-foreground">
                <span>{t("workbench.workspace.projects")}</span>
                <Link to="/projects" className="hover:text-foreground max-md:inline-flex max-md:min-h-11 max-md:items-center max-md:px-2">{t("workbench.viewAll")}</Link>
              </div>
              {projectsLoading && !projectsLoaded ? (
                <p className="text-xs text-muted-foreground">{loadingText}</p>
              ) : projectsError && projects.length === 0 ? (
                <p className="text-xs text-destructive">{t("workbench.blocked.sourceError")}</p>
              ) : topProjects.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("workbench.workspace.noProjects")}</p>
              ) : (
                <ul className="flex flex-col gap-1">
                  {topProjects.map((p: ProjectRow) => {
                    const href = objectUrl("project", p.id) || "/projects";
                    const counts = projectOverviewCounts(overviews[p.id]);
                    return (
                      <li key={p.id} className="flex items-center justify-between gap-2 text-sm">
                        <Link to={href} className="min-w-0 truncate hover:text-primary max-md:block max-md:min-h-11 max-md:py-3">{p.name}</Link>
                        <span className="shrink-0 text-[11px] text-muted-foreground">
                          {counts.sessions !== null ? t("workbench.workspace.projectSessions", { n: counts.sessions }) : null}
                          {counts.sessions !== null && counts.pending !== null ? " · " : null}
                          {counts.pending !== null ? t("workbench.workspace.projectPending", { n: counts.pending }) : null}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div data-testid="workbench-workspace-machines">
              <div className="mb-1 flex items-center justify-between text-xs text-muted-foreground">
                <span>{t("workbench.workspace.machines")}</span>
                <Link to="/machines" className="hover:text-foreground max-md:inline-flex max-md:min-h-11 max-md:items-center max-md:px-2">{t("workbench.viewAll")}</Link>
              </div>
              <p className="text-sm">
                {machines.status === "loading"
                  ? loadingText
                  : machines.status === "error"
                    ? sourceError(machines)
                    : t("workbench.workspace.machinesSummary", { online: machineSummary.online, total: machineSummary.total })}
              </p>
            </div>

            <div data-testid="workbench-workspace-resources">
              <div className="mb-1 flex items-center justify-between text-xs text-muted-foreground">
                <span>{t("workbench.workspace.resources")}</span>
                <Link to="/resources" className="hover:text-foreground max-md:inline-flex max-md:min-h-11 max-md:items-center max-md:px-2">{t("workbench.viewAll")}</Link>
              </div>
              {resourcesLoading && resourceItems.length === 0 ? (
                <p className="text-xs text-muted-foreground">{loadingText}</p>
              ) : resourcesError && resourceItems.length === 0 ? (
                <p className="text-xs text-destructive">{t("workbench.blocked.sourceError")}</p>
              ) : myResources.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("workbench.workspace.noResources")}</p>
              ) : (
                <ul className="flex flex-col gap-1">
                  {myResources.map((r) => {
                    const href = objectUrl("resource", r.id) || "/resources";
                    return (
                      <li key={r.id} className="flex items-center justify-between gap-2 text-sm">
                        <Link to={href} className="min-w-0 truncate hover:text-primary max-md:block max-md:min-h-11 max-md:py-3">{r.title}</Link>
                        <span className="shrink-0 text-[11px] text-muted-foreground">{r.type}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
              {resourceTotal > myResources.length ? (
                <p className="mt-1 text-[11px] text-muted-foreground">{t("workbench.workspace.moreResources", { n: resourceTotal })}</p>
              ) : null}
            </div>

            <div data-testid="workbench-workspace-sessions">
              <div className="mb-1 flex items-center justify-between text-xs text-muted-foreground">
                <span>{t("workbench.workspace.sessions")}</span>
                <Link to="/chat" className="hover:text-foreground max-md:inline-flex max-md:min-h-11 max-md:items-center max-md:px-2">{t("workbench.viewAll")}</Link>
              </div>
              {mySessions.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("workbench.workspace.noSessions")}</p>
              ) : (
                <ul className="flex flex-col gap-1">
                  {mySessions.map((s) => {
                    const href = objectUrl("session", s.id) || `/chat/${encodeURIComponent(s.id)}`;
                    return (
                      <li key={s.id} className="flex items-center justify-between gap-2 text-sm">
                        <Link to={href} className="min-w-0 truncate hover:text-primary max-md:block max-md:min-h-11 max-md:py-3">{s.title || t("workbench.workspace.untitledSession")}</Link>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </section>
      </div>
    </PageShell>
  );
}
