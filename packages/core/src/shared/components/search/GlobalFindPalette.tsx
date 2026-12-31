// 全局检索面板（⌘K）：一个入口搜「能力 / 功能集 / 领域 / 看板 / 入口」。
//
// 之前这些对象分住在导航的不同家族里，用户得先记住"东西在哪一栏"才能走过去；
// 73 条能力、49 个包、二十多个看板之后，这条路走不通了。
//
// 边界很清楚：本组件只负责「检索 + 选中」，不做路由。`onOpen(href)` 由 host
// 决定怎么跳（facet 写 hash，壹座交给 react-router），所以同一份面板在两面上
// 行为一致，又不会把任何一套路由规则搬进 shared。
//
// 数据全部走已有只读接口（/domains.json 的会话级缓存、/api/packs、/api/dashboards），
// 不新增后端面；任一路失败只是少一组结果，不影响其它组。
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { catalogAbilities } from "../../lib/domainsRender";
import { loadDomainCatalog } from "../../lib/domains-catalog-cache";
import {
  buildFindIndex,
  flattenFindGroups,
  searchFindIndex,
  type FindDoc,
  type FindInput,
  type FindKind,
} from "../../lib/global-find";
import { SurfaceState } from "../states/SurfaceState";

export interface GlobalFindNavItem {
  id: string;
  label: string;
  href: string;
  hint?: string;
}

export interface GlobalFindPaletteProps {
  open: boolean;
  onClose: () => void;
  /** host 负责跳转；面板只给目标地址。 */
  onOpen: (href: string) => void;
  surface: "app" | "facet";
  nav?: GlobalFindNavItem[];
}

const KIND_TESTID: Record<FindKind, string> = {
  ability: "ability",
  pack: "pack",
  domain: "domain",
  board: "board",
  nav: "nav",
};

