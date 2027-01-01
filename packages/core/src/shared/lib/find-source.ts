// 全局检索的数据来源：三路（能力目录 / 功能集 / 看板）各自取、谁先回来先用谁。
//
// 为什么要这一层：线上 /domains.json 538KB 要约 5-6 秒、/api/packs 也要几秒。
// 早先 facet 和壹座都是 Promise.all 等三路齐了才建索引，打开面板要白等十秒，
// 用户以为检索坏了。现在拆成三路并流：每回来一路就重建一次索引交给消费者
// （能力/领域先能搜，包与看板随后并进来），三路全挂才算失败。
//
// 缓存是模块级的（同一会话内）：能力目录走 loadDomainCatalog 的单例；包/看板
// 按 locale 缓存一小段时间，面板再次打开直接命中、不重复拉。失败不缓存——下次
// 打开还能重试。
//
// 纯逻辑 + fetch，无 React：facet 的 GlobalFindPalette 与壹座的 CommandPalette
// 共用这一份实现，两面不再各写一套「先等齐再渲染」。

import { catalogAbilities, type DomainPayload } from "./domainsRender.ts";
import { loadDomainCatalog } from "./domains-catalog-cache.ts";
import { buildFindIndex, type FindDoc, type FindInput, type Surface } from "./global-find.ts";

type FindParts = {
  abilities: NonNullable<FindInput["abilities"]>;
  domains: NonNullable<FindInput["domains"]>;
  packs: NonNullable<FindInput["packs"]>;
  boards: NonNullable<FindInput["boards"]>;
};

export interface FindSourceInfo {
  /** 已到达的路数（0-3）。=== 0 且 settled 才是"全挂"。 */
  arrived: number;
  /** 三路都已结束（成功或失败）。 */
  settled: boolean;
  /** 三路全失败：面板该显示错误态，而不是永远转圈。 */
  failedAll: boolean;
}

export interface FindSourceOptions {
  surface: Surface;
  locale: string;
  nav?: FindInput["nav"];
  onUpdate: (docs: FindDoc[], info: FindSourceInfo) => void;
  /** 测试注入：默认用全局 fetch。 */
  fetcher?: typeof fetch;
}

const PACKS_TTL_MS = 5 * 60_000;
const BOARDS_TTL_MS = 5 * 60_000;
const BOARD_EMPTY_TTL_MS = 60_000;

interface PacksCache {
  locale: string;
  at: number;
  rows: NonNullable<FindInput["packs"]>;
}
interface BoardsCache {
  at: number;
  rows: NonNullable<FindInput["boards"]>;
}

let catalogRows: { abilities: FindParts["abilities"]; domains: FindParts["domains"] } | null = null;
let packsCache: PacksCache | null = null;
let boardsCache: BoardsCache | null = null;

/** 测试用：清掉模块级缓存。 */
export function resetFindSourceCache(): void {
  catalogRows = null;
  packsCache = null;
  boardsCache = null;
}

function fresh(at: number, ttl: number): boolean {
  return Date.now() - at < ttl;
}

/**
 * 订阅一份渐进索引。返回取消订阅函数。
 * 命中缓存的部分会立即回调一次（同步之外的下一个微任务），未命中的挂上请求。
 */
export function subscribeFindIndex(opts: FindSourceOptions): () => void {
  const { surface, locale, nav, onUpdate } = opts;
  const doFetch: typeof fetch = opts.fetcher ?? fetch;

  let alive = true;
  let arrived = 0;
  let finished = 0;
  const parts: FindParts = { abilities: [], domains: [], packs: [], boards: [] };
  const emit = (settled: boolean) => {
    if (!alive) return;
    const docs = buildFindIndex({ surface, locale, nav, ...parts });
    onUpdate(docs, { arrived, settled, failedAll: settled && arrived === 0 });
  };
  const done = (ok: boolean) => {
    finished += 1;
    if (ok) arrived += 1;
    const settled = finished === 3;
    if (ok || settled) emit(settled);
  };

  // 1) 能力 + 领域（/domains.json，会话单例）
  if (catalogRows) {
    parts.abilities = catalogRows.abilities;
    parts.domains = catalogRows.domains;
    arrived += 1;
    finished += 1;
  } else {
    loadDomainCatalog()
      .then((catalog: DomainPayload | null) => {
        if (!catalog) {
          done(false);
          return;
        }
        const abilities = catalogAbilities(catalog.domains ?? null);
        const domains = catalog.domains ?? [];
        catalogRows = { abilities, domains };
        parts.abilities = abilities;
        parts.domains = domains as FindParts["domains"];
        done(true);
      })
      .catch(() => done(false));
  }

  // 2) 功能集（/api/packs）
  if (packsCache && packsCache.locale === locale && fresh(packsCache.at, PACKS_TTL_MS)) {
    parts.packs = packsCache.rows;
    arrived += 1;
    finished += 1;
  } else {
    doFetch(`/api/packs?pageSize=200&locale=${encodeURIComponent(locale)}`, { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((raw: { packs?: unknown[] } | null) => {
        const rows = (Array.isArray(raw?.packs) ? raw!.packs : []) as FindParts["packs"];
        packsCache = { locale, at: Date.now(), rows };
        parts.packs = rows;
        done(true);
      })
      .catch(() => done(false));
  }

  // 3) 看板（/api/dashboards；匿名 401 是预期——少一组、不算错误）
  if (boardsCache && fresh(boardsCache.at, boardsCache.rows.length ? BOARDS_TTL_MS : BOARD_EMPTY_TTL_MS)) {
    parts.boards = boardsCache.rows;
    arrived += 1;
    finished += 1;
  } else {
    doFetch("/api/dashboards", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((raw: { dashboards?: unknown[] } | null) => {
        const rows = (Array.isArray(raw?.dashboards) ? raw!.dashboards : []) as FindParts["boards"];
        boardsCache = { at: Date.now(), rows };
        parts.boards = rows;
        done(true);
      })
      .catch(() => done(false));
  }

  // 缓存命中的部分：本回调是同步注册的，统一在微任务里发一次，避免在调用方
  // setState 的同一帧里重入。
  queueMicrotask(() => {
    if (alive && finished > 0) emit(finished === 3);
  });

  return () => {
    alive = false;
  };
}
