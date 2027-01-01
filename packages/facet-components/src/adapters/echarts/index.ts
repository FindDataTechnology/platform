/**
 * FACET chart adapter — the only approved path to a chart in a FACET surface.
 *
 *   import { Chart } from "@finddatatechnology/facet-components/adapters/echarts";
 *
 * Keep the import at the surface that draws a chart: the subpath pulls ECharts,
 * so the entry chunk must never reach it synchronously.
 */

export { Chart } from "./chart";
export { ChartOption } from "./option";
export type { ChartOptionProps } from "./option";
export type { ChartProps } from "./chart";
export { Sparkline } from "./sparkline";
export type { SparklineProps } from "./sparkline";
export {
  REGISTERED_CHARTS,
  ChartRegistrationError,
  assertRegistered,
  buildChartOption,
  sparklineAreaPath,
  sparklineDirection,
  sparklinePath,
  sparklinePoints,
} from "./options.mjs";
export type { ChartInput, ChartSeries, ChartType, HeatCell, PieDatum, SparklinePoint } from "./options.mjs";
