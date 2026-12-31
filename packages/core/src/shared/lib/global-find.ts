// 全局检索（⌘K）：把「能力 / 功能集 / 领域 / 看板 / 入口」收进一个索引。
//
// 为什么要有这一层：能力 73 条、领域 17 个、包 49 个、看板二十多个，读面按
// 家族分散在导航里，用户只能记住"东西在哪一栏"。索引只做一件事——把每类对象
// 归一成一条 `FindDoc`（id / 标签 / 一句说明 / 关键词 / 目标地址），检索与渲染
// 都基于它，host 只负责路由（facet 写 hash，壹座走 router）。
//
// 纯函数、无 React、无 i18n 运行时：标签在 build 时就按当前语言解析好，检索只做
// 字符串比较，所以 node --test 能直接测（见 global-find.test.mjs）。

import { packHref, type DomainAbilityEntry } from "./domainsRender.ts";
import type { LocalizedFieldMap } from "./localizedContent.ts";
import { localizeAbilityLabel, localizeDomainLabel, localizePackLabel } from "./localizedContent.ts";

export type FindKind = "ability" | "pack" | "domain" | "board" | "nav";
export type Surface = "app" | "facet";

export interface FindDoc {
  kind: FindKind;
  /** 稳定标识（能力 id / 包 id / 领域 id / 看板 key / 入口 id）。 */
  id: string;
  label: string;
  /** 第二行：所属领域、提供方、路由等「这东西在哪」的信息。 */
  hint?: string;
  /** 已小写化的可检索文本（标签 + 说明 + id + 同义词）。 */
  keywords: string;
  href: string;
}

/** 结果分组顺序：能力在前（读面以能力为主语），入口在最后（它不是"对象"）。 */
export const FIND_KIND_ORDER: readonly FindKind[] = Object.freeze(["ability", "pack", "domain", "board", "nav"]);

export interface FindInput {
  surface: Surface;
  locale: string;
  abilities?: DomainAbilityEntry[] | null;
  domains?: Array<{ id: string; label: string; label_en?: string; label_i18n?: LocalizedFieldMap | null }> | null;
  packs?: Array<{ id: string; name?: string; description?: string; tags?: string[] }> | null;
  boards?: Array<{ key: string; title?: string; packId?: string | null; href?: string | null }> | null;
  nav?: Array<{ id: string; label: string; href: string; hint?: string }> | null;
}

function hrefFor(kind: FindKind, id: string, surface: Surface): string {
  const enc = encodeURIComponent(id);
  if (kind === "ability") return surface === "facet" ? `#/abilities/${enc}` : `/abilities/${enc}`;
  if (kind === "domain") return surface === "facet" ? `#/domains/${enc}` : `/domains/${enc}`;
  if (kind === "pack") return packHref(id, surface);
  return "";
}

function blob(...parts: Array<string | undefined | null>): string {
  return parts.filter(Boolean).join(" ").toLowerCase();
}

