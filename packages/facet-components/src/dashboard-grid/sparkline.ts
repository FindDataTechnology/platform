/**
 * Sparkline geometry — one implementation lives in the chart adapter
 * (`adapters/echarts/options.mjs`), and the KPI card's geometry exports stay
 * here for existing callers. No chart engine is imported for a 60×20 line.
 */

export {
  sparklineAreaPath,
  sparklineDirection,
  sparklinePath,
  sparklinePoints,
} from "../adapters/echarts/options.mjs";
export type { SparklinePoint, ChartGeometry as SparklineGeometry } from "../adapters/echarts/options.mjs";
