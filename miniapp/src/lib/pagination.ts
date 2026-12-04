// 资源列表分页合并:按 id 去重后追加。offset 重取/并发回调可能带回已有条目,
// 去重保证列表不出现重复卡片(spec: resource-library-ui 小程序分页)。

export function appendUnique<T extends { id: string }>(prev: T[], page: T[]): T[] {
  const seen = new Set(prev.map((r) => r.id));
  return [...prev, ...page.filter((r) => !seen.has(r.id))];
}
