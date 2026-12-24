// FleetStructureTree — 结构节的岗位树 (openspec: team-cockpit-information-architecture)
//
// 从驾驶舱搬出的既有组织树，testid 与呈现逐字保留。它仍是「结构视图」的
// 降级读法：画布在时是主线，画布不可用（无编排声明）时这棵树就是可读面。
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";

export interface StructureMember {
  id: string;
  title: string;
  target: { kind: string; label: string };
  status: "on_duty" | "paused" | "missing" | "vacant" | "passive" | "failing";
  statusReason: string;
  evidence: { lastRunAt: string | null; staleWindowMs: number | null };
  effectiveModel: string | null;
  modelNotice: string | null;
  cadence: { cron: string } | null;
  lastTurn: { status: string; errorKind: string | null; error: string | null; sessionId: string | null } | null;
  consecutiveFailures: number;
  // Failure diagnosis (fleet-failure-actionable): server-read reason + action.
  diagnosis?: { covered: boolean; kind: string | null; action: { op: string; hint: string } | null } | null;
  lastErrorKind?: string | null;
  skippedRounds: number;
  latestReport: {
    summary: string;
    source: "self" | "derived";
    slots: { key: string; label: string; value: string | number; unit: string | null; trend: { direction: string; deltaValue: number | null } | null; note: string | null }[];
  } | null;
}

const STATUS_STYLES: Record<StructureMember["status"], string> = {
  on_duty: "bg-success/15 text-success",
  paused: "bg-muted text-muted-foreground",
  missing: "bg-warning/15 text-warning",
  vacant: "bg-destructive/15 text-destructive",
  passive: "bg-muted text-muted-foreground",
  failing: "bg-destructive/15 text-destructive",
};

