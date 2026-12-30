/**
 * ECharts registration — the single place that decides which ECharts modules ship.
 *
 * Imported dynamically (`await import("./register")`) by the Chart wrapper, so a
 * page that never draws a chart never downloads ECharts at all. Registration is
 * limited to the five chart types the registry allows plus the minimum components;
 * adding a type here without adding it to REGISTERED_CHARTS (options.mjs) fails
 * `scripts/check-chart-bundle.mjs`.
 *
 * Never import the whole package here: `import * as echarts from "echarts"` would
 * pull every chart, component and renderer (~373.6KB gzip) into the bundle.
 */

import * as echarts from "echarts/core";
import { BarChart, HeatmapChart, LineChart, PieChart, ScatterChart } from "echarts/charts";
import {
  DatasetComponent,
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
  TransformComponent,
  VisualMapComponent,
} from "echarts/components";
import { LabelLayout, UniversalTransition } from "echarts/features";
import { CanvasRenderer } from "echarts/renderers";

let registered = false;

/** Register the FACET chart kit once per page. Safe to call repeatedly. */
export function useFacetCharts(): void {
  if (registered) return;
  echarts.use([
    LineChart,
    BarChart,
    PieChart,
    ScatterChart,
    HeatmapChart,
    GridComponent,
    TooltipComponent,
    LegendComponent,
    TitleComponent,
    DatasetComponent,
    TransformComponent,
    VisualMapComponent,
    LabelLayout,
    UniversalTransition,
    CanvasRenderer,
  ]);
  registered = true;
}

export { echarts };
export type { EChartsType } from "echarts/core";
