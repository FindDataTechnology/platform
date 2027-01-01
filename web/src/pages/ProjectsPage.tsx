// 项目 (projects) — the first-class container ABOVE a workspace path.
//
// A project is a named working directory that chats, documents, tasks and flow
// cards belong to. This page is the human front door for that concept: the
// sidebar lists projects for quick switching, and /projects gives the roster,
// per-project counts (from GET /api/projects/:id/overview) and the "open in
// chat" action that switches the runtime workspace through the existing
// set_workspace contract. It also surfaces the paired-machine roster summary
// so multi-machine support is visible next to the work object it serves.
//
// Every overview dimension is `{ok, value}`; a failed dimension renders "—"
// and never a fake 0 (the server's honest-degradation contract).
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";
import { ArrowRight, Folder, FolderOpen, FolderPlus, Loader2, MonitorCog, Pencil, Plus, Server, X } from "lucide-react";
import { useChatStore, type ClientMessage } from "@platform/core";
import { PageShell } from "@ds/blocks/page-shell";
import { ErrorState } from "@ds/blocks/states-kit";
import { useProjectsStore, type ProjectRow } from "@/hooks/useProjectsStore";
import { ObjectFocusBanner, ObjectFocusInspector, useObjectFocus } from "@/components/ObjectFocus";

interface OverviewDimension {
  ok: boolean;
  value?: number;
  reason?: string;
}

interface ProjectOverview {
  sessions: OverviewDimension;
  collections: OverviewDimension;
  tasks: OverviewDimension;
  cards: OverviewDimension;
  pendingSignOff: OverviewDimension;
}

interface MachineRow {
  deviceId: string;
  label?: string;
  health?: { silence?: "online" | "silent" | "never_reported" | string };
}

const METRIC_DIMS = [
  ["sessions", "sessionCount"],
  ["collections", "collectionCount"],
  ["tasks", "taskCount"],
  ["cards", "cardCount"],
] as const;

function dimValue(overview: ProjectOverview | null | undefined, key: keyof ProjectOverview): number | null {
  const dim = overview?.[key];
  return dim?.ok && typeof dim.value === "number" ? dim.value : null;
}

