// TasksPage.tsx — scheduled-task management surface (spec: scheduled-tasks-ui).
//
// List + creation form + per-job actions, all fed live by the cron store
// (cron_* events; commands go out over the same WS as chat). The creation
// form's schedule presets (daily / weekly / custom cron) build cron
// expressions client-side; the server re-validates and answers cron_error on
// a bad expression.

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/states-kit";
import { PageShell } from "@/components/ui/page-shell";
import { useEffect, useMemo, useState } from "react";
import { showToast } from "@/components/ui/toast";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useChatStore, useCronStore, type ClientMessage, type CronJob } from "@platform/core";
import { describeJobSchedule, formatInJobTz, weekdayLabel } from "@/lib/cron-text";
import { parseSchedule, zhWeekdayName, type ParsedSchedule } from "@/lib/scheduleParse";
import { classifyJob, type TaskSource } from "@/lib/tasks-classify";
import { useProjectsStore } from "@/hooks/useProjectsStore";
import { useListCache } from "@/hooks/useListCache";
import { IS_DESKTOP } from "@/lib/environment";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ObjectFocusBanner, ObjectFocusInspector, useObjectFocus } from "@/components/ObjectFocus";

export interface TasksPageProps {
  send: (msg: ClientMessage) => void;
}

type Freq = "daily" | "weekly" | "custom" | "interval";
type Mode = "recurring" | "once";
type IntervalUnit = "minute" | "hour" | "day" | "week";

