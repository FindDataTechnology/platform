// Ability explain — 一项能力自己的页面：它做什么、由什么形式承载、谁提供、
// 以及界面语言里哪几种有它自己的解释。
//
// 这是「Ability 与实现形式解耦」在读面上的落点：标题、解释、提供方在前；
// 形式（skills / toolkits / 界面出口 / 动作）收在「由什么形式承载」里，
// 并明说要表达的是「载体可替换，能力不随形式改变」。
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  catalogAbilities,
  hydrateDomainAbilities,
  packHref,
  type DomainAbilityEntry,
  type DomainPayload,
} from "../../lib/domainsRender";
import {
  abilityHasOwnExplanation,
  localizeAbilityDescription,
  localizeAbilityExplain,
  localizeAbilityLabel,
  localizeDomainLabel,
  localizeLineLabel,
  localizePackLabel,
} from "../../lib/localizedContent";
import { abilityFormGroups, abilityInterfaceOf, localizeWidgetTitle, type AbilityFormKind } from "../../lib/ability-forms";
import { LOCALE_DISPLAY_NAMES, SUPPORTED_LOCALES } from "../../i18n/config";
import { SurfaceState } from "@platform/core/shared/components/states/SurfaceState";
import { useChatStore } from "@platform/core/store/chat-store";

export type AbilityUseTarget = "chat";

/** 看板条目（/api/dashboards 的最小读面形状）：只取「哪个看板由这个包声明」。 */
type BoardRow = { key: string; title?: string; packId?: string | null; href?: string | null };

function Section({ title, hint, children, testId }: { title: string; hint?: string; children: ReactNode; testId?: string }) {
  return (
    <section className="space-y-2" data-testid={testId}>
      <div>
        <h2 className="text-base font-semibold tracking-tight text-foreground">{title}</h2>
        {hint ? <p className="mt-0.5 max-w-3xl text-xs text-muted-foreground">{hint}</p> : null}
      </div>
      {children}
    </section>
  );
}

