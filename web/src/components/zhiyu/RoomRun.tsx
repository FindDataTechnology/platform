// RoomRun.tsx — fleet work-report rows for the zhiyu room (redesign-zhiyu-
// surfaces-by-role, §2 split). Moved verbatim from ZhiyuRoomPage: the row's
// structured facts, the one abnormal predicate its colour and filter share, and
// the scannable row itself. No room-closure dependencies — only `t`.

import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";

/** The wall clock for the timeline: fixed-width HH:MM today, MM-DD HH:MM else.
 *  Fixed hour cycle + Intl, not toLocaleTimeString, so the gutter width never
 *  changes with the machine's 12/24-hour setting. */
export function clockOf(ts: number): string {
  const d = new Date(ts);
  if (!Number.isFinite(d.getTime())) return "";
  const sameDay = new Date().toDateString() === d.toDateString();
  const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  if (sameDay) return time;
  const date = new Intl.DateTimeFormat(undefined, { month: "2-digit", day: "2-digit" }).format(d);
  return `${date} ${time}`;
}

/** The structured facts a fleet report row carries, or null. Deliberately
 *  strict: a row is a run record only if the bridge stamped a real reportData
 *  object. Guessing from `content` is what this type exists to prevent. */
export interface ReportData {
  memberTitle: string | null;
  metrics: Record<string, string>;
  blockers: string[];
  summary: string;
}

export function readReportData(meta: Record<string, unknown> | null): ReportData | null {
  const raw = meta?.reportData as Record<string, unknown> | undefined;
  if (!raw || typeof raw !== "object") return null;
  const metrics: Record<string, string> = {};
  if (raw.metrics && typeof raw.metrics === "object") {
    for (const [k, v] of Object.entries(raw.metrics as Record<string, unknown>)) {
      metrics[k] = String(v ?? "");
    }
  }
  return {
    memberTitle: typeof raw.memberTitle === "string" ? raw.memberTitle : null,
    metrics,
    blockers: Array.isArray(raw.blockers) ? raw.blockers.map(String) : [],
    summary: typeof raw.summary === "string" ? raw.summary : "",
  };
}

/** Whether a run row is abnormal. ONE definition — the row's colour and the
 *  「只看异常」 filter both go through it (two copies always drift; measured
 *  live 2026-11-25). Decided by the METRICS, not blockers.length: posts use
 *  blockers to say what they did and why, so a non-empty list is normal. */
export function isAbnormalReport(data: ReportData, deliveryOk?: boolean): boolean {
  const n = Number(data.metrics.anomalies_found ?? 0);
  return (Number.isFinite(n) && n > 0) || deliveryOk === false;
}

/** One fleet report, as a scannable line (redesign-zhiyu-room-surfaces 3.1-3.3). */
export function RunRow({
  seq,
  createdAt,
  data,
  deliveryOk,
  expanded,
  onToggle,
}: {
  seq: number;
  createdAt: number;
  data: ReportData;
  deliveryOk?: boolean;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const anomalyCount = Number(data.metrics.anomalies_found ?? 0);
  const hasAnomalies = Number.isFinite(anomalyCount) && anomalyCount > 0;
  const undelivered = deliveryOk === false;
  const abnormal = isAbnormalReport(data, deliveryOk);
  const dims = Object.keys(data.metrics);
  // The anomalous dimension leads; everything else collapses to "+N".
  const headDim = dims.includes("anomalies_found") && hasAnomalies ? "anomalies_found" : (dims[0] ?? null);
  const rest = Math.max(0, dims.length - 1);

  return (
    <div
      className={`my-0.5 rounded-md border px-2 py-1 text-xs ${
        abnormal
          ? "border-warning/50 bg-warning/5"
          : "border-transparent hover:border-border/60 hover:bg-muted/30"
      }`}
      data-testid={`zy-run-${seq}`}
      data-abnormal={abnormal ? "true" : "false"}
    >
      <Button variant="bare"
        type="button"
        className="flex w-full items-center gap-2 text-left"
        onClick={onToggle}
        aria-expanded={expanded}
        data-testid={`zy-run-toggle-${seq}`}
      >
        <time className="shrink-0 tabular-nums text-muted-foreground/60" dateTime={new Date(createdAt).toISOString()}>
          {clockOf(createdAt)}
        </time>
        <span className="shrink-0 font-medium">{data.memberTitle || t("zhiyu.room.runUnknownPost")}</span>
        {headDim ? (
          <span className="shrink-0 text-muted-foreground">
            {headDim}
            {data.metrics[headDim] ? ` ${data.metrics[headDim]}` : ""}
          </span>
        ) : null}
        {rest > 0 ? (
          <span className="shrink-0 text-muted-foreground/60">{t("zhiyu.room.runMoreDims", { n: rest })}</span>
        ) : null}
        {abnormal ? (
          <span
            className={`ml-auto inline-flex h-7 shrink-0 items-center rounded px-1.5 text-xs ${
              undelivered && !hasAnomalies ? "bg-destructive/10 text-destructive" : "bg-warning/15 text-warning"
            }`}
            data-testid={`zy-run-badge-${seq}`}
          >
            {undelivered && !hasAnomalies
              ? t("zhiyu.room.runUndelivered")
              : t("zhiyu.room.runAnomalies", { n: anomalyCount })}
          </span>
        ) : null}
      </Button>
      {expanded ? (
        <div className="mt-1 space-y-1 border-t border-border/50 pt-1 text-muted-foreground">
          {dims.length ? (
            <dl className="flex flex-wrap gap-x-3 gap-y-0.5">
              {dims.map((k) => (
                <div key={k} className="flex gap-1">
                  <dt className="opacity-60">{k}</dt>
                  <dd className="tabular-nums">{data.metrics[k]}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          {data.blockers.length ? (
            <ul className="list-disc pl-4" data-testid={`zy-run-blockers-${seq}`}>
              {data.blockers.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          ) : null}
          {data.summary ? <p className="whitespace-pre-wrap break-words">{data.summary}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
