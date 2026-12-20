// Settings → Storage（customer-data-custody P5）— usage/backup readout plus the
// interactive custody controls 5.2 adds: edit retention policy, preview what a
// cleanup would delete, export an archive, run a backup now, and restore a
// backup into a NEW space. Every control maps to an existing custody endpoint:
//
//   GET /api/storage/summary            usage + reclaimable + backup state
//   GET /api/custody/retention          current policy per kind
//   PUT /api/custody/retention          save one kind's policy
//   POST /api/custody/retention/preview what the policy would delete now
//   POST /api/custody/export (+ GET :id/download)  async archive
//   POST /api/custody/backup            immediate RustFS backup
//   GET /api/custody/backups            ready backups, for the restore entry
//   POST /api/custody/restore           target:"new-space", confirm:true only
//
// Restore never targets the live tree: the server rejects anything but
// target:"new-space", and the archive lands in a fresh sibling directory.
//
// facetize-settings-surface 2.1: the section renders through the paradigm kit —
// KPIRow for the usage readout, DashboardGrid for the blocks (each block owns
// its own retry, so a failed policy/backups read renders a named error instead
// of a zero-state conclusion), kit Loading/Empty/Error/Confirm for the states.
// The three reads stay three requests on first paint; splitting them per block
// is what lets a single block retry without re-reading the others (G9).
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, CheckCircle2, Clock, HardDrive } from "lucide-react";
import { formatBytes } from "@platform/core";
import {
  ConfirmDialog,
  DashboardGrid,
  EmptyState,
  ErrorState,
  KPIRow,
  LoadingState,
  type DashboardWidget,
  type DashboardWidgetContext,
  type KPIMetric,
} from "@finddatatechnology/facet-components";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  deriveBackupState,
  parsePolicyInput,
  type BackupState,
  type BackupView,
  type PolicyDraft,
} from "@/lib/custodyState";
import {
  backupStateKey,
  draftsFromPolicy,
  policyRows,
  restoreCandidates,
  usageEntries,
  type RetentionPolicy,
} from "./storage-view";

interface StorageSummary {
  cellId: string;
  usage: {
    cron: { sessions: number; messages: number; bytes: number };
    bot: { sessions: number; messages: number; bytes: number };
    chat: { sessions: number; messages: number; bytes: number };
    transcripts: { bytes: number; files: number };
    resources: { bytes: number; files: number };
  };
  backup: BackupView;
  method: { tolerance: string };
}

interface RetentionResponse {
  kinds: string[];
  policy: Record<string, RetentionPolicy>;
}

interface PreviewResult {
  byKind: Record<string, { sessions: number; messages: number; bytes: number }>;
  sessions: number;
  messages: number;
  bytes: number;
  transcripts: number;
  sample: { id: string; kind: string; updatedAt: string }[];
}

interface ExportJob {
  id: string;
  status: string;
  bytes?: number | null;
  entries?: number | null;
  error?: string | null;
  expiresAt?: string | null;
}

interface BackupRow {
  id: string;
  status: string;
  startedAt: string;
  bytes: number | null;
  usable: boolean;
  error: string | null;
}

interface BackupsResponse {
  configured: boolean;
  backups: BackupRow[];
}

interface RestoreResult {
  ok: boolean;
  path?: string;
  error?: string;
  sessionsAdded?: number;
  messagesAdded?: number;
}

const STATE_ICON = {
  none: HardDrive,
  unreachable: AlertTriangle,
  "drill-failed": AlertTriangle,
  "backup-failed": AlertTriangle,
  "in-progress": Clock,
  unverified: Clock,
  usable: CheckCircle2,
} as const;

const STATE_TONE: Record<BackupState, string> = {
  none: "text-muted-foreground",
  unreachable: "text-destructive",
  "drill-failed": "text-destructive",
  "backup-failed": "text-destructive",
  "in-progress": "text-muted-foreground",
  unverified: "text-muted-foreground",
  usable: "text-primary",
};

function fmtTime(iso: string | null | undefined) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

/**
 * A widget's header refresh button bumps its own token; this routes that bump
 * to the block's own loader. Rendering it beside the body keeps `component` a
 * plain node while the refresh affordance still does something (the kit's
 * contract: a widget refresh reloads that widget).
 */
