// EChart — host bridge for a raw ECharts option (markdown ```echarts fences,
// saved board snapshots, imported reports).
//
// The adapter itself lives in `@finddatatechnology/facet-components`: one engine,
// one theme, one registration set, one sanitizer for the whole product. This file
// keeps only the 壹座 presentation contract (card frame + `echart` test id) so the
// call sites in Markdown / Resources / Boards stay untouched.

import { memo } from "react";
import { ChartOption } from "@finddatatechnology/facet-components/adapters/echarts";

export const EChart = memo(function EChart({ option }: { option: object }) {
  return (
    <ChartOption
      option={option}
      testId="echart"
      className="my-3 h-80 w-full overflow-hidden rounded-md border border-border bg-card p-2"
    />
  );
});
