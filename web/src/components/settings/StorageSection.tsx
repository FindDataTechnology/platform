// Settings → Storage（customer-data-custody P5）— read-only usage and backup
// readout. The section exists to make 5.3's three states legible: no backup,
// a failed restore drill, and an unreachable backup target each get their own
// heading and hint, derived from GET /api/storage/summary.
//
// Mutating actions (policy edit, preview/cleanup, export, backup now) belong to
// 5.2 and are deliberately not wired here.
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, CheckCircle2, Clock, HardDrive, Loader2 } from "lucide-react";
import { formatBytes } from "@platform/core";
import { deriveBackupState, type BackupState, type BackupView } from "@/lib/custodyState";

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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/storage/summary");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setSummary(await res.json());
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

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

  return (
    <div className="flex flex-col gap-6 p-6" data-testid="settings-storage">
      <p className="text-sm text-muted-foreground">{t("settings.storage.intro")}</p>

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
      </section>

      <p className="text-xs text-muted-foreground/80">{t("settings.storage.method", { note: summary.method.tolerance })}</p>
    </div>
  );
}
