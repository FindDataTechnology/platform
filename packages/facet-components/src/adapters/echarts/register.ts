/**
 * ECharts registration (core set) — the single place that decides which ECharts
 * modules ship *by default*.
 *
 * Imported dynamically (`await import("./register")`) by the Chart wrapper, so a
 * page that never draws a chart never downloads ECharts at all. The default set is
 * deliberately the cheap one: line / bar / pie / scatter, a grid, a legend and a
 * tooltip. Anything heavier (heatmap + visualMap) lives in `register-heatmap.ts`
 * and is registered only when a widget actually asks for it — measured at 377KB
 * gzip for the combined set versus the surface budget's 260KB.
 *
 * Never import the whole package here: `import * as echarts from "echarts"` would
 * pull every chart, component and renderer (~373.6KB gzip) into the bundle.
 */

import * as echarts from "echarts/core";
import { BarChart, LineChart, PieChart, ScatterChart } from "echarts/charts";
import { GridComponent, LegendComponent, TooltipComponent } from "echarts/components";
import { LabelLayout } from "echarts/features";
import { CanvasRenderer } from "echarts/renderers";

import { ECHARTS_THEME_NAME, echartsTheme } from "../../theme-bridge/index.mjs";

let registered = false;

/** Register the FACET chart core once per page. Safe to call repeatedly. */
export function useFacetCharts(): void {
  if (registered) return;
  echarts.use([
    LineChart,
    BarChart,
    PieChart,
    ScatterChart,
    GridComponent,
    TooltipComponent,
    LegendComponent,
    LabelLayout,
    CanvasRenderer,
  ]);
  registered = true;
}

/**
 * Register (or refresh) the FACET theme under `ECHARTS_THEME_NAME`.
 *
 * Themes are a global registry, so this is called before every init with the
 * tokens currently on screen — a colour-scheme switch then re-registers and the
 * next chart picks it up. Tokens must already be engine-safe (`resolveTokens`).
 */
export function ensureFacetTheme(tokens: Record<string, string>): string {
  echarts.registerTheme(ECHARTS_THEME_NAME, echartsTheme(tokens) as Record<string, unknown>);
  return ECHARTS_THEME_NAME;
}

export { ECHARTS_THEME_NAME, echarts };
export type { EChartsType } from "echarts/core";
