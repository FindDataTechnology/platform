// 能力解释页（壹座面）—— 一条能力自己的页面：做什么、由什么形式承载、谁提供、
// 界面语言里哪几种有它自己的解释。与 facet 共用同一份 shared 组件。
//
// 「用它」的对话门由这里交给 router（软跳转，不整页刷新）：共享组件负责把
// 这件事填进对话草稿，本页只决定怎么过去——两面因此行为一致，又不各写一套。
import { useNavigate, useParams } from "react-router-dom";
import { AbilityDetailView } from "@/components/domain/AbilityDetailView";

export function AbilityDetailPage() {
  const { abilityId } = useParams<{ abilityId: string }>();
  const navigate = useNavigate();
  return (
    <div className="h-full overflow-y-auto px-4 pb-10 pt-6 md:px-6">
      <AbilityDetailView
        surface="app"
        abilityId={abilityId ? decodeURIComponent(abilityId) : ""}
        backHref="/abilities"
        openChat={() => navigate("/chat")}
      />
    </div>
  );
}
