// 功能集（pack）页的「提供哪些能力」——把 pack 侧也翻到 ability 视角。
//
// 之前 pack 详情只看到技能 / MCP / 看板这些**实现形式**：读者看不出这个包
// 兑现的是哪几项能力，也点不进能力解释页。这里按目录里的 packId 归属反查
// 同一份 static ability catalog（与 #/abilities 同源），每条链到解释页；
// 能力在前，形式收成右侧的计数。没有归属能力的包不渲染空章节。
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { catalogAbilities, type DomainAbilityEntry, type DomainPayload } from "../../lib/domainsRender";
import { localizeAbilityDescription, localizeAbilityLabel } from "../../lib/localizedContent";
import { abilitiesForPack, abilityFormGroups, type AbilityFormKind } from "../../lib/ability-forms";
import { loadDomainCatalog } from "../../lib/domains-catalog-cache";

export function PackAbilitiesSection({
  packId,
  surface = "app",
  onLoaded,
}: {
  packId: string | null | undefined;
  surface?: "app" | "facet";
  /** 加载完成（或失败）时回报条数：详情页据此决定左侧章节导航是否出现本段。 */
  onLoaded?: (count: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "zh-CN";
  const [data, setData] = useState<DomainPayload | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    setData(null);
    setFailed(false);
    loadDomainCatalog().then((d) => {
      if (!alive) return;
      if (d) setData(d);
      else setFailed(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  const all = useMemo(() => catalogAbilities(data?.domains), [data]);
  const abilities = useMemo(() => abilitiesForPack(all, packId), [all, packId]);

  useEffect(() => {
    if (data || failed) onLoaded?.(abilities.length);
  }, [abilities.length, data, failed, onLoaded]);

  if (failed || !data || !abilities.length) return null;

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
  const abilityHref = (id: string) =>
    surface === "facet" ? `#/abilities/${encodeURIComponent(id)}` : `/abilities/${encodeURIComponent(id)}`;

  return (
    <section data-section="abilities" className="mt-8" data-testid="pack-abilities">
      <h2 className="mb-1 text-lg font-semibold">{t("packPage.sections.abilities")}</h2>
      <p className="mb-3 max-w-3xl text-xs text-muted-foreground" data-testid="pack-abilities-lead">
        {t("packPage.abilities.lead", { count: abilities.length })}
      </p>
      <ul className="grid gap-2 sm:grid-cols-2">
        {abilities.map((a) => (
          <li key={a.id} className="rounded-lg border border-border p-3" data-testid={`pack-ability-${a.id}`}>
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <a href={abilityHref(a.id)} className="text-sm font-semibold text-primary no-underline hover:underline" data-testid={`pack-ability-link-${a.id}`}>
                {localizeAbilityLabel(a, locale)}
              </a>
              <span className="ml-auto font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">{formsSummary(a)}</span>
            </div>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">{localizeAbilityDescription(a, locale)}</p>
            <a
              href={abilityHref(a.id)}
              data-testid={`pack-ability-explain-${a.id}`}
              className="mt-1 inline-flex min-h-11 items-center text-xs text-primary no-underline hover:underline md:min-h-0"
            >
              {t("domainsPage.abilityCatalog.explainLink")} →
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
