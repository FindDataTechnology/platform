// 能力目录（/domains.json）的单例取数：同一个会话里能力导览、能力解释页、
// pack 页的「提供能力」读的是同一份静态目录，不该每开一页都重新下 450KB。
// 失败不缓存（下次挂载还能重试）；hydrate 在这里做一次，消费方拿到的就是
// 挂了 domainId / domainLabel 的完整条目。
import { hydrateDomainAbilities, type DomainPayload } from "./domainsRender.ts";

let cached: Promise<DomainPayload | null> | null = null;

export function loadDomainCatalog(): Promise<DomainPayload | null> {
  if (!cached) {
    cached = fetch("/domains.json")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((raw) => hydrateDomainAbilities(raw as DomainPayload))
      .catch(() => {
        cached = null;
        return null;
      });
  }
  return cached;
}

/** 测试用：清掉缓存。 */
export function resetDomainCatalogCache(): void {
  cached = null;
}
