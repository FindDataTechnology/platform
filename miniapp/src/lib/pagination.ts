// 资源列表分页合并:按 id 去重后追加。offset 重取/并发回调可能带回已有条目,
// 去重保证列表不出现重复卡片(spec: resource-library-ui 小程序分页)。

export function appendUnique<T extends { id: string }>(prev: T[], page: T[]): T[] {
  const seen = new Set(prev.map((r) => r.id));
  return [...prev, ...page.filter((r) => !seen.has(r.id))];
}

/**
 * 一组分页结果的合并。两条规则都在这里,页面只做 setState:
 *  - `current:false` 表示过滤已切换、这是一个过期响应 → 整份丢弃,不混入新列表。
 *  - 失败页 `loadResources` 返回 `total:0`,绝不能把已有总数清零(否则
 *    `items.length >= total` 会永久关闭触底加载);失败保留旧 items/total。
 */
export function mergePage<T extends { id: string }>(
  state: { items: T[]; total: number },
  result: { items: T[]; total: number; error?: string },
  opts: { append: boolean; current: boolean },
): { items: T[]; total: number; error: string | null } | null {
  if (!opts.current) return null;
  return {
    items: opts.append ? appendUnique(state.items, result.items) : result.items,
    total: result.error ? state.total : result.total,
    error: result.error ?? null,
  };
}