function fmtTime(v: string | null, locale: string): string {
  if (!v) return "—";
  const ms = Date.parse(v);
  if (!Number.isFinite(ms)) return "—";
  return new Date(ms).toLocaleString(locale, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function cadenceText(t: (k: string, opts?: Record<string, unknown>) => string, cron: string): string {
  const m = cron.match(/^(\d+) (\d+) \* \* \*$/);
  if (m) return t("fleets.cadence.daily", { hour: m[2], minute: m[1] });
  const h = cron.match(/^(\d+) \* \* \* \*$/);
  if (h) return t("fleets.cadence.hourly", { minute: h[1] });
  return cron;
}

export function FleetStructureTree({
  tree,
  fleetState,
  onInspect,
  onDiagnose,
  onMemory,
  onReport,
  onOpenSession,
}: {
  tree: { member: StructureMember; depth: number }[];
  fleetState: string;
  onInspect: (m: StructureMember) => void;
  /** Open the inspector at its diagnosis (turns) tab. */
  onDiagnose?: (m: StructureMember) => void;
  onMemory: (m: StructureMember) => void;
  onReport: (m: StructureMember) => void;
  onOpenSession: (sessionId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;

  return (
    <div className="flex flex-col gap-2" data-testid="fleets-tree">
      {tree.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("fleets.tree.empty")}</p>
      ) : (
        tree.map(({ member, depth }) => (
          <div
            key={member.id}
            data-testid={`member-card-${member.id}`}
            className="rounded-md border border-border bg-card p-3"
            style={{ marginLeft: depth * 20 }}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_STYLES[member.status]}`}
                data-testid={`member-status-${member.id}`}
                title={`${member.statusReason} · ${t("fleets.evidence.lastRun")}: ${fmtTime(member.evidence.lastRunAt, locale)} · ${t("fleets.evidence.staleWindow")}: ${Math.round((member.evidence.staleWindowMs ?? 0) / 3_600_000)}h`}
              >
                {t(`fleets.status.${member.status}`)}
              </span>
              <span className="text-sm font-medium">{member.title}</span>
              <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                {t(`fleets.kind.${member.target.kind}`)}
              </span>
              <span className="text-sm text-muted-foreground" data-testid={`member-target-${member.id}`}>
                {member.target.label}
              </span>
              {member.target.kind === "persona" && member.effectiveModel ? (
                <span
                  className={`rounded-full px-2 py-0.5 text-xs ${
                    member.modelNotice ? "bg-status-waiting/15 text-status-waiting" : "bg-muted text-muted-foreground"
                  }`}
                  data-testid={`member-model-${member.id}`}
                  title={member.modelNotice ?? `${t("fleets.member.model")}: ${member.effectiveModel}`}
                >
                  {member.modelNotice ? `${t("fleets.member.modelFallback")} · ` : ""}
                  {member.effectiveModel}
                </span>
              ) : null}
              <span className="text-xs text-muted-foreground">
                {member.cadence ? cadenceText(t, member.cadence.cron) : <span title={t("fleets.hints.passive")}>{t("fleets.member.passive")}</span>}
              </span>
              {member.lastTurn && member.lastTurn.status === "skipped" ? (
                <span
                  className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground"
                  data-testid={`member-turn-skipped-${member.id}`}
                  title={member.lastTurn.error ?? undefined}
                >
                  {t("fleets.turn.skipped")}
                  {member.lastTurn.errorKind ? ` · ${member.lastTurn.errorKind}` : ""}
                  {(member.skippedRounds ?? 0) > 0 ? ` ×${member.skippedRounds}` : ""}
                </span>
              ) : null}
              {member.lastTurn && member.lastTurn.status !== "ok" && member.lastTurn.status !== "skipped" ? (
                <>
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                      member.lastTurn.status === "interrupted" ? "bg-warning/15 text-warning" : "bg-destructive/15 text-destructive"
                    }`}
                    data-testid={`member-turn-${member.id}`}
                    title={member.lastTurn.error ?? undefined}
                  >
                    {member.lastTurn.status === "interrupted" ? t("fleets.turn.interrupted") : t("fleets.turn.failed")}
                    {member.lastTurn.errorKind ? ` · ${member.lastTurn.errorKind}` : ""}
                  </span>
                  {member.lastTurn.sessionId ? (
                    <Button variant="bare"
                      type="button"
                      className="rounded-sm border border-border px-1.5 py-px text-xs hover:bg-muted"
                      onClick={() => onOpenSession(member.lastTurn!.sessionId!)}
                    >
                      {t("fleets.report.openSession")}
                    </Button>
                  ) : null}
                </>
              ) : null}
              {(member.consecutiveFailures ?? 0) >= 3 ? (
                <span
                  className="rounded-full bg-destructive/15 px-2 py-0.5 text-xs font-semibold text-destructive"
                  data-testid={`member-consecutive-${member.id}`}
                >
                  {t("fleets.turn.consecutive")} ×{member.consecutiveFailures}
                </span>
              ) : null}
              {member.status === "passive" && !member.lastTurn ? (
                <span className="text-xs text-muted-foreground" data-testid={`member-never-run-${member.id}`}>
                  {t("fleets.turn.neverRun")}
                </span>
              ) : null}
              {member.latestReport?.source === "derived" ? (
                <span
                  className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground"
                  data-testid={`member-derived-badge-${member.id}`}
                >
                  {t("fleets.report.derivedBadge")}
                </span>
              ) : null}
              <Button variant="bare"
                type="button"
                className="ml-auto rounded-md border border-border px-2 py-0.5 text-xs hover:bg-muted"
                data-testid={`member-memory-drawer-${member.id}`}
                onClick={() => onMemory(member)}
                title={t("memory.deployer.openHint")}
              >
                {t("memory.deployer.open")}
              </Button>
              <Button variant="bare"
                type="button"
                className="rounded-md border border-border px-2 py-0.5 text-xs hover:bg-muted"
                data-testid={`member-report-drawer-${member.id}`}
                onClick={() => onReport(member)}
              >
                {t("fleets.report.drawerOpen")}
              </Button>
            </div>
            {member.latestReport && member.latestReport.slots.length > 0 ? (
              <div className="mt-2 flex flex-wrap gap-2" data-testid={`member-kpi-${member.id}`}>
                {member.latestReport.slots.map((slot) => (
                  <span
                    key={slot.key}
                    className="inline-flex h-7 items-center gap-1 rounded-md bg-muted px-2 text-xs"
                    data-testid={`kpi-slot-${member.id}-${slot.key}`}
                    title={slot.note ? `${t("fleets.report.note")}: ${slot.note}` : undefined}
                  >
                    <span className="text-muted-foreground">{slot.label}</span>
                    <span className="font-medium">{String(slot.value)}{slot.unit || ""}</span>
                    {slot.trend ? (
                      <span
                        className={
                          slot.trend.direction === "up" ? "text-success" : slot.trend.direction === "down" ? "text-destructive" : "text-muted-foreground"
                        }
                      >
                        {slot.trend.direction === "up" ? "↑" : slot.trend.direction === "down" ? "↓" : slot.trend.direction === "changed" ? "±" : "→"}
                        {slot.trend.deltaValue != null && slot.trend.direction !== "flat"
                          ? `${slot.trend.deltaValue > 0 ? "+" : ""}${slot.trend.deltaValue}`
                          : ""}
                      </span>
                    ) : null}
                  </span>
                ))}
              </div>
            ) : null}
            {member.latestReport ? (
              <p className="mt-1 line-clamp-1 text-xs text-muted-foreground" data-testid={`member-summary-${member.id}`}>
                {member.latestReport.summary}
              </p>
            ) : null}
            {(member.status === "failing" || member.lastTurn?.status === "failed") ? (
              <div className="mt-1 text-xs" data-testid={`member-diagnosis-${member.id}`}>
                {member.diagnosis?.covered && member.diagnosis.kind ? (
                  <>
                    <span className="text-destructive">{t(`fleets.diagnosis.${member.diagnosis.kind}`)}</span>
                    {member.diagnosis.action ? (
                      <span className="ml-1 text-muted-foreground">{t(`fleets.diagnosis.action.${member.diagnosis.action.op}`)}</span>
                    ) : null}
                  </>
                ) : (
                  <span className="text-destructive">{member.lastErrorKind ?? t("fleets.diagnosis.uncovered")}</span>
                )}
              </div>
            ) : null}
            <div className="mt-2 flex flex-wrap gap-2 text-xs">
              {onDiagnose && member.diagnosis?.covered ? (
                <Button variant="outline" size="sm" data-testid={`member-diagnose-${member.id}`} onClick={() => onDiagnose(member)}>
                  {t("fleets.diagnosis.open")}
                </Button>
              ) : null}
              {fleetState !== "archived" ? (
                <Button variant="outline" size="sm" data-testid={`member-inspect-${member.id}`} onClick={() => onInspect(member)}>
                  {t("fleets.inspector.open")}
                </Button>
              ) : null}
            </div>
          </div>
        ))
      )}
    </div>
  );
}