/** 把各类对象归一成一份索引。任何一类数据缺失都不影响其它类（读面各自降级）。 */
export function buildFindIndex(input: FindInput): FindDoc[] {
  const { surface, locale } = input;
  const out: FindDoc[] = [];

  for (const a of input.abilities ?? []) {
    const label = localizeAbilityLabel(a, locale) || a.id;
    const domainLabel = localizeDomainLabel(
      { label: a.domainLabel, label_en: a.domainLabel_en, label_i18n: a.domainLabel_i18n },
      locale,
    );
    const hint = [domainLabel, a.packId ? localizePackLabel(a, locale) : ""].filter(Boolean).join(" · ");
    out.push({
      kind: "ability",
      id: a.id,
      label,
      hint: hint || undefined,
      keywords: blob(
        label,
        a.id,
        a.description,
        a.description_en,
        a.domainLabel,
        a.domainLabel_en,
        a.packId,
        a.pack,
        ...(a.skills ?? []),
        ...(a.toolkits ?? []),
      ),
      href: hrefFor("ability", a.id, surface),
    });
  }

  for (const p of input.packs ?? []) {
    const label = String(p.name ?? p.id);
    out.push({
      kind: "pack",
      id: p.id,
      label,
      hint: p.description ? String(p.description).slice(0, 90) : undefined,
      keywords: blob(label, p.id, p.description, ...(p.tags ?? [])),
      href: hrefFor("pack", p.id, surface),
    });
  }

  for (const d of input.domains ?? []) {
    const label = localizeDomainLabel(
      { label: d.label, label_en: d.label_en, label_i18n: d.label_i18n },
      locale,
    ) || d.id;
    out.push({
      kind: "domain",
      id: d.id,
      label,
      hint: d.label_en && d.label_en !== label ? d.label_en : undefined,
      keywords: blob(label, d.id, d.label_en),
      href: hrefFor("domain", d.id, surface),
    });
  }

  for (const b of input.boards ?? []) {
    const target = b.href && b.href.startsWith("#") ? b.href : surface === "facet" ? `#/dashboards/${encodeURIComponent(b.key)}` : `/dashboards/${encodeURIComponent(b.key)}`;
    out.push({
      kind: "board",
      id: b.key,
      label: String(b.title ?? b.key),
      hint: b.packId ? String(b.packId) : undefined,
      keywords: blob(b.title, b.key, b.packId),
      href: target,
    });
  }

  for (const n of input.nav ?? []) {
    out.push({
      kind: "nav",
      id: n.id,
      label: n.label,
      hint: n.hint,
      keywords: blob(n.label, n.id),
      href: n.href,
    });
  }

  return out;
}

function scoreDoc(doc: FindDoc, needle: string): number {
  if (!needle) return 0;
  const label = doc.label.toLowerCase();
  const id = doc.id.toLowerCase();
  if (id === needle) return 100;
  if (label === needle) return 95;
  if (label.startsWith(needle)) return 80;
  if (id.startsWith(needle)) return 74;
  if (label.includes(needle)) return 58;
  if (id.includes(needle)) return 52;
  if (doc.keywords.includes(needle)) return 32;
  return 0;
}

export interface FindHit {
  doc: FindDoc;
  score: number;
}
export interface FindGroup {
  kind: FindKind;
  hits: FindHit[];
}

/**
 * 检索。多词查询按「每个词都要命中」处理（AND），分数相加：先窄后宽，
 * 避免 "ab" 之类短词把整库都拉出来。
 *
 * 空查询不是"没结果"，而是给入口清单——命令面板在没输入时仍然可用。
 */
export function searchFindIndex(
  index: FindDoc[],
  query: string,
  { limitPerKind = 6 }: { limitPerKind?: number } = {},
): { groups: FindGroup[]; total: number } {
  const tokens = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const groups: FindGroup[] = [];

  if (!tokens.length) {
    const navHits = index
      .filter((d) => d.kind === "nav")
      .map((doc) => ({ doc, score: 1 }));
    if (navHits.length) groups.push({ kind: "nav", hits: navHits });
    return { groups, total: navHits.length };
  }

  const scored: FindHit[] = [];
  for (const doc of index) {
    let sum = 0;
    let all = true;
    for (const token of tokens) {
      const s = scoreDoc(doc, token);
      if (!s) {
        all = false;
        break;
      }
      sum += s;
    }
    if (all) scored.push({ doc, score: sum });
  }

  let total = 0;
  for (const kind of FIND_KIND_ORDER) {
    const hits = scored
      .filter((h) => h.doc.kind === kind)
      .sort((a, b) => (b.score - a.score) || a.doc.label.localeCompare(b.doc.label))
      .slice(0, limitPerKind);
    if (!hits.length) continue;
    total += hits.length;
    groups.push({ kind, hits });
  }
  return { groups, total };
}

/** 面板里可被 ↑↓ 线性移动的全部命中（跨组顺序，与渲染顺序一致）。 */
export function flattenFindGroups(groups: FindGroup[]): FindHit[] {
  return groups.flatMap((g) => g.hits);
}