export function AbilityDetailView({
  surface,
  abilityId,
  backHref,
  openChat,
}: {
  surface: "app" | "facet";
  abilityId: string;
  backHref: string;
  /** 对话门由 host 决定：facet 写 hash，壹座交给 router（软跳转，不整页刷新）。 */
  openChat?: (target: AbilityUseTarget) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "zh-CN";
  const [data, setData] = useState<DomainPayload | null>(null);
  const [err, setErr] = useState(false);
  const [previewLocale, setPreviewLocale] = useState<string | null>(null);
  // 看板是「用它做什么」的落地读面：/api/dashboards 只读，失败就少这一节，
  // 不影响能力页本身（能力页的数据底盘是 /domains.json）。
  const [boards, setBoards] = useState<BoardRow[] | null>(null);

  useEffect(() => {
    let alive = true;
    fetch("/domains.json")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => {
        if (alive) setData(hydrateDomainAbilities(d as DomainPayload));
      })
      .catch(() => {
        if (alive) setErr(true);
      });
    fetch("/api/dashboards", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => {
        if (alive) setBoards(Array.isArray(d?.dashboards) ? d.dashboards : []);
      })
      .catch(() => {
        if (alive) setBoards([]);
      });
    return () => {
      alive = false;
    };
  }, []);

  const all = useMemo(() => catalogAbilities(data?.domains), [data]);
  const ability: DomainAbilityEntry | undefined = useMemo(() => {
    const wanted = String(abilityId ?? "").trim().toLowerCase();
    return all.find((a) => a.id.toLowerCase() === wanted);
  }, [all, abilityId]);

  const formKindLabel: Record<AbilityFormKind, string> = {
    skill: t("domainsPage.abilityCatalog.forms.skill"),
    toolkit: t("domainsPage.abilityCatalog.forms.toolkit"),
    interface: t("domainsPage.abilityCatalog.forms.interface"),
    action: t("domainsPage.abilityCatalog.forms.action"),
  };
  const domainHref = (id: string) =>
    surface === "facet" ? `#/domains/${encodeURIComponent(id)}` : `/domains/${encodeURIComponent(id)}`;
  const abilityHref = (id: string) =>
    surface === "facet" ? `#/abilities/${encodeURIComponent(id)}` : `/abilities/${encodeURIComponent(id)}`;

  if (err) {
    return (
      <div data-page-state={err || !ability ? "error" : data ? "ready" : "loading"}>
        <SurfaceState
        status="error"
        title={t("domainsPage.abilityCatalog.detail.errorLoad")}
        onRetry={() => window.location.reload()}
        retryLabel={t("domainsPage.abilityCatalog.detail.retry")}
          testId="ability-detail-error"
        />
      </div>
    );
  }
  if (!data) {
    return (
      <div data-page-state={err || !ability ? "error" : data ? "ready" : "loading"}>
        <SurfaceState
          status="loading"
          title={t("domainsPage.abilityCatalog.detail.loading")}
          loadingType="list"
          testId="ability-detail-loading"
        />
      </div>
    );
  }
  if (!ability) {
    // unknown ≠ empty：目录里没有这条 id（可能已下线或链接拼错），给一条回列表的路。
    return (
      <div data-page-state={err || !ability ? "error" : data ? "ready" : "loading"}>
        <SurfaceState
          status="unknown"
          title={t("domainsPage.abilityCatalog.detail.missing")}
          description={t("domainsPage.abilityCatalog.detail.missingHint")}
          action={{ label: t("domainsPage.abilityCatalog.detail.back"), onClick: () => window.location.assign(backHref) }}
          testId="ability-detail-missing"
        />
      </div>
    );
  }

  const forms = abilityFormGroups(ability, locale);
  // 界面出口下面有专门一节（带 widget 表），形式格里不重复列；只有出口一种
  // 形式时仍在这里列出来，免得读成「没有任何实现形式」。
  const nonInterfaceForms = forms.filter((g) => g.kind !== "interface");
  const formGroups = nonInterfaceForms.length ? nonInterfaceForms : forms;
  const iface = abilityInterfaceOf(ability);
  const siblings = all.filter((a) => a.domainId === ability.domainId && a.id !== ability.id);
  const localeLabel = (code: string) => LOCALE_DISPLAY_NAMES[code] ?? code;
  const coverage = SUPPORTED_LOCALES.map((code) => abilityHasOwnExplanation(ability, code));
  const coveredCount = coverage.filter(Boolean).length;
  const preview = previewLocale ?? locale;
  const previewSupported = SUPPORTED_LOCALES.find((code) => code.toLowerCase() === preview.toLowerCase()) ?? preview;
  const explain = localizeAbilityExplain(ability, locale);
  const previewExplain = localizeAbilityExplain(ability, previewSupported);
  const hasOwn = abilityHasOwnExplanation(ability, previewSupported);
  const fallbackLang = abilityHasOwnExplanation(ability, "en") ? "English" : localeLabel("zh-CN");
  const domainLabel = localizeDomainLabel(
    { label: ability.domainLabel, label_en: ability.domainLabel_en, label_i18n: ability.domainLabel_i18n },
    locale,
  );
  const abilityLabel = localizeAbilityLabel(ability, locale);
  const packLabel = ability.packId ? localizePackLabel(ability, locale) || ability.packId : "";
  // 哪张看板由"提供它的包"声明：看板不归能力所有，所以只认包这一条归属，
  // 不去猜「看板里有没有用到这条能力」——那是看板 spec 自己的事。
  const boardsForAbility = (boards ?? []).filter((b) => ability.packId && b.packId === ability.packId);
  const boardHref = (b: BoardRow) => {
    if (b.href && (b.href.startsWith("#") || b.href.startsWith("/api/"))) return b.href;
    if (surface === "facet") return `#/dashboards/${encodeURIComponent(b.key)}`;
    return `https://facet.finddatatech.cloud/#/dashboards/${encodeURIComponent(b.key)}`;
  };
  // 「用它」不是导流：能力页读懂之后，下一步要么把它要做的事填进对话，要么
  // 去提供它的功能集/它所属的领域。对话门由 host 决定跳法，文本由本页给。
  const usePrompt = t("domainsPage.abilityCatalog.detail.useChatPrompt", {
    label: abilityLabel,
    domain: domainLabel,
    id: ability.id,
  });
  const onUseChat = () => {
    try {
      useChatStore.getState().setComposerDraft(usePrompt);
    } catch {
      /* store 不可用（非聊天宿主）：仍然把人送到对话面 */
    }
    if (openChat) {
      openChat("chat");
      return;
    }
    if (surface === "facet") window.location.hash = "#/chat";
    else window.location.assign("/chat");
  };

  return (
    <div
      className="space-y-8"
      data-testid="ability-detail"
      data-page-state={err || !ability ? "error" : data ? "ready" : "loading"}
    >
      {/* 四类详情页过去各写各的返回路径；这里定死一条同构面包屑：
          目录 → 所属领域 → 这一条。返回键仍是同一个 testid，旧断言不受影响。 */}
      <nav
        aria-label={t("domainsPage.abilityCatalog.detail.crumbsLabel")}
        data-testid="ability-detail-crumbs"
        className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
      >
        <a
          href={backHref}
          className="inline-flex min-h-11 items-center text-muted-foreground no-underline hover:text-primary hover:underline md:min-h-0"
          data-testid="ability-detail-back"
        >
          ← {t("domainsPage.abilityCatalog.detail.back")}
        </a>
        <span aria-hidden="true" className="text-muted-foreground/50">/</span>
        <a
          href={domainHref(ability.domainId)}
          className="no-underline hover:text-primary hover:underline"
          data-testid="ability-detail-crumb-domain"
        >
          {domainLabel}
        </a>
        <span aria-hidden="true" className="text-muted-foreground/50">/</span>
        <span className="truncate text-foreground" data-testid="ability-detail-crumb-self">{abilityLabel}</span>
      </nav>

      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground" data-testid="ability-detail-title">
            {localizeAbilityLabel(ability, locale)}
          </h1>
          <span className="rounded border border-border px-1.5 py-0.5 font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">
            {ability.audience === "self-service" ? t("domainsPage.abilityCatalog.selfService") : t("domainsPage.abilityCatalog.professional")}
          </span>
          <a href={domainHref(ability.domainId)} className="ml-auto text-xs text-muted-foreground no-underline hover:text-primary hover:underline" data-testid="ability-detail-domain-link">
            {domainLabel} →
          </a>
        </div>
        <p className="text-sm text-muted-foreground">
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.72rem]">{ability.id}</code>
        </p>
      </header>

      <Section
        title={t("domainsPage.abilityCatalog.detail.useTitle")}
        hint={t("domainsPage.abilityCatalog.detail.useHint")}
        testId="ability-detail-actions"
      >
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            data-testid="ability-detail-use-chat"
            onClick={onUseChat}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 md:min-h-9"
          >
            {t("domainsPage.abilityCatalog.detail.useChat")}
          </button>
          {ability.packId ? (
            <a
              data-testid="ability-detail-use-pack"
              href={packHref(ability.packId, surface)}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-md border border-border px-3 text-sm text-foreground no-underline hover:border-primary/40 hover:text-primary md:min-h-9"
            >
              {t("domainsPage.abilityCatalog.detail.usePack", { pack: packLabel })}
            </a>
          ) : null}
          <a
            data-testid="ability-detail-use-domain"
            href={domainHref(ability.domainId)}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-md border border-border px-3 text-sm text-foreground no-underline hover:border-primary/40 hover:text-primary md:min-h-9"
          >
            {t("domainsPage.abilityCatalog.detail.useDomain", { domain: domainLabel })}
          </a>
        </div>
      </Section>

      <Section title={t("domainsPage.abilityCatalog.detail.whatTitle")} hint={t("domainsPage.abilityCatalog.detail.whatHint")} testId="ability-detail-what">
        <p className="max-w-3xl text-[0.92rem] leading-7 text-foreground">
          {localizeAbilityDescription(ability, locale) || "—"}
        </p>
      </Section>

      {explain ? (
        <Section
          title={t("domainsPage.abilityCatalog.detail.explainTitle")}
          hint={t("domainsPage.abilityCatalog.detail.explainHint")}
          testId="ability-detail-explain"
        >
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-border p-3" data-testid="ability-detail-explain-when">
              <div className="font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">
                {t("domainsPage.abilityCatalog.detail.explainWhen")}
              </div>
              <p className="mt-1.5 text-[0.86rem] leading-6 text-foreground">{explain.whenToUse || "—"}</p>
            </div>
            <div className="rounded-lg border border-border p-3" data-testid="ability-detail-explain-delivers">
              <div className="font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">
                {t("domainsPage.abilityCatalog.detail.explainDelivers")}
              </div>
              {explain.delivers.length ? (
                <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[0.86rem] leading-6 text-foreground">
                  {explain.delivers.map((d) => (
                    <li key={d}>{d}</li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1.5 text-sm text-muted-foreground">—</p>
              )}
            </div>
            <div className="rounded-lg border border-border p-3" data-testid="ability-detail-explain-boundaries">
              <div className="font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">
                {t("domainsPage.abilityCatalog.detail.explainBoundaries")}
              </div>
              {explain.boundaries.length ? (
                <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[0.86rem] leading-6 text-foreground">
                  {explain.boundaries.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1.5 text-sm text-muted-foreground">—</p>
              )}
            </div>
          </div>
          {!explain.own ? (
            <p className="text-[0.72rem] text-warning" data-testid="ability-detail-explain-fallback">
              {t("domainsPage.abilityCatalog.detail.explainFallback", {
                language: localeLabel(explain.source),
              })}
            </p>
          ) : null}
        </Section>
      ) : null}

      <Section title={t("domainsPage.abilityCatalog.detail.formsTitle")} hint={t("domainsPage.abilityCatalog.detail.formsHint")} testId="ability-detail-forms">
        {formGroups.length ? (
          <ul className="grid gap-2 sm:grid-cols-2" data-testid="ability-detail-form-groups">
            {formGroups.map((group) => (
              <li key={group.kind} className="rounded-lg border border-border p-3" data-testid={`ability-detail-form-${group.kind}`}>
                <div className="flex items-baseline gap-2">
                  <span className="font-mono text-[0.66rem] uppercase tracking-[0.08em] text-muted-foreground">{formKindLabel[group.kind]}</span>
                  <span className="text-xs text-muted-foreground">×{group.items.length}</span>
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {group.items.map((item) => (
                    <span key={item} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.7rem] text-foreground/80">{item}</span>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">{t("domainsPage.abilityCatalog.forms.none")}</p>
        )}
        <p className="text-[0.72rem] text-muted-foreground">{t("domainsPage.abilityCatalog.forms.note")}</p>
      </Section>

      <Section title={t("domainsPage.abilityCatalog.detail.interfaceTitle")} hint={t("domainsPage.abilityCatalog.detail.interfaceHint")} testId="ability-detail-interface">
        {iface.surfaces.length || iface.widgets.length ? (
          <div className="space-y-2">
            {iface.surfaces.length ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {iface.surfaces.map((s) => (
                  <span key={s} className="rounded-full border border-border px-2 py-0.5 font-mono text-[0.68rem] text-muted-foreground">{s}</span>
                ))}
              </div>
            ) : null}
            {iface.widgets.length ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[420px] border-collapse text-left text-xs" data-testid="ability-detail-widgets">
                  <thead>
                    <tr className="text-muted-foreground">
                      <th className="border-b border-border py-1.5 pr-3 font-normal">{t("domainsPage.abilityCatalog.detail.widgetTitle")}</th>
                      <th className="border-b border-border py-1.5 pr-3 font-normal">{t("domainsPage.abilityCatalog.detail.widgetType")}</th>
                      <th className="border-b border-border py-1.5 pr-3 font-normal">{t("domainsPage.abilityCatalog.detail.widgetOp")}</th>
                      <th className="border-b border-border py-1.5 font-normal">{t("domainsPage.abilityCatalog.detail.widgetGate")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {iface.widgets.map((w, i) => (
                      <tr key={`${w.op ?? w.title ?? "widget"}:${i}`}>
                        <td className="border-b border-border py-1.5 pr-3 text-foreground">{localizeWidgetTitle(w, locale) || w.op || w.type || "—"}</td>
                        <td className="border-b border-border py-1.5 pr-3 font-mono text-[0.7rem] text-muted-foreground">{w.type || "—"}</td>
                        <td className="border-b border-border py-1.5 pr-3 font-mono text-[0.7rem] text-muted-foreground">{w.op || "—"}</td>
                        <td className="border-b border-border py-1.5 font-mono text-[0.7rem] text-muted-foreground">{w.gate || "—"}</td>
                      </tr>
                    ))}
                    {iface.rawWidgets.map((op) => (
                      <tr key={`raw:${op}`} data-testid="ability-detail-widget-raw">
                        <td className="border-b border-border py-1.5 pr-3 font-mono text-[0.7rem] text-foreground">{op}</td>
                        <td className="border-b border-border py-1.5 pr-3 font-mono text-[0.7rem] text-muted-foreground">—</td>
                        <td className="border-b border-border py-1.5 pr-3 font-mono text-[0.7rem] text-muted-foreground">{op}</td>
                        <td className="border-b border-border py-1.5 font-mono text-[0.7rem] text-muted-foreground">—</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t("domainsPage.abilityCatalog.detail.interfaceNone")}</p>
        )}
      </Section>

      <Section title={t("domainsPage.abilityCatalog.detail.providerTitle")} testId="ability-detail-provider">
        <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">{t("domainsPage.abilityCatalog.detail.domainLabel")}</dt>
            <dd className="mt-0.5 text-sm text-foreground">
              <a href={domainHref(ability.domainId)} className="text-primary no-underline hover:underline">{domainLabel || ability.domainId}</a>
            </dd>
          </div>
          {ability.lineLabel || ability.lineLabel_en ? (
            <div>
              <dt className="font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">{t("domainsPage.abilityCatalog.detail.lineLabel")}</dt>
              <dd className="mt-0.5 text-sm text-foreground">
                {(localizeLineLabel({ lineLabel: ability.lineLabel, lineLabel_en: ability.lineLabel_en, lineLabel_i18n: ability.lineLabel_i18n }, locale) || ability.line) ?? "—"}
              </dd>
            </div>
          ) : null}
          <div>
            <dt className="font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">{t("domainsPage.abilityCatalog.detail.packLabel")}</dt>
            <dd className="mt-0.5 text-sm text-foreground">
              {ability.packId ? (
                <a href={packHref(ability.packId, surface)} className="text-primary no-underline hover:underline">
                  {localizePackLabel(ability, locale) || ability.packId} ↗
                </a>
              ) : (
                <span className="text-muted-foreground">{t("domainsPage.abilityCatalog.detail.packMissing")}</span>
              )}
            </dd>
          </div>
          <div>
            <dt className="font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">{t("domainsPage.abilityCatalog.detail.audienceLabel")}</dt>
            <dd className="mt-0.5 text-sm text-foreground">
              {ability.audience === "self-service" ? t("domainsPage.abilityCatalog.selfService") : t("domainsPage.abilityCatalog.professional")}
            </dd>
          </div>
        </dl>
      </Section>

      <Section
        title={t("domainsPage.abilityCatalog.detail.localesTitle")}
        hint={t("domainsPage.abilityCatalog.detail.localesHint")}
        testId="ability-detail-locales"
      >
        <div className="flex flex-wrap items-center gap-2">
          {SUPPORTED_LOCALES.map((code) => {
            const active = code.toLowerCase() === previewSupported.toLowerCase();
            const own = abilityHasOwnExplanation(ability, code);
            return (
              <button
                key={code}
                type="button"
                data-testid={`ability-detail-locale-${code}`}
                aria-pressed={active}
                onClick={() => setPreviewLocale(code)}
                className={`inline-flex min-h-11 items-center gap-1.5 rounded-full border bg-transparent px-3 py-1 text-xs md:min-h-7 ${active ? "border-primary/50 text-foreground" : "border-border text-muted-foreground"}`}
              >
                <span>{localeLabel(code)}</span>
                <span aria-hidden="true" className={own ? "text-primary" : "text-muted-foreground/60"}>{own ? "●" : "○"}</span>
              </button>
            );
          })}
          <span className="ml-auto text-xs text-muted-foreground" data-testid="ability-detail-locale-coverage">
            {t("domainsPage.abilityCatalog.detail.localesCoverage", { covered: coveredCount, total: SUPPORTED_LOCALES.length })}
          </span>
        </div>
        <div className="rounded-lg border border-border p-4" data-testid="ability-detail-locale-preview">
          <div className="text-sm font-semibold text-foreground">{localizeAbilityLabel(ability, previewSupported)}</div>
          <p className="mt-1 text-[0.88rem] leading-6 text-muted-foreground">{localizeAbilityDescription(ability, previewSupported) || "—"}</p>
          {previewExplain?.whenToUse ? (
            <p className="mt-1 text-[0.82rem] leading-6 text-muted-foreground" data-testid="ability-detail-locale-preview-explain">
              {previewExplain.whenToUse}
            </p>
          ) : null}
          {!hasOwn ? (
            <p className="mt-1.5 text-[0.72rem] text-warning" data-testid="ability-detail-locale-fallback">
              {t("domainsPage.abilityCatalog.detail.localesFallback", { language: fallbackLang })}
            </p>
          ) : null}
        </div>
      </Section>

      <Section
        title={t("domainsPage.abilityCatalog.detail.boardsTitle")}
        hint={t("domainsPage.abilityCatalog.detail.boardsHint")}
        testId="ability-detail-boards"
      >
        {boardsForAbility.length ? (
          <ul className="grid gap-2 sm:grid-cols-2" data-testid="ability-detail-boards-list">
            {boardsForAbility.map((b) => (
              <li key={b.key} className="rounded-lg border border-border p-3">
                <a
                  href={boardHref(b)}
                  data-testid={`ability-detail-board-${b.key}`}
                  className="text-sm font-semibold text-primary no-underline hover:underline"
                >
                  {b.title || b.key} ↗
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground" data-testid="ability-detail-boards-none">
            {t("domainsPage.abilityCatalog.detail.boardsNone")}
          </p>
        )}
      </Section>

      <Section title={t("domainsPage.abilityCatalog.detail.siblingsTitle")} testId="ability-detail-siblings">
        {siblings.length ? (
          <ul className="grid gap-2 sm:grid-cols-2" data-testid="ability-detail-siblings-list">
            {siblings.map((a) => (
              <li key={a.id} className="rounded-lg border border-border p-3">
                <a href={abilityHref(a.id)} className="text-sm font-semibold text-primary no-underline hover:underline">
                  {localizeAbilityLabel(a, locale)}
                </a>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">{localizeAbilityDescription(a, locale)}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">{t("domainsPage.abilityCatalog.detail.siblingsNone")}</p>
        )}
      </Section>
    </div>
  );
}
