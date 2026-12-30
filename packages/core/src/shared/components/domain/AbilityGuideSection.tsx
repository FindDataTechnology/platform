// 能力导览（AbilityGuideSection）——入口页对外的「能力是什么、由什么承载」首章。
//
// 线上（facet.finddatatech.cloud）之前只把「素材/市场」当叙事主角：访客看不到
// 能力（Ability）是什么、也点不进任何一条能力解释。这一节把新口径放到公开面
// 首屏：领域方案 → 能力 Ability → 实现形式（技能 / 工具包 / 界面出口 / 动作），
// 并直接给三条可点的示例能力（点进解释页）。
//
// 高度有界（facet-platform 入口页约束）：固定三张层卡 + 固定三条示例；取数失败
// 时数字显示占位「—」、示例卡退回两句静态说明，不出现空白块也不撑高页面。
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { catalogAbilities, hydrateDomainAbilities, type DomainAbilityEntry, type DomainPayload } from "../../lib/domainsRender";
import { localizeAbilityDescription, localizeAbilityLabel } from "../../lib/localizedContent";
import { abilityFormGroups, type AbilityFormKind } from "../../lib/ability-forms";

const EXAMPLE_COUNT = 3;

export function AbilityGuideSection({ surface = "facet" }: { surface?: "facet" | "app" }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "zh-CN";
  const [data, setData] = useState<DomainPayload | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch("/domains.json")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((raw) => {
        if (alive) setData(hydrateDomainAbilities(raw as DomainPayload));
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const all = useMemo(() => catalogAbilities(data?.domains), [data]);
  const stats = useMemo(() => {
    const skills = new Set<string>();
    const toolkits = new Set<string>();
    let withInterface = 0;
    for (const a of all) {
      for (const s of a.skills ?? []) skills.add(s);
      for (const s of a.toolkits ?? []) toolkits.add(s);
      if (abilityFormGroups(a).some((g) => g.kind === "interface")) withInterface += 1;
    }
    return { domains: data?.domains?.length ?? 0, abilities: all.length, skills: skills.size, toolkits: toolkits.size, withInterface };
  }, [all, data]);

  // 示例能力：优先挑「形式齐全」的（有界面出口 + 有技能），让解释页一打开就有东西可看；
  // 同分保持目录原序，不随渲染抖动。
  const examples = useMemo<DomainAbilityEntry[]>(() => {
    const rich = (a: DomainAbilityEntry) => {
      const kinds = new Set(abilityFormGroups(a).map((g) => g.kind));
      return (kinds.has("interface") ? 2 : 0) + (kinds.has("skill") ? 2 : 0) + (kinds.has("toolkit") ? 1 : 0);
    };
    return [...all].sort((a, b) => rich(b) - rich(a)).slice(0, EXAMPLE_COUNT);
  }, [all]);

  const abilityHref = (id: string) =>
    surface === "facet" ? `#/abilities/${encodeURIComponent(id)}` : `/abilities/${encodeURIComponent(id)}`;
  const catalogHref = surface === "facet" ? "#/abilities" : "/abilities";
  const boardHref = surface === "facet" ? "#/abilities/board" : "/abilities/board";
  const domainsHref = surface === "facet" ? "#/domains" : "/domains";

  const formKindLabel: Record<AbilityFormKind, string> = {
    skill: t("domainsPage.abilityCatalog.forms.skill"),
    toolkit: t("domainsPage.abilityCatalog.forms.toolkit"),
    interface: t("domainsPage.abilityCatalog.forms.interface"),
    action: t("domainsPage.abilityCatalog.forms.action"),
  };
  const formsSummary = (a: DomainAbilityEntry) =>
    abilityFormGroups(a, locale)
      .map((g) => `${formKindLabel[g.kind]} ×${g.items.length}`)
      .join(" · ");
  const num = (n: number) => (data ? String(n) : "—");

  const layers = [
    {
      key: "domains",
      title: t("entryPlaza.abilityGuide.layers.domains.title"),
      body: t("entryPlaza.abilityGuide.layers.domains.body"),
      count: num(stats.domains),
      unit: t("entryPlaza.abilityGuide.layers.domains.unit"),
      href: domainsHref,
      cta: t("entryPlaza.abilityGuide.layers.domains.cta"),
    },
    {
      key: "abilities",
      title: t("entryPlaza.abilityGuide.layers.abilities.title"),
      body: t("entryPlaza.abilityGuide.layers.abilities.body"),
      count: num(stats.abilities),
      unit: t("entryPlaza.abilityGuide.layers.abilities.unit"),
      href: catalogHref,
      cta: t("entryPlaza.abilityGuide.layers.abilities.cta"),
    },
    {
      key: "forms",
      title: t("entryPlaza.abilityGuide.layers.forms.title"),
      body: t("entryPlaza.abilityGuide.layers.forms.body"),
      count: num(stats.skills + stats.toolkits),
      unit: t("entryPlaza.abilityGuide.layers.forms.unit"),
      href: catalogHref,
      cta: t("entryPlaza.abilityGuide.layers.forms.cta"),
    },
  ];

  return (
    <section className="rounded-lg border border-border p-6" data-testid="entry-ability-guide">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="font-mono text-[0.66rem] uppercase tracking-[0.12em] text-muted-foreground">
            {t("entryPlaza.abilityGuide.eyebrow")}
          </p>
          <h2 className="mt-1 text-lg font-semibold" data-testid="entry-ability-guide-title">
            {t("entryPlaza.abilityGuide.title")}
          </h2>
        </div>
        <a href={boardHref} className="text-xs text-primary no-underline hover:underline" data-testid="entry-ability-guide-board">
          {t("entryPlaza.abilityGuide.boardLink")} →
        </a>
      </div>
      <p className="mt-2 max-w-3xl text-sm leading-relaxed text-muted-foreground">{t("entryPlaza.abilityGuide.lead")}</p>

      {/* 三层：领域方案 → 能力 Ability → 实现形式（形式可替换，能力不随形式改变）。 */}
      <ol className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3" data-testid="entry-ability-guide-layers">
        {layers.map((layer, i) => (
          <li key={layer.key} className="rounded-md border border-border/60 bg-muted/30 px-4 py-3" data-testid={`entry-ability-guide-layer-${layer.key}`}>
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-[0.66rem] text-muted-foreground">{i + 1}</span>
              <span className="text-sm font-medium text-foreground">{layer.title}</span>
              <span className="ml-auto font-mono text-base font-semibold text-primary">{layer.count}</span>
              <span className="text-[0.68rem] text-muted-foreground">{layer.unit}</span>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{layer.body}</p>
            <a href={layer.href} className="mt-2 inline-flex min-h-7 items-center text-xs underline underline-offset-2 hover:text-primary">
              {layer.cta} →
            </a>
          </li>
        ))}
      </ol>

      <p className="mt-3 text-[0.72rem] text-muted-foreground" data-testid="entry-ability-guide-forms-note">
        {t("entryPlaza.abilityGuide.formsNote", {
          skills: num(stats.skills),
          toolkits: num(stats.toolkits),
          withInterface: num(stats.withInterface),
        })}
      </p>

      {/* 三条示例能力：直接点进解释页（做什么 / 形式 / 谁提供 / 多语言）。 */}
      <div className="mt-5 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-foreground">{t("entryPlaza.abilityGuide.examplesTitle")}</h3>
        <span className="text-[0.72rem] text-muted-foreground">{t("entryPlaza.abilityGuide.localesNote")}</span>
      </div>
      {examples.length > 0 ? (
        <ul className="mt-2 grid grid-cols-1 gap-3 md:grid-cols-3" data-testid="entry-ability-guide-examples">
          {examples.map((a) => (
            <li key={a.id} className="flex flex-col rounded-md border border-border px-4 py-3">
              <a href={abilityHref(a.id)} className="text-sm font-semibold text-foreground no-underline hover:text-primary" data-testid="entry-ability-guide-example">
                {localizeAbilityLabel(a, locale)}
              </a>
              <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{localizeAbilityDescription(a, locale)}</p>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-[0.66rem] text-muted-foreground">{formsSummary(a)}</span>
                <a href={abilityHref(a.id)} className="text-xs text-primary no-underline hover:underline">
                  {t("domainsPage.abilityCatalog.explainLink")} →
                </a>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-xs text-muted-foreground" data-testid="entry-ability-guide-examples-empty">
          {failed ? t("entryPlaza.abilityGuide.examplesUnavailable") : t("entryPlaza.abilityGuide.examplesLoading")}
        </p>
      )}
    </section>
  );
}
