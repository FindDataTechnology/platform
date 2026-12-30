// TeamProfileRail — 团队档案右栏 (openspec: team-cockpit-information-architecture)
//
// 三个固定小节 —— 结构 / 协作 / 共有资源 —— 加一节「表现」。壳只负责：
// 位置（宽屏右栏、窄屏抽屉）、折叠、以及**每节独立错误边界**：某一节渲染
// 抛错只塌掉该节，画布与其他节照常。各节内容由驾驶舱注入——它们各自的
// 取数与降级纪律留在原组件里，这里不重造第二套。
//
// 窄屏收起时内容保持挂载（CSS 隐藏而非卸载），所以展开后没有重新加载骨架。
import { Component, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";

class SectionBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export type RailSectionId = "structure" | "collab" | "resources" | "showcase";

export function TeamProfileRail({ sections }: { sections: Record<RailSectionId, ReactNode> }) {
  const { t } = useTranslation();
  const [narrowOpen, setNarrowOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<RailSectionId>>(() => new Set());

  const toggle = (id: RailSectionId) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const order: RailSectionId[] = ["structure", "collab", "resources", "showcase"];

  return (
    <>
      <Button variant="bare"
        type="button"
        className={`order-1 mb-2 inline-flex h-8 w-full items-center justify-center rounded-md border border-border px-3 text-xs xl:hidden`}
        data-testid="team-profile-rail-open"
        onClick={() => setNarrowOpen(true)}
      >
        {t("fleets.rail.title")}
      </Button>
      <aside
        data-testid="team-profile-rail"
        className={`${narrowOpen ? "fixed inset-y-0 right-0 z-40 flex w-[calc(100vw-8px)] max-w-full flex-col overflow-y-auto overflow-x-hidden border-l border-border bg-background p-3 shadow-xl" : "hidden"} order-3 shrink-0 xl:static xl:order-2 xl:flex xl:max-h-full xl:w-[320px] xl:flex-col xl:overflow-y-auto xl:overflow-x-hidden xl:border-l xl:border-border xl:p-3 xl:shadow-none`}
      >
        <div className="mb-2 flex items-center justify-between">
          <span className="text-sm font-semibold">{t("fleets.rail.title")}</span>
          <Button variant="bare"
            type="button"
            className="inline-flex h-7 items-center rounded-md border border-border px-2 text-xs xl:hidden"
            data-testid="team-profile-rail-close"
            onClick={() => setNarrowOpen(false)}
          >
            {t("common.close")}
          </Button>
        </div>
        {order.map((id) => {
          const isCollapsed = collapsed.has(id);
          return (
            <section
              key={id}
              className="mb-3 border-t border-border pt-2 first:border-t-0"
              data-testid={`team-profile-section-${id}`}
            >
              <Button variant="bare"
                type="button"
                className="flex w-full items-center justify-between text-left text-xs font-medium text-muted-foreground"
                aria-expanded={!isCollapsed}
                data-testid={`team-profile-section-toggle-${id}`}
                onClick={() => toggle(id)}
              >
                <span>{t(`fleets.rail.${id}`)}</span>
                <span aria-hidden="true">{isCollapsed ? "+" : "−"}</span>
              </Button>
              {!isCollapsed ? (
                <div className="mt-2 min-w-0 space-y-2" data-testid={`team-profile-section-body-${id}`}>
                  <SectionBoundary
                    fallback={
                      <p className="text-xs text-destructive" data-testid={`team-profile-section-error-${id}`}>
                        {t("fleets.rail.sectionFailed")}
                      </p>
                    }
                  >
                    {sections[id]}
                  </SectionBoundary>
                </div>
              ) : null}
            </section>
          );
        })}
      </aside>
    </>
  );
}
