// 能力解释页（壹座面）—— 一条能力自己的页面：做什么、由什么形式承载、谁提供、
// 界面语言里哪几种有它自己的解释。与 facet 共用同一份 shared 组件。
import { useParams } from "react-router-dom";
import { AbilityDetailView } from "@/components/domain/AbilityDetailView";

export function AbilityDetailPage() {
  const { abilityId } = useParams<{ abilityId: string }>();
  return (
    <div className="h-full overflow-y-auto px-4 pb-10 pt-6 md:px-6">
      <AbilityDetailView surface="app" abilityId={abilityId ? decodeURIComponent(abilityId) : ""} backHref="/abilities" />
    </div>
  );
}