function WidgetRefresh({ token, run }: { token: number; run: () => void }) {
  const seen = useRef(token);
  useEffect(() => {
    if (seen.current === token) return;
    seen.current = token;
    run();
  }, [token, run]);
  return null;
}

export function StorageSection() {
  const { t } = useTranslation();
  const [summary, setSummary] = useState<StorageSummary | null>(null);
  const [summaryError, setSummaryError] = useState("");
  const [retention, setRetention] = useState<RetentionResponse | null>(null);
  const [retentionError, setRetentionError] = useState("");
  const [retentionBusy, setRetentionBusy] = useState(false);
  const [backups, setBackups] = useState<BackupRow[]>([]);
  const [backupsError, setBackupsError] = useState("");
  const [backupsBusy, setBackupsBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState("");

  const [draft, setDraft] = useState<Record<string, PolicyDraft>>({});
  const [savingKind, setSavingKind] = useState<string | null>(null);

  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [previewing, setPreviewing] = useState(false);

  const [exportJob, setExportJob] = useState<ExportJob | null>(null);
  const [exporting, setExporting] = useState(false);

  const [backingUp, setBackingUp] = useState(false);

  const [restoreTarget, setRestoreTarget] = useState<BackupRow | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreResult, setRestoreResult] = useState<RestoreResult | null>(null);

  const loadSummary = useCallback(async () => {
    setSummaryError("");
    try {
      const res = await fetch("/api/storage/summary");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setSummary(await res.json());
    } catch (err) {
      setSummaryError(String(err instanceof Error ? err.message : err));
    }
  }, []);

  const loadRetention = useCallback(async () => {
    setRetentionError("");
    setRetentionBusy(true);
    try {
      const res = await fetch("/api/custody/retention");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body: RetentionResponse = await res.json();
      setRetention(body);
      setDraft(draftsFromPolicy(body.policy));
    } catch (err) {
      setRetentionError(String(err instanceof Error ? err.message : err));
    } finally {
      setRetentionBusy(false);
    }
  }, []);

  const loadBackups = useCallback(async () => {
    setBackupsError("");
    setBackupsBusy(true);
    try {
      const res = await fetch("/api/custody/backups");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body: BackupsResponse = await res.json();
      setBackups(body.backups ?? []);
    } catch (err) {
      setBackupsError(String(err instanceof Error ? err.message : err));
    } finally {
      setBackupsBusy(false);
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    await Promise.all([loadSummary(), loadRetention(), loadBackups()]);
    setLoading(false);
  }, [loadSummary, loadRetention, loadBackups]);

  useEffect(() => {
    void load();
  }, [load]);

  const savePolicy = useCallback(
    async (kind: string) => {
      const parsed = parsePolicyInput(draft[kind] ?? { windowDays: "", keepLast: "" });
      if (!parsed.ok) {
        setNotice(t(`settings.storage.policy.invalid.${parsed.error}`));
        return;
      }
      setSavingKind(kind);
      setNotice("");
      try {
        const res = await fetch("/api/custody/retention", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ kind, windowDays: parsed.windowDays, keepLast: parsed.keepLast }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        setRetention((prev) =>
          prev
            ? {
                ...prev,
                policy: {
                  ...prev.policy,
                  [kind]: { windowDays: parsed.windowDays, keepLast: parsed.keepLast },
                },
              }
            : prev,
        );
        setPreview(null);
        setNotice(t("settings.storage.policy.saved"));
      } catch (err) {
        setNotice(
          t("settings.storage.actionFailed", { error: String(err instanceof Error ? err.message : err) }),
        );
      } finally {
        setSavingKind(null);
      }
    },
    [draft, t],
  );

  const runPreview = useCallback(async () => {
    setPreviewing(true);
    setNotice("");
    try {
      const res = await fetch("/api/custody/retention/preview", { method: "POST" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setPreview(await res.json());
    } catch (err) {
      setNotice(
        t("settings.storage.actionFailed", { error: String(err instanceof Error ? err.message : err) }),
      );
    } finally {
      setPreviewing(false);
    }
  }, [t]);

  const startExport = useCallback(async () => {
    setExporting(true);
    setNotice("");
    setExportJob(null);
    try {
      const res = await fetch("/api/custody/export", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: t("settings.storage.export.label") }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const started: ExportJob = await res.json();
      setExportJob(started);
      // Poll until the archive is ready/failed (the server 202s immediately).
      for (let i = 0; i < 300; i += 1) {
        await new Promise((r) => setTimeout(r, 2000));
        const stateRes = await fetch(`/api/custody/exports/${started.id}`);
        if (!stateRes.ok) throw new Error(`HTTP ${stateRes.status}`);
        const state: ExportJob = await stateRes.json();
        setExportJob(state);
        if (state.status !== "running") break;
      }
    } catch (err) {
      setNotice(
        t("settings.storage.actionFailed", { error: String(err instanceof Error ? err.message : err) }),
      );
    } finally {
      setExporting(false);
    }
  }, [t]);

  const backupNow = useCallback(async () => {
    setBackingUp(true);
    setNotice("");
    try {
      const res = await fetch("/api/custody/backup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      const body = await res.json();
      if (!res.ok || body?.status !== "ready") {
        throw new Error(body?.error || `HTTP ${res.status}`);
      }
      setNotice(t("settings.storage.backupNow.done"));
      await load();
    } catch (err) {
      setNotice(
        t("settings.storage.actionFailed", { error: String(err instanceof Error ? err.message : err) }),
      );
    } finally {
      setBackingUp(false);
    }
  }, [load, t]);

  const doRestore = useCallback(async () => {
    if (!restoreTarget) return;
    setRestoring(true);
    setRestoreResult(null);
    try {
      const res = await fetch("/api/custody/restore", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ backupId: restoreTarget.id, target: "new-space", confirm: true }),
      });
      const body = await res.json();
      setRestoreResult(body);
    } catch (err) {
      setRestoreResult({ ok: false, error: String(err instanceof Error ? err.message : err) });
    } finally {
      setRestoring(false);
      setRestoreTarget(null);
    }
  }, [restoreTarget]);

  if (summaryError || !summary) {
    return (
      <div className="flex flex-col gap-4 p-6" data-testid="settings-storage">
        {loading ? (
          <LoadingState
            type="card"
            rows={3}
            label={t("settings.storage.loading")}
            testId="settings-storage-loading"
          />
        ) : (
          <ErrorState
            message={t("settings.storage.error", { error: summaryError || "—" })}
            onRetry={() => void load()}
            labels={{ retry: t("settings.storage.retry") }}
            testId="storage-error"
          />
        )}
      </div>
    );
  }

  const state = deriveBackupState(summary.backup);
  const stateKey = backupStateKey(state);
  const Icon = STATE_ICON[state];
  const run = summary.backup.lastRun;

  const metrics: KPIMetric[] = usageEntries(summary.usage).map((entry) => ({
    key: entry.key,
    label: t(`settings.storage.usage.${entry.key}`),
    value: formatBytes(entry.bytes),
    hint:
      entry.unit === "sessions"
        ? t("settings.storage.usage.sessions", { count: entry.count })
        : t("settings.storage.usage.files", { count: entry.count }),
  }));

  const rows = policyRows(retention?.kinds, retention?.policy, draft);
  const readyBackups = restoreCandidates(backups);

  const withRefresh = (runBlock: () => void, body: ReactNode) =>
    ({ token }: DashboardWidgetContext) => (
      <>
        <WidgetRefresh token={token} run={runBlock} />
        {body}
      </>
    );

  const widgets: DashboardWidget[] = [
    {
      id: "policy",
      title: t("settings.storage.policy.title"),
      colSpan: 2,
      minHeight: "auto",
      loading: retentionBusy,
      error: retentionError
        ? { message: t("settings.storage.error", { error: retentionError }), onRetry: () => void loadRetention() }
        : null,
      testId: "storage-policy",
      component: withRefresh(
        () => void loadRetention(),
        <>
          <p className="text-xs text-muted-foreground">{t("settings.storage.policy.hint")}</p>
          <div className="flex flex-col gap-3">
            {rows.map((row) => (
              <div key={row.kind} className="flex flex-wrap items-end gap-3">
                <span className="w-28 text-sm text-foreground">{t(`settings.storage.usage.${row.kind}`)}</span>
                <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                  {t("settings.storage.policy.windowDays")}
                  <Input
                    className="w-24"
                    inputMode="numeric"
                    value={row.draft.windowDays}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        [row.kind]: { ...row.draft, windowDays: e.target.value },
                      }))
                    }
                    data-testid={`policy-window-${row.kind}`}
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                  {t("settings.storage.policy.keepLast")}
                  <Input
                    className="w-24"
                    inputMode="numeric"
                    value={row.draft.keepLast}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, [row.kind]: { ...row.draft, keepLast: e.target.value } }))
                    }
                    data-testid={`policy-keep-${row.kind}`}
                  />
                </label>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!row.dirty || savingKind === row.kind}
                  onClick={() => void savePolicy(row.kind)}
                  data-testid={`policy-save-${row.kind}`}
                >
                  {savingKind === row.kind
                    ? t("settings.storage.policy.saving")
                    : t("settings.storage.policy.save")}
                </Button>
              </div>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">{t("settings.storage.policy.zeroNote")}</p>
        </>,
      ),
    },
    {
      id: "preview",
      title: t("settings.storage.preview.title"),
      minHeight: "auto",
      testId: "storage-preview",
      toolbar: (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={previewing}
          onClick={() => void runPreview()}
        >
          {previewing ? t("settings.storage.preview.running") : t("settings.storage.preview.button")}
        </Button>
      ),
      component: withRefresh(
        () => void runPreview(),
        preview ? (
          preview.sessions === 0 ? (
            <EmptyState testId="preview-empty" title={t("settings.storage.preview.empty")} size="sm" />
          ) : (
            <div className="flex flex-col gap-2 text-sm" data-testid="preview-result">
              <p className="text-foreground">
                {t("settings.storage.preview.summary", {
                  sessions: preview.sessions,
                  messages: preview.messages,
                  size: formatBytes(preview.bytes),
                })}
              </p>
              <p className="text-xs text-muted-foreground">
                {t("settings.storage.preview.transcripts", { count: preview.transcripts })}
              </p>
              <ul className="flex flex-col gap-1">
                {preview.sample.map((s) => (
                  <li key={s.id} className="truncate text-xs text-muted-foreground">
                    {t("settings.storage.preview.sampleRow", {
                      id: s.id,
                      kind: s.kind,
                      time: fmtTime(s.updatedAt),
                    })}
                  </li>
                ))}
              </ul>
            </div>
          )
        ) : null,
      ),
    },
    {
      id: "export",
      title: t("settings.storage.export.title"),
      minHeight: "auto",
      testId: "storage-export",
      toolbar: (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={exporting}
          onClick={() => void startExport()}
        >
          {exporting ? t("settings.storage.export.running") : t("settings.storage.export.button")}
        </Button>
      ),
      component: withRefresh(
        () => void startExport(),
        <>
          <p className="text-xs text-muted-foreground">{t("settings.storage.export.hint")}</p>
          {exportJob ? (
            <div className="text-sm" data-testid="export-state" data-state={exportJob.status}>
              {exportJob.status === "ready" ? (
                <div className="flex flex-col gap-1">
                  <p className="text-foreground">
                    {t("settings.storage.export.ready", {
                      entries: exportJob.entries ?? 0,
                      size: formatBytes(exportJob.bytes ?? 0),
                    })}
                  </p>
                  <a
                    className="text-primary underline-offset-4 hover:underline"
                    href={`/api/custody/exports/${exportJob.id}/download`}
                  >
                    {t("settings.storage.export.download")}
                  </a>
                  {exportJob.expiresAt ? (
                    <p className="text-xs text-muted-foreground">
                      {t("settings.storage.export.expires", { time: fmtTime(exportJob.expiresAt) })}
                    </p>
                  ) : null}
                </div>
              ) : exportJob.status === "failed" ? (
                <p className="break-words text-destructive">
                  {t("settings.storage.export.failed", { error: exportJob.error || "—" })}
                </p>
              ) : (
                <LoadingState
                  type="list"
                  rows={1}
                  label={t("settings.storage.export.running")}
                  testId="export-running"
                />
              )}
            </div>
          ) : null}
        </>,
      ),
    },
    {
      id: "backup",
      title: t("settings.storage.backup.title"),
      minHeight: "auto",
      testId: "storage-backup",
      toolbar: (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={backingUp}
          onClick={() => void backupNow()}
        >
          {backingUp ? t("settings.storage.backupNow.running") : t("settings.storage.backupNow.button")}
        </Button>
      ),
      component: withRefresh(
        () => void load(),
        <>
          <div
            className="flex flex-col gap-1"
            data-testid="storage-backup-state"
            data-state={state}
          >
            <div className={`flex items-center gap-2 text-sm font-medium ${STATE_TONE[state]}`}>
              <Icon className="h-4 w-4" />
              {t(`settings.storage.backup.states.${stateKey}.title`)}
            </div>
            <p className="text-xs text-muted-foreground">
              {t(`settings.storage.backup.states.${stateKey}.hint`)}
            </p>
            {run ? (
              <>
                <p className="text-xs text-muted-foreground">
                  {t("settings.storage.backup.lastRun", { time: fmtTime(run.startedAt) })}
                </p>
                {run.error ? (
                  <p className="break-words text-xs text-destructive" data-testid="storage-backup-error">
                    {t("settings.storage.backup.error", { error: run.error })}
                  </p>
                ) : null}
              </>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">{t("settings.storage.backupNow.hint")}</p>
        </>,
      ),
    },
    {
      id: "restore",
      title: t("settings.storage.restore.title"),
      colSpan: 2,
      minHeight: "auto",
      testId: "storage-restore",
      loading: backupsBusy,
      error: backupsError
        ? { message: t("settings.storage.error", { error: backupsError }), onRetry: () => void loadBackups() }
        : null,
      component: withRefresh(
        () => void loadBackups(),
        <>
          <p className="text-xs text-muted-foreground">{t("settings.storage.restore.hint")}</p>
          {readyBackups.length === 0 ? (
            <EmptyState title={t("settings.storage.restore.none")} size="sm" testId="storage-restore-none" />
          ) : (
            <div className="flex flex-col divide-y divide-border">
              {readyBackups.map((b) => (
                <div key={b.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                  <span className="text-foreground">
                    {fmtTime(b.startedAt)} · {formatBytes(b.bytes ?? 0)}
                    {b.usable ? null : (
                      <span className="ml-2 text-xs text-muted-foreground">
                        {t("settings.storage.restore.notDrilled")}
                      </span>
                    )}
                  </span>
                  <Button type="button" size="sm" variant="outline" onClick={() => setRestoreTarget(b)}>
                    {t("settings.storage.restore.action")}
                  </Button>
                </div>
              ))}
            </div>
          )}
          {restoreResult ? (
            <div className="text-sm" data-testid="restore-result">
              {restoreResult.ok ? (
                <div className="flex flex-col gap-1">
                  <p className="text-foreground">
                    {t("settings.storage.restore.done", {
                      sessions: restoreResult.sessionsAdded ?? 0,
                      messages: restoreResult.messagesAdded ?? 0,
                    })}
                  </p>
                  <p className="break-all text-xs text-muted-foreground">
                    {t("settings.storage.restore.path", { path: restoreResult.path ?? "—" })}
                  </p>
                </div>
              ) : (
                <p className="break-words text-destructive">
                  {t("settings.storage.restore.failed", { error: restoreResult.error || "—" })}
                </p>
              )}
            </div>
          ) : null}
        </>,
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-4 p-6" data-testid="settings-storage">
      <p className="text-sm text-muted-foreground">{t("settings.storage.intro")}</p>

      {notice ? (
        <p className="break-words text-sm text-muted-foreground" data-testid="storage-notice">
          {notice}
        </p>
      ) : null}

      <KPIRow metrics={metrics} columns={3} testId="storage-usage" />

      <DashboardGrid widgets={widgets} columns={2} testId="storage-grid" />

      <p className="text-xs text-muted-foreground/80">
        {t("settings.storage.method", { note: summary.method.tolerance })}
      </p>

      <ConfirmDialog
        open={restoreTarget !== null}
        title={t("settings.storage.restore.confirmTitle")}
        description={t("settings.storage.restore.confirmBody", {
          id: restoreTarget?.id ?? "",
          time: fmtTime(restoreTarget?.startedAt),
        })}
        confirmLabel={
          restoring ? t("settings.storage.restore.restoring") : t("settings.storage.restore.confirmLabel")
        }
        cancelLabel={t("settings.storage.restore.cancelLabel")}
        variant="destructive"
        onConfirm={() => doRestore()}
        onCancel={() => setRestoreTarget(null)}
        pendingLabel={t("settings.storage.restore.restoring")}
        testId="storage-restore-confirm"
      />
    </div>
  );
}