export function ProjectsPage({ send }: { send: (m: ClientMessage) => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const projects = useProjectsStore((s) => s.projects);
  const loading = useProjectsStore((s) => s.loading);
  const loadError = useProjectsStore((s) => s.error);
  const load = useProjectsStore((s) => s.load);
  const refresh = useProjectsStore((s) => s.refresh);
  const projectsLoaded = useProjectsStore((s) => s.loaded);
  const projectFocus = useObjectFocus("project");
  const focusedProjectId = projectFocus.id;
  const focusMissing = Boolean(focusedProjectId) && projectsLoaded && !projects.some((p) => p.id === focusedProjectId);
  const currentWorkspace = useChatStore((s) => s.currentWorkspace);
  const setPendingConfig = useChatStore((s) => s.setPendingConfig);

  const [overviews, setOverviews] = useState<Record<string, ProjectOverview | null>>({});
  const [overviewsLoading, setOverviewsLoading] = useState(false);
  const [machines, setMachines] = useState<MachineRow[] | null>(null);
  const [machinesError, setMachinesError] = useState(false);

  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  // Inline rename: identity + backing path never move, only the display name
  // (PATCH /api/projects/:id). One card edits at a time; refresh() updates the
  // shared zustand roster so the sidebar and composer chip follow immediately.
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);

  // Always read a fresh roster on entry: another tab / the sidebar may have
  // just created a project.
  useEffect(() => {
    void load({ force: true });
  }, [load]);

  // Fetch each project's composite overview once per roster revision. Failures
  // degrade per-project to null and render "—" (never a synthetic 0).
  const rosterKey = useMemo(() => projects.map((p) => p.id).join("|"), [projects]);
  // `rosterKey` is the stable identity of the roster; `projects` itself is a
  // new array reference on every store update.
  // biome-ignore lint/correctness/useExhaustiveDependencies: rosterKey tracks the ids the fetch is keyed by
  useEffect(() => {
    let cancelled = false;
    if (projects.length === 0) {
      setOverviews({});
      setOverviewsLoading(false);
      return;
    }
    setOverviewsLoading(true);
    Promise.all(
      projects.map(async (p): Promise<readonly [string, ProjectOverview | null]> => {
        try {
          const r = await fetch(`/api/projects/${encodeURIComponent(p.id)}/overview`);
          if (!r.ok) return [p.id, null] as const;
          return [p.id, (await r.json()) as ProjectOverview] as const;
        } catch {
          return [p.id, null] as const;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      setOverviews(Object.fromEntries(entries));
      setOverviewsLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [rosterKey]);

  // Paired machines summary: the same /api/machines roster the /machines
  // console reads. It is a summary beside the project list, never a fake
  // "chat runs here" selector — chats stay cloud-side.
  useEffect(() => {
    let cancelled = false;
    fetch("/api/machines")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((body) => {
        if (cancelled) return;
        setMachines(Array.isArray(body?.machines) ? (body.machines as MachineRow[]) : []);
        setMachinesError(false);
      })
      .catch(() => {
        if (cancelled) return;
        setMachines([]);
        setMachinesError(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const onlineMachines = useMemo(
    () => (machines ?? []).filter((m) => m.health?.silence === "online").length,
    [machines],
  );

  // "Opening" a project switches the runtime workspace through the same
  // set_workspace message the sidebar/composer use (restart-carrying; the
  // composer blocks on pendingConfig until the confirming broadcast lands).
  const openProject = useCallback(
    (p: ProjectRow) => {
      setOpenError(null);
      try {
        if (p.backingPath && p.backingPath !== currentWorkspace) {
          setPendingConfig("workspace");
          send({ type: "set_workspace", path: p.backingPath });
        } else if (p.backingPath === currentWorkspace) {
          send({ type: "new_session" });
        }
        navigate("/chat");
      } catch {
        setOpenError(t("projectsPage.openFailed"));
      }
    },
    [currentWorkspace, navigate, send, setPendingConfig, t],
  );

  const createProject = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setFormError(t("projectsPage.nameRequired"));
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      const r = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
      await refresh();
      setName("");
      setFormOpen(false);
    } catch (e) {
      setFormError(t("projectsPage.createFailed", { message: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };

  const beginRename = (p: ProjectRow) => {
    setRenamingId(p.id);
    setRenameDraft(p.name);
    setRenameError(null);
    setOpenError(null);
  };

  const cancelRename = () => {
    setRenamingId(null);
    setRenameDraft("");
    setRenameError(null);
    setRenameBusy(false);
  };

  const saveRename = async () => {
    if (!renamingId || renameBusy) return;
    const trimmed = renameDraft.trim();
    // Mirror the server sanitizer locally so an invalid name gets a localized
    // message instead of the backend's Chinese 400 string on non-zh locales.
    const sanitized = trimmed
      .replace(/\s+/g, "-")
      .replace(/[^\p{Script=Han}\p{L}\p{N}_-]/gu, "")
      .replace(/^[.\-]+/, "")
      .slice(0, 64);
    if (!sanitized) {
      setRenameError(t("projectsPage.nameInvalid"));
      return;
    }
    setRenameBusy(true);
    setRenameError(null);
    try {
      const r = await fetch(`/api/projects/${encodeURIComponent(renamingId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
      await refresh();
      setRenamingId(null);
      setRenameDraft("");
    } catch (e) {
      setRenameError(t("projectsPage.renameFailed", { message: (e as Error).message }));
    } finally {
      setRenameBusy(false);
    }
  };

  const totalSessions = useMemo(() => {
    if (projects.length === 0) return 0;
    const values = projects.map((p) => dimValue(overviews[p.id], "sessions"));
    return values.every((v): v is number => v !== null) ? values.reduce((a, b) => a + b, 0) : null;
  }, [overviews, projects]);

  const totalPending = useMemo(() => {
    if (projects.length === 0) return 0;
    const values = projects.map((p) => dimValue(overviews[p.id], "pendingSignOff"));
    return values.every((v): v is number => v !== null) ? values.reduce((a, b) => a + b, 0) : null;
  }, [overviews, projects]);

  const summary = [
    { key: "projects", label: t("projectsPage.summaryProjects"), value: String(projects.length) },
    { key: "chats", label: t("projectsPage.summarySessions"), value: totalSessions === null ? "—" : String(totalSessions) },
    { key: "pending", label: t("projectsPage.summaryPending"), value: totalPending === null ? "—" : String(totalPending) },
    {
      key: "machines",
      label: t("projectsPage.summaryOnline"),
      value: machines === null ? "—" : `${onlineMachines}/${machines.length}`,
    },
  ];

  return (
    <PageShell
      data-testid="projects-page"
      data-page-state={loadError && projects.length === 0 ? "error" : loading && projects.length === 0 ? "loading" : "ready"}
      title={t("projectsPage.title")}
      subtitle={t("projectsPage.subtitle")}
      actions={
        <button
          type="button"
          data-testid="projects-new-toggle"
          onClick={() => {
            setFormOpen((v) => !v);
            setFormError(null);
          }}
          className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90 max-md:min-h-11"
        >
          {formOpen ? <X className="h-3.5 w-3.5" aria-hidden="true" /> : <Plus className="h-3.5 w-3.5" aria-hidden="true" />}
          {t("projectsPage.newProject")}
        </button>
      }
    >
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-5">
        {/* Summary strip: real totals, "—" whenever a dimension could not be
            read. The machine cell links to the machines console so the two
            primary concepts sit side by side. */}
        <section
          className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-border bg-border md:grid-cols-4"
          data-testid="projects-summary"
        >
          {summary.map((cell) => (
            <div key={cell.key} className="flex flex-col gap-0.5 bg-card px-4 py-3">
              <span className="text-[11px] text-muted-foreground">{cell.label}</span>
              <span className="font-mono text-lg font-semibold text-foreground">{cell.value}</span>
            </div>
          ))}
        </section>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <MonitorCog className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {machinesError
              ? t("projectsPage.overviewFailed")
              : machines === null
                ? t("projectsPage.overviewPending")
                : machines.length === 0
                  ? t("projectsPage.machineNone")
                  : t("projectsPage.machineSummary", { online: onlineMachines, total: machines.length })}
          </span>
          <Link
            to="/machines"
            data-testid="projects-machine-link"
            className="inline-flex min-h-7 items-center gap-1 rounded-md border border-border px-2 py-1 text-xs font-medium text-foreground hover:bg-muted max-md:min-h-11"
          >
            <Server className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {t("projectsPage.manageMachines")}
          </Link>
        </div>

        {formOpen && (
          <section
            data-testid="projects-new-form"
            className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4"
          >
            <div className="flex flex-wrap items-center gap-2">
              <input
                autoFocus
                type="text"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (formError) setFormError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !busy) {
                    e.preventDefault();
                    void createProject();
                  }
                  if (e.key === "Escape") setFormOpen(false);
                }}
                placeholder={t("projectsPage.newProjectPlaceholder")}
                aria-label={t("projectsPage.newProject")}
                data-testid="projects-new-input"
                className="h-8 min-w-[14rem] flex-1 rounded-md border border-border bg-background px-2.5 text-xs outline-none focus:border-primary"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void createProject()}
                data-testid="projects-new-submit"
                className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
              >
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                {busy ? t("projectsPage.creating") : t("projectsPage.create")}
              </button>
              <button
                type="button"
                onClick={() => {
                  setFormOpen(false);
                  setFormError(null);
                  setName("");
                }}
                data-testid="projects-new-cancel"
                className="inline-flex h-8 items-center rounded-md border border-border px-3 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                {t("projectsPage.cancel")}
              </button>
            </div>
            {formError && (
              <p data-testid="projects-new-error" className="text-xs text-destructive">
                {formError}
              </p>
            )}
          </section>
        )}

        <ObjectFocusBanner show={focusMissing} />
        <ObjectFocusInspector kind="project" id={focusedProjectId} skip={focusMissing} />

        {openError && (
          <p data-testid="projects-open-error" className="text-xs text-destructive">
            {openError}
          </p>
        )}

        {loadError && projects.length === 0 ? (
          <ErrorState
            data-testid="projects-load-error"
            message={t("projectsPage.loadFailed", { message: loadError })}
            onRetry={() => void load({ force: true })}
            retryLabel={t("shell.error.retry")}
          />
        ) : loading && projects.length === 0 ? (
          <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground" data-testid="projects-loading">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            {t("common.loading")}
          </div>
        ) : projects.length === 0 ? (
          <section
            data-testid="projects-empty"
            className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border px-6 py-12 text-center"
          >
            <span className="flex h-11 w-11 items-center justify-center rounded-lg bg-muted text-muted-foreground">
              <FolderOpen className="h-4 w-4" aria-hidden="true" />
            </span>
            <h2 className="text-sm font-semibold text-foreground">{t("projectsPage.emptyTitle")}</h2>
            <p className="max-w-md text-xs leading-5 text-muted-foreground">{t("projectsPage.emptyHint")}</p>
            <button
              type="button"
              onClick={() => setFormOpen(true)}
              data-testid="projects-empty-new"
              className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90 max-md:h-11"
            >
              <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
              {t("projectsPage.newProject")}
            </button>
          </section>
        ) : (
          <section
            className="grid gap-4 md:grid-cols-2 xl:grid-cols-3"
            data-testid="projects-grid"
            aria-busy={overviewsLoading ? "true" : undefined}
          >
            {projects.map((p) => {
              const ov = overviews[p.id];
              const isCurrent = Boolean(p.backingPath) && p.backingPath === currentWorkspace;
              const pending = dimValue(ov, "pendingSignOff");
              const isRenaming = renamingId === p.id;
              return (
                <article
                  key={p.id}
                  data-testid={`project-card-${p.id}`}
                  data-current={isCurrent ? "true" : "false"}
                  data-focused={p.id === focusedProjectId ? "true" : undefined}
                  className={`flex min-w-0 flex-col rounded-xl border bg-card p-4 shadow-sm ${
                    p.id === focusedProjectId ? "border-primary ring-2 ring-primary/30" : "border-border"
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                      <Folder className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1">
                      {isRenaming ? (
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <input
                            autoFocus
                            type="text"
                            value={renameDraft}
                            disabled={renameBusy}
                            onChange={(e) => {
                              setRenameDraft(e.target.value);
                              if (renameError) setRenameError(null);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                void saveRename();
                              }
                              if (e.key === "Escape") cancelRename();
                            }}
                            placeholder={t("projectsPage.renamePlaceholder")}
                            aria-label={t("projectsPage.rename")}
                            data-testid={`project-rename-input-${p.id}`}
                            className="h-7 min-w-[7rem] flex-1 rounded-md border border-border bg-background px-2 text-xs outline-none focus:border-primary"
                          />
                          <button
                            type="button"
                            disabled={renameBusy || !renameDraft.trim()}
                            onClick={() => void saveRename()}
                            data-testid={`project-rename-save-${p.id}`}
                            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                          >
                            {renameBusy && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                            {renameBusy ? t("projectsPage.renameSaving") : t("projectsPage.renameSave")}
                          </button>
                          <button
                            type="button"
                            disabled={renameBusy}
                            onClick={cancelRename}
                            data-testid={`project-rename-cancel-${p.id}`}
                            className="inline-flex h-7 shrink-0 items-center rounded-md border border-border px-2.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                          >
                            {t("projectsPage.renameCancel")}
                          </button>
                        </div>
                      ) : (
                        <div className="flex min-w-0 items-center gap-2">
                          <h2 className="truncate text-sm font-semibold text-foreground" title={p.name}>
                            {p.name}
                          </h2>
                          {isCurrent && (
                            <span
                              data-testid="project-card-current"
                              className="shrink-0 rounded-full bg-primary/12 px-2 py-1 text-[11px] font-medium leading-none text-primary"
                            >
                              {t("projectsPage.current")}
                            </span>
                          )}
                        </div>
                      )}
                      <p
                        className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground"
                        title={p.backingPath}
                      >
                        {p.backingPath}
                      </p>
                      {isRenaming && renameError && (
                        <p data-testid={`project-rename-error-${p.id}`} className="mt-1 text-[11px] text-destructive">
                          {renameError}
                        </p>
                      )}
                      {isCurrent && !isRenaming && (
                        <p className="mt-1 text-[11px] text-muted-foreground">{t("projectsPage.currentHint")}</p>
                      )}
                    </div>
                  </div>

                  <dl className="mt-4 grid grid-cols-4 divide-x divide-border rounded-lg border border-border/70 bg-muted/20 py-2 text-center">
                    {METRIC_DIMS.map(([key, labelKey]) => {
                      const v = dimValue(ov, key);
                      return (
                        <div key={key} className="flex min-w-0 flex-col gap-0.5 px-1">
                          <dt className="truncate text-[11px] text-muted-foreground">{t(`projectsPage.${labelKey}`)}</dt>
                          <dd
                            className="font-mono text-sm font-semibold text-foreground"
                            title={v === null && ov ? t("projectsPage.overviewFailed") : undefined}
                          >
                            {v === null ? "—" : v}
                          </dd>
                        </div>
                      );
                    })}
                  </dl>

                  <div className="mt-3 flex min-h-7 items-center justify-between gap-2">
                    <span className="text-[11px] text-muted-foreground">
                      {pending !== null && pending > 0 ? (
                        <span className="text-warning">{t("projectsPage.pendingSignOff", { count: pending })}</span>
                      ) : overviewsLoading && !ov ? (
                        t("projectsPage.overviewPending")
                      ) : null}
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5">
                      {!isRenaming && (
                        <button
                          type="button"
                          onClick={() => beginRename(p)}
                          data-testid={`project-card-rename-${p.id}`}
                          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border px-2.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
                        >
                          <Pencil className="h-3 w-3" aria-hidden="true" />
                          {t("projectsPage.rename")}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openProject(p)}
                        data-testid={`project-card-open-${p.id}`}
                        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border px-2.5 text-xs font-medium text-foreground hover:bg-muted"
                      >
                        {t("projectsPage.openInChat")}
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </span>
                  </div>
                </article>
              );
            })}
          </section>
        )}
      </div>
    </PageShell>
  );
}