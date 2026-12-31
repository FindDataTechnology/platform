// 能力目录（壹座面）——跨领域按 ability 浏览，不按 agent 套装分组。
import { AbilityCatalogView } from "@/components/domain/AbilityCatalogView";

export function AbilityCatalogPage() {
  return (
    <div className="h-full overflow-y-auto px-4 pb-10 pt-6 md:px-6">
      <AbilityCatalogView surface="app" backHref="/domains" />
    </div>
  );
}
