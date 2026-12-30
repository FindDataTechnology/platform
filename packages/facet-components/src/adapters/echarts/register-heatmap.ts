/**
 * ECharts registration (heavy additions) — heatmap and its visual-map legend.
 *
 * Split out of `register.ts` on purpose: heatmap + visualMap cost roughly 90KB gzip,
 * and a dashboard that only draws trends should not pay for a calendar heatmap it
 * never renders. The Chart wrapper loads this module only when a widget's `type` is
 * `heatmap`, so the core set stays inside the dashboard budget.
 *
 * `scripts/check-chart-bundle.mjs` keeps the split honest: heatmap must be
 * registered here, must not creep back into `register.ts`, and this module must be
 * reached through a dynamic import from `chart.tsx`.
 */

import { HeatmapChart } from "echarts/charts";
import { VisualMapComponent } from "echarts/components";

import { echarts, useFacetCharts } from "./register";

let registered = false;

/** Register heatmap support on top of the core set. Safe to call repeatedly. */
export function useFacetHeatmap(): void {
  if (registered) return;
  // biome-ignore lint/correctness/useHookAtTopLevel: 这个函数名叫 useFacetHeatmap，其实是幂等注册函数（不是 React hook），不遵守 hook 调用序。
  useFacetCharts();
  echarts.use([HeatmapChart, VisualMapComponent]);
  registered = true;
}
