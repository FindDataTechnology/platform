// ── 门厅缩略的跨物种混编（surface-material-previews D5/D6）──────────────────
//
// 纯函数，不依赖 React：组件与 `node --test` 共用同一份实现，测试不会因为
// 无法渲染 .tsx 而缺位。
import type { PreviewRow } from "./catalog-model";

export const ENTRY_PREVIEW_SPECIES = ["pack", "skill", "mcp", "facade", "data-anchor"] as const;

/** 入口段混编后固定 3 条——与库存规模无关（入口页高度必须有界）。 */
export const ENTRY_PREVIEW_COUNT = 3;

/** 跨物种各取第一条，轮转凑满 n 条；某一物种没有就跳过，绝不补占位。
 *  起点按 sessionStorage 里累加的 offset 轮转，让固定 3 条也能覆盖到列表尾部的
 *  物种（facade / data-anchor）；导出的键叫 `official-data`，这里映射成
 *  `data-anchor`（与 CatalogView 同一套名字）。 */
export function mixPreview(
  preview: Record<string, PreviewRow[]> | null,
  n: number,
  offset = 0,
): { species: string; row: PreviewRow }[] {
  if (!preview) return [];
  const queues = ENTRY_PREVIEW_SPECIES.map((s) => ({
    species: s,
    rows: [...(preview[s] ?? (s === "data-anchor" ? preview["official-data"] : undefined) ?? [])],
  })).filter((q) => q.rows.length > 0);
  if (queues.length === 0) return [];
  const start = offset % queues.length;
  const ordered = [...queues.slice(start), ...queues.slice(0, start)];
  const out: { species: string; row: PreviewRow }[] = [];
  let round = 0;
  while (out.length < n && ordered.some((q) => q.rows.length > round)) {
    for (const q of ordered) {
      if (out.length >= n) break;
      const row = q.rows[round];
      if (row) out.push({ species: q.species, row });
    }
    round += 1;
  }
  return out;
}
