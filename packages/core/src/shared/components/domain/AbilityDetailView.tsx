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
import { buildAbilityHumanProjection } from "../../lib/ability-presentation";
import { AbilityHumanPreview } from "./AbilityHumanPreview";
import {
  abilityManifestList,
  getVersionedAbility,
  listVersionedAbilityPackConsumers,
  type VersionedAbilityDetail,
  type VersionedAbilityPackConsumer,
} from "../../lib/abilities-client";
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
  const [versioned, setVersioned] = useState<VersionedAbilityDetail | null>(null);
  const [versionedLoading, setVersionedLoading] = useState(true);
  const [packConsumers, setPackConsumers] = useState<VersionedAbilityPackConsumer[]>([]);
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

  // Versioned registry detail is the source of truth for the new ability kit
  // surfaces (contract / toolkit / components / dashboards). Legacy domains.json
  // entries remain as a fallback for abilities not yet published to the registry.
  useEffect(() => {
    let alive = true;
    setVersioned(null);
    setVersionedLoading(true);
    getVersionedAbility(abilityId)
      .then((value) => {
        if (alive) setVersioned(value);
      })
      .catch(() => {
        if (alive) setVersioned(null);
      })
      .finally(() => {
        if (alive) setVersionedLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [abilityId]);

  useEffect(() => {
    let alive = true;
    setPackConsumers([]);
    listVersionedAbilityPackConsumers(abilityId)
      .then((list) => {
        if (alive) setPackConsumers(list);
      })
      .catch(() => {
        if (alive) setPackConsumers([]);
      });
    return () => {
      alive = false;
    };
  }, [abilityId]);

  const all = useMemo(() => catalogAbilities(data?.domains), [data]);
  const legacyAbility: DomainAbilityEntry | undefined = useMemo(() => {
    const wanted = String(abilityId ?? "").trim().toLowerCase();
    return all.find((a) => a.id.toLowerCase() === wanted);
  }, [all, abilityId]);
  const versionedAbility: DomainAbilityEntry | undefined = useMemo(() => {
    if (!versioned) return undefined;
    const domainId = versioned.domain ?? "platform";
    const domain = (data?.domains ?? []).find((d) => d.id === domainId);
    return {
      id: versioned.id,
      label: versioned.name,
      description: versioned.description,
      ...(versioned.i18n ? { i18n: versioned.i18n } : {}),
      ...(legacyAbility?.packId ? { packId: legacyAbility.packId } : {}),
      ...(legacyAbility?.pack ? { pack: legacyAbility.pack } : {}),
      ...(legacyAbility?.pack_i18n ? { pack_i18n: legacyAbility.pack_i18n } : {}),
      ...(legacyAbility?.audience ? { audience: legacyAbility.audience } : {}),
      ...(versioned.manifest?.explain && typeof versioned.manifest.explain === "object"
        ? { explain: versioned.manifest.explain as DomainAbilityEntry["explain"] }
        : {}),
      domainId,
      domainLabel: domain?.label ?? (domainId === "platform" ? t("domainsPage.abilityCatalog.platformDomain") : domainId),
      domainLabel_en: domain?.label_en,
      domainLabel_i18n: domain?.label_i18n,
    };
  }, [versioned, legacyAbility, data, t]);
  const ability = legacyAbility ?? versionedAbility;
  const domainExists = Boolean(ability && (data?.domains ?? []).some((d) => d.id === ability.domainId));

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

  if (err && !versioned) {
    return (
      <div data-page-state={err || !ability ? "error" : data || versioned ? "ready" : "loading"}>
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
  if (!data && versionedLoading) {
    return (
      <div data-page-state={err || !ability ? "error" : data || versioned ? "ready" : "loading"}>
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
    if (versionedLoading) {
      return (
        <div data-page-state="loading">
          <SurfaceState
            status="loading"
            title={t("domainsPage.abilityCatalog.detail.loading")}
            loadingType="list"
            testId="ability-detail-loading"
          />
        </div>
      );
    }
    // unknown ≠ empty：目录里没有这条 id（可能已下线或链接拼错），给一条回列表的路。
    return (
      <div data-page-state={err || !ability ? "error" : data || versioned ? "ready" : "loading"}>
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
  const manifest = versioned?.manifest ?? null;
  const contractRecord =
    manifest?.contract && typeof manifest.contract === "object" && !Array.isArray(manifest.contract)
      ? (manifest.contract as Record<string, unknown>)
      : null;
  const contractFieldLabel: Record<string, string> = {
    input: t("domainsPage.abilityCatalog.versioned.contractInputs"),
    inputs: t("domainsPage.abilityCatalog.versioned.contractInputs"),
    output: t("domainsPage.abilityCatalog.versioned.contractOutputs"),
    outputs: t("domainsPage.abilityCatalog.versioned.contractOutputs"),
    boundary: t("domainsPage.abilityCatalog.versioned.contractBoundary"),
    permissions: t("domainsPage.abilityCatalog.versioned.permissions"),
    verifiers: t("domainsPage.abilityCatalog.versioned.contractVerifiers"),
    usage: t("domainsPage.abilityCatalog.versioned.contractUsage"),
  };
  const contractFields = contractRecord
    ? Object.entries(contractRecord)
        .map(([key, value]) => ({ key, label: contractFieldLabel[key] ?? key, values: abilityManifestList(value) }))
        .filter((entry) => entry.values.length > 0)
    : [];
  const kitEntries = (key: "toolkit" | "components" | "dashboards") => {
    const list = manifest?.[key];
    if (!Array.isArray(list)) return [] as Array<Record<string, unknown>>;
    return list.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object" && !Array.isArray(entry));
  };
  const toolkitEntries = kitEntries("toolkit");
  const componentEntries = kitEntries("components");
  const dashboardEntries = kitEntries("dashboards");
  const hostMount =
    manifest?.host_mount && typeof manifest.host_mount === "object" && !Array.isArray(manifest.host_mount)
      ? (manifest.host_mount as Record<string, unknown>)
      : null;
  const hasKitSection = Boolean(manifest && (contractFields.length || toolkitEntries.length || componentEntries.length || dashboardEntries.length || hostMount));
  const kitEntryName = (entry: Record<string, unknown>) => String(entry.name ?? entry.id ?? "").trim() || String(entry.id ?? "");
  const countItems = (value: unknown) => {
    if (Array.isArray(value)) return value.length;
    if (value && typeof value === "object") return Object.keys(value as Record<string, unknown>).length;
    return 0;
  };
  const goChatWith = (prompt: string) => {
    try {
      useChatStore.getState().setComposerDraft(prompt);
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
  // 双面呈现的人类投影：同一份 manifest，先给普通人一句话、场景与预览；
  // 契约/工具/组件/版本/多语言覆盖仍完整留在下方技术规格里给开发者与 AI。
  const human = buildAbilityHumanProjection({
    id: ability.id,
    name: abilityLabel,
    description: localizeAbilityDescription(ability, locale),
    domainLabel,
    explainDelivers: explain?.delivers ?? [],
    manifest: manifest as Record<string, unknown> | null,
    locale,
  });
  // 「用它」不是导流：能力页读懂之后，下一步要么把它要做的事填进对话，要么
  // 去提供它的功能集/它所属的领域。对话门由 host 决定跳法，文本由本页给。
  const usePrompt = t("domainsPage.abilityCatalog.detail.useChatPrompt", {
    label: human.displayName || abilityLabel,
    domain: domainLabel,
    id: ability.id,
  });
  const onUseChat = () => goChatWith(usePrompt);

  return (
    <div
      className="space-y-8"
      data-testid="ability-detail"
      data-page-state={err || !ability ? "error" : data || versioned ? "ready" : "loading"}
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
        {domainExists ? (
          <a
            href={domainHref(ability.domainId)}
            className="no-underline hover:text-primary hover:underline"
            data-testid="ability-detail-crumb-domain"
          >
            {domainLabel}
          </a>
        ) : (
          <span data-testid="ability-detail-crumb-domain">{domainLabel}</span>
        )}
        <span aria-hidden="true" className="text-muted-foreground/50">/</span>
        <span className="truncate text-foreground" data-testid="ability-detail-crumb-self">{human.displayName || abilityLabel}</span>
      </nav>

      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground" data-testid="ability-detail-title">
            {human.displayName || abilityLabel}
          </h1>
          {human.audience.length ? (
            <span className="rounded-full border border-border px-2 py-0.5 text-[0.7rem] text-muted-foreground">
              {human.audience[0]}
            </span>
          ) : null}
          {domainExists ? (
            <a href={domainHref(ability.domainId)} className="ml-auto text-xs text-muted-foreground no-underline hover:text-primary hover:underline" data-testid="ability-detail-domain-link">
              {domainLabel} →
            </a>
          ) : (
            <span className="ml-auto text-xs text-muted-foreground" data-testid="ability-detail-domain-label">
              {domainLabel}
            </span>
          )}
        </div>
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
          {domainExists ? (
            <a
              data-testid="ability-detail-use-domain"
              href={domainHref(ability.domainId)}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-md border border-border px-3 text-sm text-foreground no-underline hover:border-primary/40 hover:text-primary md:min-h-9"
            >
              {t("domainsPage.abilityCatalog.detail.useDomain", { domain: domainLabel })}
            </a>
          ) : null}
        </div>
      </Section>

      <section className="rounded-2xl border border-border bg-muted/20 p-4 md:p-5" data-testid="ability-human-hero">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">
            {t("domainsPage.abilityCatalog.human.heroEyebrow")}
          </span>
          {human.curated ? (
            <span className="rounded-full border border-primary/40 bg-primary/5 px-2 py-0.5 text-[0.68rem] text-primary">
              {t("domainsPage.abilityCatalog.human.curatedTag")}
            </span>
          ) : null}
        </div>
        <h2 className="mt-2 max-w-3xl text-xl font-semibold leading-8 tracking-tight text-foreground" data-testid="ability-human-tagline">
          {human.tagline || "—"}
        </h2>
        {human.highlights.length ? (
          <ul className="mt-3 flex flex-wrap gap-2" data-testid="ability-human-highlights">
            {human.highlights.map((line) => (
              <li key={line} className="inline-flex max-w-full items-start gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs leading-5 text-foreground">
                <span aria-hidden="true" className="text-primary">✓</span>
                <span>{line}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {human.audience.length ? (
          <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[0.72rem] text-muted-foreground">
            <span className="font-medium">{t("domainsPage.abilityCatalog.human.audienceLabel")}</span>
            {human.audience.map((who) => (
              <span key={who} className="rounded-full border border-border px-2 py-0.5">{who}</span>
            ))}
          </div>
        ) : null}
      </section>

      {human.scenarios.length ? (
        <section className="space-y-3" data-testid="ability-human-scenarios">
          <div>
            <h2 className="text-base font-semibold tracking-tight text-foreground">
              {t("domainsPage.abilityCatalog.human.scenariosTitle")}
            </h2>
            <p className="mt-0.5 max-w-3xl text-xs text-muted-foreground">
              {t("domainsPage.abilityCatalog.human.scenariosHint")}
            </p>
          </div>
          <ul className="grid gap-3 md:grid-cols-3">
            {human.scenarios.slice(0, 3).map((scenario, index) => (
              <li key={`${scenario.title}:${index}`} className="flex flex-col rounded-xl border border-border bg-background p-4">
                <span className="font-mono text-[0.65rem] text-muted-foreground">0{index + 1}</span>
                <h3 className="mt-1 text-sm font-semibold leading-6 text-foreground">{scenario.title}</h3>
                {scenario.description ? (
                  <p className="mt-1 flex-1 text-xs leading-5 text-muted-foreground">{scenario.description}</p>
                ) : <div className="flex-1" />}
                <button
                  type="button"
                  data-testid={`ability-human-scenario-${index}`}
                  onClick={() => goChatWith(scenario.prompt || `请用「${abilityLabel}」帮我：${scenario.title}`)}
                  className="mt-3 inline-flex min-h-11 items-center text-left text-xs font-medium text-primary hover:underline md:min-h-0"
                >
                  {t("domainsPage.abilityCatalog.human.tryScenario")} →
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="space-y-3" data-testid="ability-human-preview">
        <div>
          <h2 className="text-base font-semibold tracking-tight text-foreground">
            {t("domainsPage.abilityCatalog.human.previewTitle")}
          </h2>
          <p className="mt-0.5 max-w-3xl text-xs text-muted-foreground">
            {t("domainsPage.abilityCatalog.human.previewHint")}
          </p>
        </div>
        <AbilityHumanPreview
          kind={human.preview}
          abilityName={abilityLabel}
          scenarios={human.scenarios}
          highlights={human.highlights}
          onUsePrompt={goChatWith}
        />
      </section>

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

      {versioned && packConsumers.length ? (
        <Section
          title={t("domainsPage.abilityCatalog.detail.packRefsTitle")}
          hint={t("domainsPage.abilityCatalog.detail.packRefsHint")}
          testId="ability-detail-pack-refs"
        >
          <div className="flex flex-wrap gap-2" data-testid="ability-detail-pack-refs-list">
            {packConsumers.map((consumer) => (
              <a
                key={`${consumer.packId}:${consumer.range ?? ""}`}
                href={packHref(consumer.packId, surface)}
                className="inline-flex flex-wrap items-center gap-2 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground no-underline transition-colors hover:border-primary/40 hover:text-primary"
                data-testid={`ability-detail-pack-ref-${consumer.packId}`}
              >
                <span className="font-medium">{consumer.name}</span>
                <code className="font-mono text-[0.65rem] text-muted-foreground">{consumer.packId}</code>
                {consumer.range ? (
                  <span className="inline-flex min-h-7 items-center rounded-full border border-border px-1.5 font-mono text-[0.62rem] text-muted-foreground">
                    {consumer.range}
                  </span>
                ) : null}
              </a>
            ))}
          </div>
          <p className="text-[0.72rem] text-muted-foreground">{t("domainsPage.abilityCatalog.detail.packRefsNote")}</p>
        </Section>
      ) : null}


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



      <details className="rounded-xl border border-border bg-background" data-testid="ability-detail-technical">
        <summary
          className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3.5 text-sm font-medium text-foreground"
          data-testid="ability-detail-technical-toggle"
        >
          <span>{t("domainsPage.abilityCatalog.human.technicalTitle")}</span>
          {versioned ? (
            <span className="ml-auto inline-flex min-h-7 items-center rounded-full border border-border px-2 font-mono text-[0.68rem] font-normal text-muted-foreground">
              v{versioned.version}
            </span>
          ) : null}
          <span className="w-full text-xs font-normal leading-5 text-muted-foreground">
            {t("domainsPage.abilityCatalog.human.technicalHint")}
          </span>
        </summary>
        <div className="space-y-8 border-t border-border p-4">
      {hasKitSection ? (
        <Section
          title={t("domainsPage.abilityCatalog.detail.kitTitle")}
          hint={t("domainsPage.abilityCatalog.detail.kitHint")}
          testId="ability-detail-kit"
        >
          <div className="space-y-3" data-testid="ability-detail-kit-surfaces">
            <div className="grid gap-2 lg:grid-cols-2">
              <div className="rounded-lg border border-border p-3" data-testid="ability-detail-kit-contract">
                <div className="flex items-baseline gap-2">
                  <span className="font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">
                    {t("domainsPage.abilityCatalog.versioned.surfaceContract")}
                  </span>
                  <span className="text-xs text-muted-foreground">×{contractFields.length ? 1 : 0}</span>
                </div>
                {contractFields.length ? (
                  <dl className="mt-2 space-y-1 text-[0.8rem] leading-6">
                    {contractFields.map((field) => (
                      <div key={field.key} className="flex flex-wrap gap-x-2">
                        <dt className="shrink-0 font-medium text-muted-foreground">{field.label}</dt>
                        <dd className="min-w-0 flex-1 text-foreground">{field.values.join(" · ")}</dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p className="mt-1.5 text-sm text-muted-foreground">—</p>
                )}
              </div>

              <div className="rounded-lg border border-border p-3" data-testid="ability-detail-kit-toolkit">
                <div className="flex items-baseline gap-2">
                  <span className="font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">
                    {t("domainsPage.abilityCatalog.versioned.surfaceToolkit")}
                  </span>
                  <span className="text-xs text-muted-foreground">×{toolkitEntries.length}</span>
                </div>
                {toolkitEntries.length ? (
                  <ul className="mt-2 space-y-2">
                    {toolkitEntries.map((entry, index) => {
                      const tools = Array.isArray(entry.tools) ? entry.tools.filter((tool): tool is Record<string, unknown> => Boolean(tool) && typeof tool === "object") : [];
                      return (
                        <li key={`${String(entry.id ?? "toolkit")}:${index}`} className="rounded-md border border-border/70 p-2">
                          <div className="flex flex-wrap items-baseline gap-2">
                            <span className="text-sm font-medium text-foreground">{kitEntryName(entry)}</span>
                            <code className="font-mono text-[0.68rem] text-muted-foreground">{String(entry.id ?? "")}</code>
                          </div>
                          {entry.entry ? (
                            <div className="mt-0.5 break-all font-mono text-[0.68rem] text-muted-foreground">{String(entry.entry)}</div>
                          ) : null}
                          <div className="mt-1 text-[0.7rem] text-muted-foreground">
                            {t("domainsPage.abilityCatalog.detail.kitTools", { count: tools.length })}
                          </div>
                          {tools.length ? (
                            <div className="mt-1 flex flex-wrap gap-1">
                              {tools.map((tool, toolIndex) => (
                                <span key={`${String(tool.name ?? "tool")}:${toolIndex}`} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.68rem] text-foreground/80">
                                  {String(tool.name ?? "—")}
                                </span>
                              ))}
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="mt-1.5 text-sm text-muted-foreground">{t("domainsPage.abilityCatalog.detail.kitNone")}</p>
                )}
              </div>

              <div className="rounded-lg border border-border p-3" data-testid="ability-detail-kit-components">
                <div className="flex items-baseline gap-2">
                  <span className="font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">
                    {t("domainsPage.abilityCatalog.versioned.surfaceComponents")}
                  </span>
                  <span className="text-xs text-muted-foreground">×{componentEntries.length}</span>
                </div>
                {componentEntries.length ? (
                  <ul className="mt-2 space-y-2">
                    {componentEntries.map((entry, index) => (
                      <li key={`${String(entry.id ?? "component")}:${index}`} className="rounded-md border border-border/70 p-2">
                        <div className="flex flex-wrap items-baseline gap-2">
                          <span className="text-sm font-medium text-foreground">{kitEntryName(entry)}</span>
                          <code className="font-mono text-[0.68rem] text-muted-foreground">{String(entry.id ?? "")}</code>
                          {entry.layer ? (
                            <span className="rounded border border-border px-1.5 py-0.5 font-mono text-[0.62rem] text-muted-foreground">{String(entry.layer)}</span>
                          ) : null}
                        </div>
                        {entry.entry ? (
                          <div className="mt-0.5 break-all font-mono text-[0.68rem] text-muted-foreground">{String(entry.entry)}</div>
                        ) : null}
                        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[0.7rem] text-muted-foreground">
                          <span>{t("domainsPage.abilityCatalog.detail.kitProps", { count: countItems(entry.props) })}</span>
                          <span>{t("domainsPage.abilityCatalog.detail.kitEvents", { count: countItems(entry.events) })}</span>
                          <span>{t("domainsPage.abilityCatalog.detail.kitSlots", { count: countItems(entry.slots) })}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-1.5 text-sm text-muted-foreground">{t("domainsPage.abilityCatalog.detail.kitNone")}</p>
                )}
              </div>

              <div className="rounded-lg border border-border p-3" data-testid="ability-detail-kit-dashboards">
                <div className="flex items-baseline gap-2">
                  <span className="font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">
                    {t("domainsPage.abilityCatalog.versioned.surfaceDashboards")}
                  </span>
                  <span className="text-xs text-muted-foreground">×{dashboardEntries.length}</span>
                </div>
                {dashboardEntries.length ? (
                  <ul className="mt-2 space-y-2">
                    {dashboardEntries.map((entry, index) => (
                      <li key={`${String(entry.id ?? "dashboard")}:${index}`} className="rounded-md border border-border/70 p-2">
                        <div className="flex flex-wrap items-baseline gap-2">
                          <span className="text-sm font-medium text-foreground">{kitEntryName(entry)}</span>
                          <code className="font-mono text-[0.68rem] text-muted-foreground">{String(entry.id ?? "")}</code>
                        </div>
                        {entry.route ? (
                          <div className="mt-0.5 font-mono text-[0.68rem] text-muted-foreground">{t("domainsPage.abilityCatalog.detail.kitRoute")}: {String(entry.route)}</div>
                        ) : null}
                        {entry.spec ? (
                          <div className="mt-0.5 break-all font-mono text-[0.68rem] text-muted-foreground">{t("domainsPage.abilityCatalog.detail.kitSpec")}: {String(entry.spec)}</div>
                        ) : null}
                        <div className="mt-1 text-[0.7rem] text-muted-foreground">
                          {t("domainsPage.abilityCatalog.detail.kitWidgets", { count: countItems(entry.widgets) })}
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-1.5 text-sm text-muted-foreground">{t("domainsPage.abilityCatalog.detail.kitNone")}</p>
                )}
              </div>
            </div>
            {hostMount ? (
              <div className="flex flex-wrap items-center gap-1.5 text-[0.72rem] text-muted-foreground" data-testid="ability-detail-kit-host-mount">
                <span className="font-medium">{t("domainsPage.abilityCatalog.detail.kitHostMount")}</span>
                {Object.entries(hostMount).map(([key, value]) => (
                  <span key={key} className="rounded-full border border-border px-2 py-0.5 font-mono">{key}={String(value)}</span>
                ))}
              </div>
            ) : null}
          </div>
        </Section>
      ) : null}


      {legacyAbility ? (
        <>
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
        </>
      ) : null}


      <Section title={t("domainsPage.abilityCatalog.detail.providerTitle")} testId="ability-detail-provider">
        <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">{t("domainsPage.abilityCatalog.detail.domainLabel")}</dt>
            <dd className="mt-0.5 text-sm text-foreground">
              {domainExists ? (
                <a href={domainHref(ability.domainId)} className="text-primary no-underline hover:underline">{domainLabel || ability.domainId}</a>
              ) : (
                <span>{domainLabel || ability.domainId}</span>
              )}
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
          {ability.packId || legacyAbility ? (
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
          ) : null}
          {versioned ? (
            <div>
              <dt className="font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">{t("domainsPage.abilityCatalog.detail.versionLabel")}</dt>
              <dd className="mt-0.5 font-mono text-sm text-foreground">v{versioned.version}</dd>
            </div>
          ) : null}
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
      </details>
    </div>
  );
}
