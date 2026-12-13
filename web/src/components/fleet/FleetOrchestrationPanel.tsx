// FleetOrchestrationPanel — 协作节的编排读面 (openspec:
// team-cockpit-information-architecture)
//
// 声明的编导边按类型列出，供主人看见自己声明的形状；未声明时说明「未声明
// 编排」而不是画空表。设计模式（拖边）的入口在这里，控件在画布上方渲染
// ——编辑动作不藏进 320px 宽的小栏里。
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";

// Six kinds, one tone each — same discipline as the cockpit's old inline list:
// colour only marks the two kinds that map onto the lifecycle.
const EDGE_STYLES: Record<string, string> = {
  trigger: "bg-muted text-muted-foreground",
  report: "bg-success/15 text-success",
  dispatch: "bg-primary/15 text-primary",
  handoff: "bg-status-waiting/15 text-status-waiting",
  fanout: "bg-muted text-muted-foreground",
  event: "bg-muted text-muted-foreground",
};

export interface OrchestrationView {
  mode: string | null;
  constraints: { maxChainDepth?: number; budgetPerEdgeMin?: number } | null;
  edges: Array<{
    kind: string;
    from?: string;
    to?: string;
    targets?: string[];
    aggregate?: { kind: string; judge?: string };
    cron?: string;
    implicit?: boolean;
  }>;
}

export function FleetOrchestrationPanel({
  orchestration,
  members,
  canDesign,
  onEnterDesign,
}: {
  orchestration: OrchestrationView;
  members: { id: string; title: string }[];
  canDesign: boolean;
  onEnterDesign: () => void;
}) {
  const { t } = useTranslation();
  const name = (id?: string) => members.find((m) => m.id === id)?.title ?? id ?? "?";
  const implicitDispatch = orchestration.edges.filter((e) => e.kind === "dispatch" && e.implicit);
  const visible = orchestration.edges.filter((e) => !(e.kind === "dispatch" && e.implicit));

  return (
    <div className="flex flex-col gap-1.5 text-xs" data-testid="fleet-orchestration">
      <div className="flex flex-wrap items-center gap-2">
        {orchestration.mode ? (
          <span className="rounded-full bg-muted px-2 py-0.5 text-muted-foreground">{t(`fleets.orch.mode.${orchestration.mode}`)}</span>
        ) : null}
        {orchestration.constraints?.maxChainDepth ? (
          <span className="text-muted-foreground">
            {t("fleets.orch.chainDepth")}: {orchestration.constraints.maxChainDepth}
          </span>
        ) : null}
        {orchestration.constraints?.budgetPerEdgeMin ? (
          <span className="text-muted-foreground">
            {t("fleets.orch.budget")}: {orchestration.constraints.budgetPerEdgeMin}min
          </span>
        ) : null}
        {canDesign ? (
          <Button size="sm" variant="outline" className="ml-auto" data-testid="design-toggle" onClick={onEnterDesign}>
            {t("fleets.design.enter")}
          </Button>
        ) : null}
      </div>
      {implicitDispatch.length > 0 ? (
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-primary/15 px-2 py-0.5 text-primary">{t("fleets.orch.edge.dispatch")}</span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {t("fleets.orch.implicitAll", { pairs: implicitDispatch.length })}
          </span>
        </div>
      ) : null}
      {visible.length === 0 ? (
        <p className="text-muted-foreground" data-testid="fleet-orchestration-empty">
          {t("fleets.rail.noOrchestration")}
        </p>
      ) : (
        visible.map((e) => {
          const badge = EDGE_STYLES[e.kind] ?? "bg-muted text-muted-foreground";
          let desc = "";
          if (e.kind === "trigger") desc = `${e.cron ?? t("fleets.orch.cron")} → ${name(e.to)}`;
          else if (e.kind === "report") desc = `${name(e.from)} ↑ ${t("fleets.orch.phrase.report")}`;
          else if (e.kind === "dispatch") desc = `${name(e.from)} → ${name(e.to)} · ${t("fleets.orch.phrase.dispatch")}`;
          else if (e.kind === "handoff") desc = `${name(e.from)} → ${name(e.to)} · ${t("fleets.orch.phrase.handoff")}`;
          else if (e.kind === "fanout")
            desc = `${name(e.from)} ⇒ ${(e.targets ?? []).map(name).join(", ")} · ${
              e.aggregate?.kind === "judge"
                ? `${t("fleets.orch.phrase.judge")}: ${name(e.aggregate.judge)}`
                : `${t("fleets.orch.phrase.aggregate")}: ${e.aggregate?.kind ?? "all"}`
            }`;
          else if (e.kind === "event") desc = `${e.from ?? "?"} → ${name(e.to)} · ${t("fleets.orch.phrase.event")}`;
          return (
            <div key={`${e.kind}-${e.from ?? "*"}-${e.to}`} className="flex items-center gap-2">
              <span className={`rounded-full px-2 py-0.5 ${badge}`}>{t(`fleets.orch.edge.${e.kind}`)}</span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">{desc}</span>
              {e.implicit ? (
                <span className="rounded-full bg-muted px-1.5 py-px text-[10px] text-muted-foreground">
                  {t("fleets.orch.implicit")}
                </span>
              ) : null}
            </div>
          );
        })
      )}
    </div>
  );
}
