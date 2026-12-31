import { useParams } from "react-router-dom";
import { BoardWorkbenchView } from "@platform/core/shared/components/workbench/BoardWorkbenchView";
import { workbenchLink } from "@platform/core/shared/components/workbench/workbench-links";

// /dashboards/:key — live workbench-spec/1 board renderer shared with FACET.
// Renders /api/dashboards entries whose renderMode is workbench/spec, with
// widget data from /api/ability-ops/<ability>/<op> through the Base proxy.
export function BoardWorkbenchPage() {
  const { key = "" } = useParams<{ key: string }>();
  return (
    <div className="h-full overflow-y-auto" data-page-state="ready">
      <BoardWorkbenchView
        boardKey={decodeURIComponent(key)}
        backHref="/dashboards"
        hrefFor={(href) => workbenchLink(href, "path")}
        dataHost="app"
      />
    </div>
  );
}
