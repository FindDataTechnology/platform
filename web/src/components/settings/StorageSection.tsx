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
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, CheckCircle2, Clock, HardDrive, Loader2 } from "lucide-react";
import { formatBytes } from "@platform/core";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { deriveBackupState, parsePolicyInput, type BackupState, type BackupView, type PolicyDraft } from "@/lib/custodyState";

interface KindUsage {
  sessions: number;
  messages: number;
  bytes: number;
}

interface StorageSummary {
  cellId: string;
  usage: {
    cron: KindUsage;
    bot: KindUsage;
    chat: KindUsage;
    transcripts: { bytes: number; files: number };
    resources: { bytes: number; files: number };
  };
  backup: BackupView;
  method: { tolerance: string };
}

interface RetentionResponse {
  kinds: string[];
  policy: Record<string, { windowDays: number; keepLast: number }>;
}

interface PreviewResult {
  byKind: Record<string, KindUsage>;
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

const STATE_KEY: Record<BackupState, string> = {
  none: "none",
  unreachable: "unreachable",
  "drill-failed": "drillFailed",
  unverified: "unverified",
  usable: "usable",
  "backup-failed": "backupFailed",
  "in-progress": "inProgress",
};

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

export function StorageSection() {
  const { t } = useTranslation();
  const [summary, setSummary] = useState<StorageSummary | null>(null);
  const [retention, setRetention] = useState<RetentionResponse | null>(null);
  const [backups, setBackups] = useState<BackupRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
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

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [summaryRes, retentionRes, backupsRes] = await Promise.all([
        fetch("/api/storage/summary"),
        fetch("/api/custody/retention"),
        fetch("/api/custody/backups"),
      ]);
      if (!summaryRes.ok) throw new Error(`HTTP ${summaryRes.status}`);
      const summaryBody: StorageSummary = await summaryRes.json();
      setSummary(summaryBody);
      if (retentionRes.ok) {
        const retentionBody: RetentionResponse = await retentionRes.json();
        setRetention(retentionBody);
        setDraft(
          Object.fromEntries(
            Object.entries(retentionBody.policy).map(([kind, p]) => [
              kind,
              { windowDays: String(p.windowDays), keepLast: String(p.keepLast) },
            ]),
          ),
        );
      }
      if (backupsRes.ok) {
        const backupsBody: BackupsResponse = await backupsRes.json();
        setBackups(backupsBody.backups ?? []);
      }
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setLoading(false);
    }
  }, []);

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
          prev ? { ...prev, policy: { ...prev.policy, [kind]: { windowDays: parsed.windowDays, keepLast: parsed.keepLast } } } : prev,
        );
        setPreview(null);
        setNotice(t("settings.storage.policy.saved"));
      } catch (err) {
        setNotice(t("settings.storage.actionFailed", { error: String(err instanceof Error ? err.message : err) }));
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
      setNotice(t("settings.storage.actionFailed", { error: String(err instanceof Error ? err.message : err) }));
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
      setNotice(t("settings.storage.actionFailed", { error: String(err instanceof Error ? err.message : err) }));
    } finally {
      setExporting(false);
    }
  }, [t]);

  const backupNow = useCallback(async () => {
    setBackingUp(true);
    setNotice("");
    try {
      const res = await fetch("/api/custody/backup", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      const body = await res.json();
      if (!res.ok || body?.status !== "ready") {
        throw new Error(body?.error || `HTTP ${res.status}`);
      }
      setNotice(t("settings.storage.backupNow.done"));
      await load();
    } catch (err) {
      setNotice(t("settings.storage.actionFailed", { error: String(err instanceof Error ? err.message : err) }));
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

  if (loading) {
    return (
      <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground" data-testid="settings-storage">
        <Loader2 className="h-4 w-4 animate-spin" />
        {t("settings.storage.loading")}
      </div>
    );
  }

  if (error || !summary) {
    return (
      <div className="flex flex-col gap-3 p-6" data-testid="settings-storage">
        <p className="text-sm text-destructive" data-testid="storage-error">
          {t("settings.storage.error", { error: error || "—" })}
        </p>
        <button
          type="button"
          onClick={() => void load()}
          className="w-fit rounded-md border border-border px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground"
        >
          {t("settings.storage.retry")}
        </button>
      </div>
    );
  }

  const state = deriveBackupState(summary.backup);
  const stateKey = STATE_KEY[state];
  const Icon = STATE_ICON[state];
  const run = summary.backup.lastRun;

  const usageRows = [
    { key: "chat", label: t("settings.storage.usage.chat"), u: summary.usage.chat },
    { key: "cron", label: t("settings.storage.usage.cron"), u: summary.usage.cron },
    { key: "bot", label: t("settings.storage.usage.bot"), u: summary.usage.bot },
  ];
  const kinds = retention?.kinds ?? ["cron", "bot", "chat"];
  const readyBackups = backups.filter((b) => b.status === "ready");

  return (
    <div className="flex flex-col gap-6 p-6" data-testid="settings-storage">
      <p className="text-sm text-muted-foreground">{t("settings.storage.intro")}</p>

      {notice ? (
        <p className="break-words text-sm text-muted-foreground" data-testid="storage-notice">
          {notice}
        </p>
      ) : null}

      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold text-foreground">{t("settings.storage.usage.title")}</h2>
        <div className="divide-y divide-border rounded-md border border-border">
          {usageRows.map((row) => (
            <div key={row.key} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
              <span className="text-foreground">{row.label}</span>
              <span className="text-muted-foreground">
                {t("settings.storage.usage.sessions", { count: row.u.sessions })} · {formatBytes(row.u.bytes)}
              </span>
            </div>
          ))}
          <div className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
            <span className="text-foreground">{t("settings.storage.usage.transcripts")}</span>
            <span className="text-muted-foreground">
              {t("settings.storage.usage.files", { count: summary.usage.transcripts.files })} ·{" "}
              {formatBytes(summary.usage.transcripts.bytes)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
            <span className="text-foreground">{t("settings.storage.usage.resources")}</span>
            <span className="text-muted-foreground">
              {t("settings.storage.usage.files", { count: summary.usage.resources.files })} ·{" "}
              {formatBytes(summary.usage.resources.bytes)}
            </span>
          </div>
        </div>
      </section>

      <section className="flex flex-col gap-2" data-testid="storage-policy">
        <h2 className="text-sm font-semibold text-foreground">{t("settings.storage.policy.title")}</h2>
        <p className="text-xs text-muted-foreground">{t("settings.storage.policy.hint")}</p>
        <div className="flex flex-col gap-3 rounded-md border border-border px-3 py-3">
          {kinds.map((kind) => {
            const current = retention?.policy[kind] ?? { windowDays: 0, keepLast: 0 };
            const row = draft[kind] ?? { windowDays: String(current.windowDays), keepLast: String(current.keepLast) };
            const dirty = row.windowDays !== String(current.windowDays) || row.keepLast !== String(current.keepLast);
            return (
              <div key={kind} className="flex flex-wrap items-end gap-3">
                <span className="w-28 text-sm text-foreground">{t(`settings.storage.usage.${kind}`)}</span>
                <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                  {t("settings.storage.policy.windowDays")}
                  <Input
                    className="w-24"
                    inputMode="numeric"
                    value={row.windowDays}
                    onChange={(e) => setDraft((d) => ({ ...d, [kind]: { ...row, windowDays: e.target.value } }))}
                    data-testid={`policy-window-${kind}`}
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                  {t("settings.storage.policy.keepLast")}
                  <Input
                    className="w-24"
                    inputMode="numeric"
                    value={row.keepLast}
                    onChange={(e) => setDraft((d) => ({ ...d, [kind]: { ...row, keepLast: e.target.value } }))}
                    data-testid={`policy-keep-${kind}`}
                  />
                </label>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!dirty || savingKind === kind}
                  onClick={() => void savePolicy(kind)}
                  data-testid={`policy-save-${kind}`}
                >
                  {savingKind === kind ? t("settings.storage.policy.saving") : t("settings.storage.policy.save")}
                </Button>
              </div>
            );
          })}
          <p className="text-xs text-muted-foreground">{t("settings.storage.policy.zeroNote")}</p>
        </div>
      </section>

      <section className="flex flex-col gap-2" data-testid="storage-preview">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-foreground">{t("settings.storage.preview.title")}</h2>
          <Button type="button" size="sm" variant="outline" disabled={previewing} onClick={() => void runPreview()}>
            {previewing ? t("settings.storage.preview.running") : t("settings.storage.preview.button")}
          </Button>
        </div>
        {preview ? (
          preview.sessions === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="preview-empty">
              {t("settings.storage.preview.empty")}
            </p>
          ) : (
            <div className="flex flex-col gap-2 rounded-md border border-border px-3 py-3 text-sm" data-testid="preview-result">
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
                    {t("settings.storage.preview.sampleRow", { id: s.id, kind: s.kind, time: fmtTime(s.updatedAt) })}
                  </li>
                ))}
              </ul>
            </div>
          )
        ) : null}
      </section>

      <section className="flex flex-col gap-2" data-testid="storage-export">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-foreground">{t("settings.storage.export.title")}</h2>
          <Button type="button" size="sm" variant="outline" disabled={exporting} onClick={() => void startExport()}>
            {exporting ? t("settings.storage.export.running") : t("settings.storage.export.button")}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">{t("settings.storage.export.hint")}</p>
        {exportJob ? (
          <div className="rounded-md border border-border px-3 py-3 text-sm" data-testid="export-state" data-state={exportJob.status}>
            {exportJob.status === "ready" ? (
              <div className="flex flex-col gap-1">
                <p className="text-foreground">
                  {t("settings.storage.export.ready", { entries: exportJob.entries ?? 0, size: formatBytes(exportJob.bytes ?? 0) })}
                </p>
                <a className="text-primary underline-offset-4 hover:underline" href={`/api/custody/exports/${exportJob.id}/download`}>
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
              <p className="flex items-center gap-2 text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                {t("settings.storage.export.running")}
              </p>
            )}
          </div>
        ) : null}
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold text-foreground">{t("settings.storage.backup.title")}</h2>
        <div
          className="flex flex-col gap-1 rounded-md border border-border px-3 py-3"
          data-testid="storage-backup-state"
          data-state={state}
        >
          <div className={`flex items-center gap-2 text-sm font-medium ${STATE_TONE[state]}`}>
            <Icon className="h-4 w-4" />
            {t(`settings.storage.backup.states.${stateKey}.title`)}
          </div>
          <p className="text-xs text-muted-foreground">{t(`settings.storage.backup.states.${stateKey}.hint`)}</p>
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
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">{t("settings.storage.backupNow.hint")}</p>
          <Button type="button" size="sm" variant="outline" disabled={backingUp} onClick={() => void backupNow()}>
            {backingUp ? t("settings.storage.backupNow.running") : t("settings.storage.backupNow.button")}
          </Button>
        </div>
      </section>

      <section className="flex flex-col gap-2" data-testid="storage-restore">
        <h2 className="text-sm font-semibold text-foreground">{t("settings.storage.restore.title")}</h2>
        <p className="text-xs text-muted-foreground">{t("settings.storage.restore.hint")}</p>
        {readyBackups.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("settings.storage.restore.none")}</p>
        ) : (
          <div className="flex flex-col divide-y divide-border rounded-md border border-border">
            {readyBackups.map((b) => (
              <div key={b.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <span className="text-foreground">
                  {fmtTime(b.startedAt)} · {formatBytes(b.bytes ?? 0)}
                  {b.usable ? null : (
                    <span className="ml-2 text-xs text-muted-foreground">{t("settings.storage.restore.notDrilled")}</span>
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
          <div className="rounded-md border border-border px-3 py-3 text-sm" data-testid="restore-result">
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
      </section>

      <p className="text-xs text-muted-foreground/80">{t("settings.storage.method", { note: summary.method.tolerance })}</p>

      <ConfirmDialog
        open={restoreTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRestoreTarget(null);
        }}
        title={t("settings.storage.restore.confirmTitle")}
        description={t("settings.storage.restore.confirmBody", { id: restoreTarget?.id ?? "", time: fmtTime(restoreTarget?.startedAt) })}
        confirmLabel={restoring ? t("settings.storage.restore.restoring") : t("settings.storage.restore.confirmLabel")}
        cancelLabel={t("settings.storage.restore.cancelLabel")}
        variant="danger"
        closeOnConfirm={false}
        onConfirm={() => void doRestore()}
      />
    </div>
  );
}