// ISO → the value shape a <input type="datetime-local"> expects (local wall
// clock, no seconds/zone). Used only to prefill the edit form.
function toLocalInput(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Automation templates (add-projects-automation-flow): one-click prefills of
// name + prompt + schedule. Copy is locale content; the schedule values here
// are the product's own defaults.
const TEMPLATES: { key: string; freq: Freq; time?: string; weekdays?: number[]; cron?: string }[] = [
  { key: "briefing", freq: "daily", time: "09:00" },
  { key: "weekly", freq: "weekly", weekdays: [5], time: "17:00" },
  { key: "inspection", freq: "custom", cron: "5 * * * *" },
];

const STATUS_STYLES: Record<string, string> = {
  scheduled: "bg-success/15 text-success",
  running: "bg-primary/15 text-primary",
  paused: "bg-muted text-muted-foreground",
  completed: "bg-muted text-muted-foreground",
  expired: "bg-warning/15 text-warning",
  error: "bg-destructive/15 text-destructive",
  // Execution lifecycle (task-engine): live or needs-attention states win the
  // badge over the schedule status; "done" falls back to the schedule badge.
  queued: "bg-primary/15 text-primary",
  failed: "bg-destructive/15 text-destructive",
  interrupted: "bg-warning/15 text-warning",
};

// Badge precedence: paused is an explicit user action; a live or failed
// execution outranks the schedule status; otherwise the schedule status
// (scheduled/completed/expired) speaks.
function badgeKey(job: CronJob): string {
  if (job.paused) return "paused";
  if (job.state === "queued" || job.state === "running" || job.state === "failed" || job.state === "interrupted") {
    return job.state;
  }
  return job.status;
}

function TaskCard({
  job,
  send,
  onOpenSession,
  onEdit,
  onOpenFleet,
  focused = false,
}: {
  job: CronJob;
  send: TasksPageProps["send"];
  onOpenSession: (id: string) => void;
  onEdit: (job: CronJob) => void;
  onOpenFleet: (fleetId: string) => void;
  focused?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const last = job.history.at(-1);
  const badge = badgeKey(job);
  const rerunnable = job.state === "failed" || job.state === "interrupted";
  // Run history expands per task (add-cron-automation-parity 3.3): pure read of
  // the existing history entries — no new backend enumeration. A load failure
  // is not possible here (the entries ride the job payload), so the expansion
  // never blocks the inline card.
  const [historyOpen, setHistoryOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  return (
    <div
      className={`rounded-md border bg-card p-4 ${focused ? "border-primary ring-2 ring-primary/30" : "border-border"}`}
      data-testid="cron-job"
      data-focused={focused ? "true" : undefined}
      data-job-id={job.id}
      data-job-status={job.status}
      data-job-state={job.state ?? ""}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_STYLES[badge]}`}>
              {t(`tasks.status.${badge}`)}
            </span>
            <span
              className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground"
              data-testid="cron-job-trigger"
            >
              {t(`tasks.trigger.${job.trigger ?? "schedule"}`)}
            </span>
            <span className="text-sm font-medium" data-testid="cron-job-schedule">
              {describeJobSchedule(t, job, locale)}
            </span>
            {(job.sourceTag?.fleetId ?? job.origin?.fleet?.fleetId) ? (
              <Button variant="bare"
                type="button"
                onClick={() => onOpenFleet((job.sourceTag?.fleetId ?? job.origin?.fleet?.fleetId)!)}
                className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground hover:border-primary/40 hover:text-foreground"
                data-testid="cron-job-fleet-link"
              >
                {t("tasks.openFleet")}
              </Button>
            ) : null}
          </div>
          <p
            className="mt-2 text-sm text-foreground"
            data-testid="cron-job-prompt"
            title={job.prompt}
            style={{ display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}
          >
            {job.prompt}
          </p>
          {(job.state === "failed" || job.state === "interrupted") && job.error ? (
            <p className="mt-1 text-xs text-destructive" data-testid="cron-job-error">
              {job.error}
            </p>
          ) : null}
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {job.clusterId ? (
              <span
                data-testid="cron-job-cluster"
                className="inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 font-medium text-primary"
              >
                {t("tasks.fields.cluster", { name: job.clusterName || job.clusterId, count: job.agentCount ?? "?" })}
              </span>
            ) : (job.target?.ref ?? job.preset) ? (
              <span>{t("tasks.fields.agent")}: {job.target?.ref ?? job.preset}</span>
            ) : null}
            {job.clusterId && job.sessionId && (job.targetAgents?.length ?? 0) > 0 && (
              <span className="inline-flex flex-wrap items-center gap-1" data-testid="cron-job-cluster-members">
                {(job.targetAgents ?? []).map((agentId) => (
                  <Button variant="bare"
                    key={agentId}
                    type="button"
                    onClick={() =>
                      onOpenSession(
                        `${job.sessionId}--${agentId.toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 64)}`,
                      )
                    }
                    className="rounded-sm border border-border px-1.5 py-px hover:bg-muted"
                    title={`${job.sessionId}--${agentId}`}
                  >
                    {agentId}
                  </Button>
                ))}
              </span>
            )}
            {job.nextRun ? (
              <span>
                {t("tasks.fields.nextRun")}: {formatInJobTz(job.nextRun, job.tz, locale)}
              </span>
            ) : null}
            <span>
              {t("tasks.fields.lastRun")}:{" "}
              {last
                ? last.success === null
                  ? t("tasks.fields.missedRuns", { count: last.missed ?? 0 })
                  : last.success
                    ? t("tasks.fields.lastOk")
                    : `${t("tasks.fields.lastFailed")}${last.error ? ` — ${last.error}` : ""}`
                : t("tasks.fields.never")}
            </span>
            {job.missed > 0 ? <span>{t("tasks.fields.missedTotal", { count: job.missed })}</span> : null}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          {job.sessionId ? (
            <Button
              size="xs"
              variant="outline"
              className="h-7"
              onClick={() => onOpenSession(job.sessionId!)}
              data-testid="cron-job-open-session"
            >
              {t("tasks.actions.output")}
            </Button>
          ) : null}
          <Button
            size="xs"
            variant="outline"
            className="h-7"
            onClick={() => send({ type: "cron_run", jobId: job.id })}
            data-testid={rerunnable ? "cron-job-rerun" : "cron-job-run"}
          >
            {rerunnable ? t("tasks.actions.rerun") : t("tasks.actions.runNow")}
          </Button>
          <Button
            size="xs"
            variant="outline"
            className="h-7"
            onClick={() => onEdit(job)}
            data-testid="cron-job-edit"
          >
            {t("tasks.actions.edit")}
          </Button>
          <Button
            size="xs"
            variant="outline"
            className="h-7"
            onClick={() =>
              send(job.paused ? { type: "cron_resume", jobId: job.id } : { type: "cron_pause", jobId: job.id })
            }
            data-testid="cron-job-toggle"
          >
            {job.paused ? t("tasks.actions.resume") : t("tasks.actions.pause")}
          </Button>
          <Button
            size="xs"
            variant="outline"
            className="h-7 border-destructive/40 text-destructive hover:bg-destructive/10"
            onClick={() => setDeleteOpen(true)}
            data-testid="cron-job-delete"
          >
            {t("tasks.actions.delete")}
          </Button>
          <ConfirmDialog
            open={deleteOpen}
            onOpenChange={setDeleteOpen}
            title={t("tasks.actions.delete")}
            description={t("tasks.actions.deleteConfirm")}
            confirmLabel={t("tasks.actions.delete")}
            cancelLabel={t("common.cancel")}
            variant="danger"
            onConfirm={() => {
              send({ type: "cron_remove", jobId: job.id });
              showToast({ severity: "success", title: t("tasks.actions.delete") });
            }}
          />
        </div>
      </div>

      {/* Run history (add-cron-automation-parity 3.3): occurrence time, outcome,
          duration and token spend from the existing history entries. The
          most recent run stays inline above; this is the full trail. */}
      {job.history.length > 0 ? (
        <div className="mt-3 border-t border-border pt-2">
          <Button variant="bare"
            type="button"
            onClick={() => setHistoryOpen((v) => !v)}
            className="inline-action text-xs text-muted-foreground hover:text-foreground"
            data-testid="cron-job-history-toggle"
          >
            {historyOpen ? "▾ " : "▸ "}
            {t("tasks.history.title", { count: job.history.length })}
            {job.maxRuns != null ? ` · ${t("tasks.history.progress", { runs: job.runs ?? 0, cap: job.maxRuns })}` : ""}
          </Button>
          {historyOpen ? (
            <ul className="mt-2 space-y-1" data-testid="cron-job-history">
              {[...job.history].reverse().map((h) => {
                const outcome = h.state ?? (h.success === true ? "done" : h.success === false ? "failed" : "missed");
                const tone =
                  outcome === "done"
                    ? "text-success"
                    : outcome === "failed"
                      ? "text-destructive"
                      : "text-warning";
                return (
                  <li
                    key={`${h.time}-${h.duration ?? 0}-${outcome}`}
                    className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground"
                    data-testid="cron-history-row"
                  >
                    <span className={`font-medium ${tone}`}>{t(`tasks.history.state.${outcome}`, { defaultValue: outcome })}</span>
                    <span>{formatInJobTz(h.time, job.tz, locale)}</span>
                    {typeof h.duration === "number" ? <span>{(h.duration / 1000).toFixed(1)}s</span> : null}
                    {h.tokens?.total != null ? <span>{h.tokens.total} tok</span> : null}
                    {h.catchUp ? <span className="rounded-sm bg-warning/15 px-1 text-warning">{t("tasks.history.catchUp")}</span> : null}
                    {h.missed ? <span>{t("tasks.history.missed", { count: h.missed })}</span> : null}
                    {h.error ? <span className="truncate text-destructive">{h.error}</span> : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function TasksPage({ send }: TasksPageProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const navigate = useNavigate();
  const jobs = useCronStore((s) => s.jobs);
  const cronLoaded = useCronStore((s) => s.loaded);
  const taskFocus = useObjectFocus("task");
  const focusedTaskId = taskFocus.id;
  const focusedJob = useMemo(
    () => (focusedTaskId ? jobs.find((j) => j.id === focusedTaskId) ?? null : null),
    [jobs, focusedTaskId],
  );
  const [appliedFocus, setAppliedFocus] = useState<string | null>(null);
  const lastError = useCronStore((s) => s.lastError);
  const clearError = useCronStore((s) => s.clearError);
  const presets = useChatStore((s) => s.presets);
  const currentPreset = useChatStore((s) => s.currentPreset);

  const [formOpen, setFormOpen] = useState(false);
  const [pendingSubmit, setPendingSubmit] = useState(0);
  const lastAdded = useCronStore((s) => s.lastAdded);
  const lastUpdated = useCronStore((s) => s.lastUpdated);
  const [mode, setMode] = useState<Mode>("recurring");
  const [freq, setFreq] = useState<Freq>("daily");
  const [time, setTime] = useState("09:00");
  const [weekdays, setWeekdays] = useState<number[]>([1]);
  const [cronExpr, setCronExpr] = useState("");
  const [when, setWhen] = useState("");
  // add-cron-automation-parity: the interval builder, the relative one-shot,
  // and the finite-run cap. Defaults keep every existing flow byte-identical:
  // interval empty, once-relative off, maxRuns blank.
  const [intervalNumber, setIntervalNumber] = useState("1");
  const [intervalUnit, setIntervalUnit] = useState<IntervalUnit>("hour");
  const [onceRelative, setOnceRelative] = useState(false);
  const [delayMinutes, setDelayMinutes] = useState("30");
  const [maxRuns, setMaxRuns] = useState("");
  const [prompt, setPrompt] = useState("");
  const [name, setName] = useState("");
  const [agent, setAgent] = useState<string>("");
  const [tz, setTz] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [localError, setLocalError] = useState<string | null>(null);
  // Natural-language schedule input (add-projects-automation-flow): debounced
  // client-side parse with a live preview; apply fills the fields, a miss
  // points at the manual controls and changes nothing.
  const [nlText, setNlText] = useState("");
  const [nlParsed, setNlParsed] = useState<ParsedSchedule | null>(null);
  useEffect(() => {
    const id = setTimeout(() => setNlParsed(parseSchedule(nlText, zhWeekdayName)), 300);
    return () => clearTimeout(id);
  }, [nlText]);

  const applyParsed = (parsed: ParsedSchedule) => {
    if (parsed.freq === "daily") {
      setMode("recurring");
      setFreq("daily");
      setTime(parsed.time || "09:00");
    } else if (parsed.freq === "weekly") {
      setMode("recurring");
      setFreq("weekly");
      setTime(parsed.time || "09:00");
      setWeekdays(parsed.weekdays || []);
    } else if (parsed.freq === "weekdays") {
      setMode("recurring");
      setFreq("weekly");
      setTime(parsed.time || "09:00");
      setWeekdays([1, 2, 3, 4, 5]);
    } else {
      setMode("recurring");
      setFreq("custom");
      setCronExpr(parsed.cron);
    }
  };

  const applyTemplate = (tpl: (typeof TEMPLATES)[number]) => {
    setName(t(`tasks.templates.${tpl.key}.name`));
    setPrompt(t(`tasks.templates.${tpl.key}.prompt`));
    setMode("recurring");
    setFreq(tpl.freq);
    if (tpl.time) setTime(tpl.time);
    if (tpl.weekdays) setWeekdays(tpl.weekdays);
    if (tpl.cron) setCronExpr(tpl.cron);
  };

  const usablePresets = useMemo(() => presets.filter((p) => !p.broken), [presets]);
  const effectiveAgent = agent || currentPreset || usablePresets[0]?.id || "";

  // In-place edit (add-cron-automation-parity 3.3 / spec: edit reschedules in
  // place). Reopen the form prefilled from the job; submitting then goes out as
  // cron_update — the job id, its history and paused state survive. A blank
  // editingId means a create.
  const [editingId, setEditingId] = useState<string | null>(null);
  const startEdit = (job: CronJob) => {
    setLocalError(null);
    setEditingId(job.id);
    setFormOpen(true);
    setName(job.sessionTitle ?? "");
    setPrompt(job.prompt);
    setTz(job.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
    setAgent(job.preset ?? "");
    setMaxRuns(job.maxRuns != null ? String(job.maxRuns) : "");
    if (job.interval) {
      setMode("recurring");
      setFreq("interval");
      setIntervalNumber(String(job.interval.number));
      setIntervalUnit(job.interval.unit as IntervalUnit);
    } else if (job.type === "recurring" && job.cron) {
      // A cron form reopens on the custom branch — the exact expression is the
      // one thing the presets cannot reconstruct.
      setMode("recurring");
      setFreq("custom");
      setCronExpr(job.cron);
    } else {
      setMode("once");
      setOnceRelative(false);
      setWhen(job.when ? toLocalInput(job.when) : "");
    }
  };
  const cancelEdit = () => {
    setEditingId(null);
    setFormOpen(false);
  };

  const openSession = (sessionId: string) => {
    send({ type: "switch_session", id: sessionId });
    navigate(`/chat/${sessionId}`);
  };

  // The form closes only on ACCEPTED submissions: a create confirms with
  // cron_added (lastAdded), an edit with cron_updated (lastUpdated). A rejected
  // one (invalid cron) must stay open so its error is visible.
  useEffect(() => {
    if (!pendingSubmit) return;
    const accepted =
      (lastAdded && lastAdded.at >= pendingSubmit) ||
      (lastUpdated && lastUpdated.at >= pendingSubmit);
    if (accepted) {
      setFormOpen(false);
      setPendingSubmit(0);
    }
  }, [lastAdded, lastUpdated, pendingSubmit]);

  const submit = () => {
    setLocalError(null);
    clearError();
    if (!prompt.trim()) {
      setLocalError(t("tasks.form.errors.prompt"));
      return;
    }
    let expr: string | undefined;
    let iso: string | undefined;
    let interval: { number: number; unit: IntervalUnit } | undefined;
    let delay: number | undefined;
    const cap = maxRuns.trim() ? Number.parseInt(maxRuns.trim(), 10) : undefined;
    if (mode === "recurring") {
      if (cap !== undefined && (!Number.isInteger(cap) || cap < 1)) {
        setLocalError(t("tasks.form.errors.maxRuns"));
        return;
      }
      if (freq === "interval") {
        // Interval builder (add-cron-automation-parity): a cron-impossible step
        // like "every 40 days" is expressible only here; the rule is the truth.
        const n = Number.parseInt(intervalNumber, 10);
        if (!Number.isInteger(n) || n < 1 || n > 200) {
          setLocalError(t("tasks.form.errors.intervalNumber"));
          return;
        }
        interval = { number: n, unit: intervalUnit };
      } else {
        const [h, m] = time.split(":");
        if (freq === "daily") expr = `${m || "0"} ${h || "0"} * * *`;
        else if (freq === "weekly") {
          const days = [...weekdays].sort().join(",");
          if (!weekdays.length) {
            setLocalError(t("tasks.form.errors.weekday"));
            return;
          }
          expr = `${m || "0"} ${h || "0"} * * ${days}`;
        } else {
          if (!cronExpr.trim()) {
            setLocalError(t("tasks.form.errors.cron"));
            return;
          }
          expr = cronExpr.trim();
        }
      }
    } else if (onceRelative) {
      // Relative one-shot: submit the DELAY, never a wall time — the server
      // anchors it to its own clock (a past client-computed time would roll a
      // year forward).
      const d = Number.parseInt(delayMinutes, 10);
      if (!Number.isInteger(d) || d < 1) {
        setLocalError(t("tasks.form.errors.delayMinutes"));
        return;
      }
      delay = d;
    } else {
      if (!when) {
        setLocalError(t("tasks.form.errors.when"));
        return;
      }
      iso = new Date(when).toISOString();
    }
    // Editing routes to cron_update (id/history/paused preserved); a create
    // goes out as cron_add with the same schedule fields.
    if (editingId) {
      send({
        type: "cron_update",
        jobId: editingId,
        ...(interval ? { interval } : {}),
        ...(expr ? { cron: expr } : {}),
        ...(iso ? { when: iso } : {}),
        ...(delay !== undefined ? { delayMinutes: delay } : {}),
        ...(cap !== undefined ? { maxRuns: cap } : {}),
        prompt: prompt.trim(),
        tz: tz.trim() || null,
        ...(name.trim() ? { sessionTitle: name.trim() } : {}),
      });
      setPendingSubmit(Date.now());
      setEditingId(null);
      return;
    }
    send({
      type: "cron_add",
      cron: expr,
      when: iso,
      prompt: prompt.trim(),
      preset: effectiveAgent || null,
      tz: tz.trim() || null,
      sessionTitle: name.trim() || null,
      ...(interval ? { interval } : {}),
      ...(delay !== undefined ? { delayMinutes: delay } : {}),
      ...(cap !== undefined ? { maxRuns: cap } : {}),
      ...(projectFilter !== "all" && projectFilter !== "default" ? { projectId: projectFilter } : {}),
    });
    setPendingSubmit(Date.now());
    setPrompt("");
    setName("");
    setMaxRuns("");
  };

  const errorText = localError ?? (lastError?.action === "cron_add" ? lastError.message : null);

  // Project filter (add-web-project-container 3.3) — display-only.
  const projects = useProjectsStore((s) => s.projects);
  useEffect(() => {
    if (!IS_DESKTOP) void useProjectsStore.getState().load();
  }, []);
  const [projectFilter, setProjectFilter] = useState<string>("all");
  // Fleet names for title-prefix classification (the authoritative markers are
  // sourceTag/origin.fleet; a title dot alone is not enough). Cached list read.
  const fleetList = useListCache<{ fleets?: { id: string; name: string }[] }>("fleets", async () => {
    const r = await fetch("/api/fleets");
    if (!r.ok) throw new Error(`list ${r.status}`);
    return r.json();
  });
  const fleetNames = useMemo(
    () => (fleetList.data?.fleets ?? []).map((f) => f.name).filter(Boolean),
    [fleetList.data],
  );
  // Source split + search + pagination (separate-and-search-tasks-by-source).
  // Fleet posts' cadence jobs dominate the list; .length alone mounts 12k DOM
  // nodes at 1189 jobs, so only one page of 50 is rendered at a time.
  const [sourceFilter, setSourceFilter] = useState<TaskSource | "all">("mine");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const PAGE_SIZE = 50;
  const bySource = useMemo(() => {
    const mine: CronJob[] = [];
    const fleet: CronJob[] = [];
    for (const j of jobs) (classifyJob(j, fleetNames) === "fleet" ? fleet : mine).push(j);
    return { mine, fleet, all: jobs };
  }, [jobs, fleetNames]);
  const sourceCounts = { mine: bySource.mine.length, fleet: bySource.fleet.length, all: jobs.length };
  const filteredJobs = useMemo(() => {
    let list = bySource[sourceFilter];
    if (projectFilter !== "all") {
      list = list.filter((j) => (projectFilter === "default" ? !j.projectId : j.projectId === projectFilter));
    }
    const q = search.trim().toLowerCase();
    if (q) {
      list = list.filter((j) =>
        [j.sessionTitle, j.prompt, j.clusterName].some((v) => (v ?? "").toLowerCase().includes(q)),
      );
    }
    return list;
  }, [bySource, sourceFilter, projectFilter, search]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset page on any filter change
  useEffect(() => {
    setPage(0);
  }, [sourceFilter, projectFilter, search]);
  const pageCount = Math.max(1, Math.ceil(filteredJobs.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const pageJobs = filteredJobs.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);
  // ?focus=task:<id> — make the targeted job visible even if a filter/page hid
  // it; missing only once the cron snapshot has actually arrived.
  useEffect(() => {
    if (!focusedTaskId || !focusedJob || appliedFocus === focusedTaskId) return;
    const idx = jobs.findIndex((j) => j.id === focusedTaskId);
    setSourceFilter("all");
    setProjectFilter("all");
    setSearch("");
    setPage(Math.max(0, Math.floor(idx / PAGE_SIZE)));
    setAppliedFocus(focusedTaskId);
  }, [focusedTaskId, focusedJob, appliedFocus, jobs]);
  const taskFocusMissing = Boolean(focusedTaskId) && cronLoaded && !focusedJob;
  const openFleet = (fleetId: string) => navigate(`/fleets/${encodeURIComponent(fleetId)}`);
  // The new-user guide only belongs to an actually-empty "my automations"
  // view; a narrowed search or project filter is "no match", not "no tasks".
  const emptyGuide = (
    <div data-testid="cron-empty">
      <EmptyState
        title={t("tasks.empty")}
        hint={t("tasks.templates.label")}
        action={
          <div className="flex flex-wrap items-center justify-center gap-2">
            {TEMPLATES.map((tpl) => (
              <Button
                key={tpl.key}
                size="xs"
                variant="outline"
                className="rounded-full"
                onClick={() => {
                  applyTemplate(tpl);
                  setFormOpen(true);
                }}
                data-testid={`cron-empty-template-${tpl.key}`}
              >
                {t(`tasks.templates.${tpl.key}.name`)}
              </Button>
            ))}
          </div>
        }
      />
    </div>
  );
  return (
    <PageShell
      data-testid="cron-page"
      title={t("tasks.title")}
      titleTestId="cron-page-title"
      actions={
        <div className="flex items-center gap-2">
              {!IS_DESKTOP ? (
                <Select unstyled
                  value={projectFilter}
                  onChange={(e) => setProjectFilter(e.target.value)}
                  className="inline-flex h-7 items-center rounded-md border border-input bg-background px-2 text-xs"
                  data-testid="cron-project-filter"
                  aria-label={t("tasks.projectFilter")}
                >
                  <option value="all">{t("tasks.projectAll")}</option>
                  <option value="default">{t("sidebar.defaultProject")}</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              ) : null}
              <Button
                onClick={() => {
                  if (formOpen) setEditingId(null);
                  setFormOpen((v) => !v);
                }}
                data-testid="cron-new-toggle"
              >
                {formOpen ? t("tasks.form.close") : t("tasks.form.title")}
              </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <ObjectFocusBanner show={taskFocusMissing} />
        <ObjectFocusInspector kind="task" id={focusedTaskId} skip={taskFocusMissing} />
        {formOpen && (
          <div className="rounded-md border border-border bg-card p-4" data-testid="cron-form">
            {/* Templates: one-click prefills (spec: scheduled-tasks-ui). */}
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">{t("tasks.templates.label")}</span>
              {TEMPLATES.map((tpl) => (
                <Button variant="bare"
                  key={tpl.key}
                  type="button"
                  onClick={() => applyTemplate(tpl)}
                  data-testid={`cron-template-${tpl.key}`}
                  className="inline-flex h-7 items-center rounded-full border border-border px-2.5 text-xs text-muted-foreground hover:border-primary/40 hover:text-foreground"
                >
                  {t(`tasks.templates.${tpl.key}.name`)}
                </Button>
              ))}
            </div>
            {/* Natural-language schedule: parse → preview → apply; a miss
                leaves every field untouched (spec: scheduled-tasks-ui). */}
            <div className="mb-3">
              <Input unstyled
                type="text"
                value={nlText}
                onChange={(e) => setNlText(e.target.value)}
                placeholder={t("tasks.nl.placeholder")}
                aria-label={t("tasks.nl.label")}
                data-testid="cron-nl-input"
                className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm"
              />
              {nlText.trim() && (nlParsed ? (
                <div className="mt-1.5 flex flex-wrap items-center gap-2" data-testid="cron-nl-preview">
                  <span className="text-xs text-muted-foreground">
                    {t("tasks.nl.preview", { summary: nlParsed.summary, cron: nlParsed.cron })}
                  </span>
                  <Button variant="bare"
                    type="button"
                    onClick={() => applyParsed(nlParsed)}
                    data-testid="cron-nl-apply"
                    className="rounded-md border border-primary/40 px-2 py-0.5 text-xs text-primary hover:bg-primary/10"
                  >
                    {t("tasks.nl.apply")}
                  </Button>
                </div>
              ) : (
                <p className="mt-1.5 text-xs text-muted-foreground" data-testid="cron-nl-fallback">
                  {t("tasks.nl.fallback")}
                </p>
              ))}
            </div>
            <div className="flex gap-2">
              {(["recurring", "once"] as Mode[]).map((m) => (
                <Button variant="bare"
                  key={m}
                  className={`inline-flex h-7 items-center rounded-md px-3 text-sm ${mode === m ? "bg-primary/15 text-primary" : "text-muted-foreground hover:bg-muted"}`}
                  onClick={() => setMode(m)}
                  data-testid={`cron-mode-${m}`}
                >
                  {t(`tasks.form.mode.${m === "recurring" ? "recurring" : "once"}`)}
                </Button>
              ))}
            </div>

            {mode === "recurring" ? (
              <div className="mt-3 space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  {(["daily", "weekly", "custom", "interval"] as Freq[]).map((f) => (
                    <Button variant="bare"
                      key={f}
                      className={`inline-flex h-7 items-center rounded-md px-3 text-sm ${freq === f ? "bg-primary/15 text-primary" : "text-muted-foreground hover:bg-muted"}`}
                      onClick={() => setFreq(f)}
                      data-testid={`cron-freq-${f}`}
                    >
                      {t(`tasks.form.freq.${f}`)}
                    </Button>
                  ))}
                </div>
                {freq === "weekly" && (
                  <div className="flex gap-1">
                    {[0, 1, 2, 3, 4, 5, 6].map((d) => (
                      <Button variant="bare"
                        key={d}
                        className={`rounded-md border px-2 py-1 text-xs ${
                          weekdays.includes(d) ? "border-primary bg-primary/10 text-primary" : "border-border text-muted-foreground"
                        }`}
                        onClick={() =>
                          setWeekdays((ws) => (ws.includes(d) ? ws.filter((x) => x !== d) : [...ws, d]))
                        }
                      >
                        {weekdayLabel(d, locale)}
                      </Button>
                    ))}
                  </div>
                )}
                {freq === "interval" ? (
                  <div className="flex flex-wrap items-center gap-2" data-testid="cron-interval-builder">
                    <span className="text-xs text-muted-foreground">{t("tasks.form.every")}</span>
                    <Input unstyled
                      type="number"
                      min={1}
                      max={200}
                      className="w-16 rounded-md border border-border bg-background px-2 py-1.5 text-sm"
                      value={intervalNumber}
                      onChange={(e) => setIntervalNumber(e.target.value)}
                      data-testid="cron-interval-number"
                    />
                    <Select recipe="field.md"
                      value={intervalUnit}
                      onChange={(e) => setIntervalUnit(e.target.value as IntervalUnit)}
                      data-testid="cron-interval-unit"
                    >
                      {(["minute", "hour", "day", "week"] as IntervalUnit[]).map((u) => (
                        <option key={u} value={u}>
                          {t(`tasks.form.unit.${u}`)}
                        </option>
                      ))}
                    </Select>
                  </div>
                ) : freq === "custom" ? (
                  <Input unstyled
                    className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
                    placeholder={t("tasks.form.cronPlaceholder")}
                    value={cronExpr}
                    onChange={(e) => setCronExpr(e.target.value)}
                    data-testid="cron-expr"
                  />
                ) : (
                  <Input unstyled
                    type="time"
                    className="rounded-md border border-border bg-background px-3 py-2 text-sm"
                    value={time}
                    onChange={(e) => setTime(e.target.value)}
                    data-testid="cron-time"
                  />
                )}
                {/* Finite-run cap (add-cron-automation-parity): blank = unbounded. */}
                <div className="flex items-center gap-2">
                  <label htmlFor="cron-max-runs" className="text-xs text-muted-foreground">
                    {t("tasks.form.maxRuns")}
                  </label>
                  <Input unstyled
                    id="cron-max-runs"
                    type="number"
                    min={1}
                    placeholder={t("tasks.form.maxRunsPlaceholder")}
                    className="w-24 rounded-md border border-border bg-background px-2 py-1 text-sm"
                    value={maxRuns}
                    onChange={(e) => setMaxRuns(e.target.value)}
                    data-testid="cron-max-runs"
                  />
                </div>
              </div>
            ) : (
              <div className="mt-3 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  {[
                    { key: false, label: t("tasks.form.onceAbsolute") },
                    { key: true, label: t("tasks.form.onceRelative") },
                  ].map((opt) => (
                    <Button variant="bare"
                      key={String(opt.key)}
                      type="button"
                      className={`rounded-md px-3 py-1 text-sm ${onceRelative === opt.key ? "bg-primary/15 text-primary" : "text-muted-foreground hover:bg-muted"}`}
                      onClick={() => setOnceRelative(opt.key)}
                      data-testid={`cron-once-${opt.key ? "relative" : "absolute"}`}
                    >
                      {opt.label}
                    </Button>
                  ))}
                </div>
                {onceRelative ? (
                  <div className="flex flex-wrap items-center gap-2">
                    {/* Submits the DELAY; the server anchors it. Never a wall time. */}
                    <Input recipe="field.md"
                      type="number"
                      min={1}
                      className="w-24"
                      value={delayMinutes}
                      onChange={(e) => setDelayMinutes(e.target.value)}
                      data-testid="cron-delay-minutes"
                    />
                    <span className="text-xs text-muted-foreground">{t("tasks.form.minutesAfterNow")}</span>
                  </div>
                ) : (
                  <Input unstyled
                    type="datetime-local"
                    className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
                    value={when}
                    onChange={(e) => setWhen(e.target.value)}
                    data-testid="cron-when"
                  />
                )}
              </div>
            )}

            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Input unstyled
                className="rounded-md border border-border bg-background px-3 py-2 text-sm"
                placeholder={t("tasks.form.namePlaceholder")}
                value={name}
                onChange={(e) => setName(e.target.value)}
                data-testid="cron-name"
              />
              <Select unstyled
                className="rounded-md border border-border bg-background px-3 py-2 text-sm"
                value={effectiveAgent}
                onChange={(e) => setAgent(e.target.value)}
                data-testid="cron-agent"
              >
                {usablePresets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </div>
            <Textarea unstyled
              className="mt-3 w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
              rows={3}
              placeholder={t("tasks.form.promptPlaceholder")}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              data-testid="cron-prompt"
            />
            <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
              <label htmlFor="cron-tz">{t("tasks.form.tz")}</label>
              <Input recipe="field.sm"
                id="cron-tz"
                value={tz}
                onChange={(e) => setTz(e.target.value)}
                data-testid="cron-tz"
              />
            </div>

            {errorText && (
              <div className="mt-3 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="cron-form-error">
                {errorText}
              </div>
            )}
            <Button className="mt-3" onClick={submit} data-testid="cron-submit">
              {editingId ? t("tasks.actions.edit") : t("tasks.form.submit")}
            </Button>
            {editingId ? (
              <Button variant="outline" className="mt-3 ml-2" onClick={cancelEdit} data-testid="cron-edit-cancel">
                {t("tasks.form.close")}
              </Button>
            ) : null}
          </div>
        )}

        {/* Source facets + search + count (separate-and-search-tasks-by-source). */}
        <div className="flex flex-wrap items-center gap-2" data-testid="cron-facets">
          <span className="flex overflow-hidden rounded-md border border-border">
            {(["mine", "fleet", "all"] as (TaskSource | "all")[]).map((s) => (
              <Button variant="bare"
                key={s}
                type="button"
                onClick={() => setSourceFilter(s)}
                data-testid={`cron-facet-${s}`}
                className={`inline-flex h-7 items-center px-2.5 text-xs ${
                  sourceFilter === s ? "bg-primary/15 font-medium text-primary" : "text-muted-foreground hover:bg-muted"
                }`}
              >
                {t(`tasks.facet.${s}`)} {sourceCounts[s]}
              </Button>
            ))}
          </span>
          <Input unstyled
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("tasks.searchPlaceholder")}
            aria-label={t("tasks.searchPlaceholder")}
            data-testid="cron-search"
            className="h-7 w-56 rounded-md border border-input bg-background px-2 text-xs"
          />
          <span className="text-xs text-muted-foreground" data-testid="cron-counts">
            {t("tasks.counts", { total: jobs.length, current: filteredJobs.length })}
          </span>
        </div>

        {!formOpen && filteredJobs.length === 0 ? (
          search.trim() || projectFilter !== "all" ? (
            <p className="py-6 text-center text-sm text-muted-foreground" data-testid="cron-no-match">
              {t("tasks.noMatch")}
            </p>
          ) : sourceFilter === "mine" ? (
            emptyGuide
          ) : (
            <p className="py-6 text-center text-sm text-muted-foreground" data-testid="cron-empty-filtered">
              {t(sourceFilter === "fleet" ? "tasks.emptyFleet" : "tasks.emptyAll")}
            </p>
          )
        ) : (
          <>
            {pageJobs.map((job) => (
              <TaskCard
                key={job.id}
                job={job}
                send={send}
                onOpenSession={openSession}
                onEdit={startEdit}
                onOpenFleet={openFleet}
                focused={job.id === focusedTaskId}
              />
            ))}
            {filteredJobs.length > PAGE_SIZE ? (
              <div className="flex items-center justify-center gap-2 pt-2" data-testid="cron-pagination">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={safePage === 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                >
                  {t("tasks.prevPage")}
                </Button>
                <span className="text-xs text-muted-foreground">
                  {t("tasks.pageInfo", { page: safePage + 1, pages: pageCount })}
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={safePage >= pageCount - 1}
                  onClick={() => setPage((p) => p + 1)}
                >
                  {t("tasks.nextPage")}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </PageShell>
  );
}