export function GlobalFindPalette({ open, onClose, onOpen, surface, nav = [] }: GlobalFindPaletteProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "zh-CN";
  const [docs, setDocs] = useState<FindDoc[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  // 只在第一次打开时取数；三类来源并行、**谁先回来先用谁**。
  //
  // 为什么不是等齐再渲染：线上 /domains.json 538KB（约 5-6s）、/api/packs 也要几秒，
  // 等三个都回来，面板会白屏十秒——用户以为检索坏了。现在每回来一路就重建一次
  // 索引，能力/领域先可搜，包和看板随后并进来；三路全挂才算失败。
  useEffect(() => {
    if (!open || docs || failed) return;
    let alive = true;
    let arrived = 0;
    let failedParts = 0;
    const parts: Pick<FindInput, "abilities" | "domains" | "packs" | "boards"> = {
      abilities: [],
      domains: [],
      packs: [],
      boards: [],
    };
    const commit = () => {
      if (!alive || arrived === 0) return;
      setDocs(buildFindIndex({ surface, locale, nav, ...parts }));
    };
    const fail = () => {
      failedParts += 1;
      if (alive && arrived === 0 && failedParts >= 3) setFailed(true);
    };

    loadDomainCatalog()
      .then((catalog) => {
        if (!alive || !catalog) return fail();
        parts.abilities = catalogAbilities(catalog.domains);
        parts.domains = catalog.domains ?? [];
        arrived += 1;
        commit();
      })
      .catch(fail);

    fetch(`/api/packs?pageSize=200&locale=${encodeURIComponent(locale)}`, { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((raw) => {
        if (!alive) return;
        parts.packs = Array.isArray(raw?.packs) ? raw.packs : [];
        arrived += 1;
        commit();
      })
      .catch(fail);

    fetch("/api/dashboards", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((raw) => {
        if (!alive) return;
        parts.boards = Array.isArray(raw?.dashboards) ? raw.dashboards : [];
        arrived += 1;
        commit();
      })
      .catch(fail);

    return () => {
      alive = false;
    };
    // nav/locale 变化不重取：索引里的标签是一次解析好的。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, docs, failed, surface]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
    const tick = window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => window.clearTimeout(tick);
  }, [open]);

  const { groups, total } = useMemo(
    () => searchFindIndex(docs ?? [], query, { limitPerKind: 6 }),
    [docs, query],
  );
  const hits = useMemo(() => flattenFindGroups(groups), [groups]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-find-index="${active}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [active, groups]);

  if (!open) return null;

  const pick = (href: string) => {
    onClose();
    onOpen(href);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!hits.length) return;
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setActive((i) => (i + delta + hits.length) % hits.length);
      return;
    }
    if (event.key === "Enter") {
      const hit = hits[active];
      if (!hit) return;
      event.preventDefault();
      pick(hit.doc.href);
    }
  };

  let body: ReactNode;
  if (failed) {
    body = (
      <SurfaceState
        status="error"
        title={t("globalFind.error")}
        onRetry={() => setFailed(false)}
        retryLabel={t("globalFind.retry")}
        testId="global-find-error"
        compact
      />
    );
  } else if (!docs) {
    body = <SurfaceState status="loading" title={t("globalFind.loading")} loadingType="list" testId="global-find-loading" compact />;
  } else if (!total) {
    body = (
      <SurfaceState
        status="empty"
        title={query ? t("globalFind.empty") : t("globalFind.emptyQuery")}
        testId="global-find-empty"
        compact
      />
    );
  } else {
    let running = 0;
    body = (
      <div ref={listRef} className="max-h-[min(60vh,26rem)] overflow-y-auto py-1" data-testid="global-find-results">
        {groups.map((group) => (
          <div key={group.kind} className="px-1 py-1" data-testid={`global-find-group-${KIND_TESTID[group.kind]}`}>
            <div className="px-2 pb-1 font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">
              {t(`globalFind.groups.${group.kind}`)}
            </div>
            <ul role="listbox" aria-label={t(`globalFind.groups.${group.kind}`)}>
              {group.hits.map((hit) => {
                const index = running++;
                const selected = index === active;
                return (
                  <li key={`${hit.doc.kind}:${hit.doc.id}`}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={selected}
                      data-find-index={index}
                      data-testid={`global-find-item-${KIND_TESTID[hit.doc.kind]}-${hit.doc.id}`}
                      onMouseEnter={() => setActive(index)}
                      onClick={() => pick(hit.doc.href)}
                      className={`flex w-full items-baseline gap-2 rounded-md px-2 py-1.5 text-left transition-colors ${
                        selected ? "bg-primary/[0.08] text-foreground" : "text-foreground/90 hover:bg-muted"
                      }`}
                    >
                      <span className="truncate text-sm font-medium">{hit.doc.label}</span>
                      {hit.doc.hint ? (
                        <span className="truncate text-xs text-muted-foreground">{hit.doc.hint}</span>
                      ) : null}
                      <span className="ml-auto shrink-0 font-mono text-[0.62rem] text-muted-foreground/70">
                        {hit.doc.kind === "ability" ? hit.doc.id : ""}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-background/70 p-4 pt-[12vh] backdrop-blur-sm"
      data-testid="global-find"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("globalFind.title")}
        className="w-full max-w-xl overflow-hidden rounded-xl border border-border bg-card shadow-lg"
      >
        <div className="flex items-center gap-2 border-b border-border px-3 py-2">
          <svg aria-hidden viewBox="0 0 16 16" className="h-4 w-4 shrink-0 text-muted-foreground" fill="none" stroke="currentColor" strokeWidth="1.4">
            <circle cx="7" cy="7" r="4.2" />
            <path d="m10.2 10.2 3 3" strokeLinecap="round" />
          </svg>
          <input
            ref={inputRef}
            data-testid="global-find-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={t("globalFind.placeholder")}
            aria-label={t("globalFind.placeholder")}
            autoComplete="off"
            className="min-w-0 flex-1 bg-transparent py-1 text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
          <button
            type="button"
            onClick={onClose}
            data-testid="global-find-close"
            aria-label={t("globalFind.close")}
            className="inline-flex h-7 items-center rounded border border-border px-1.5 font-mono text-[0.62rem] text-muted-foreground hover:text-foreground"
          >
            esc
          </button>
        </div>
        {body}
        <div className="border-t border-border px-3 py-1.5 text-[0.68rem] text-muted-foreground" data-testid="global-find-hint">
          {t("globalFind.hint")}
        </div>
      </div>
    </div>
  );
}
