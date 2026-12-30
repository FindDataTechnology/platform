export type ChartType = "line" | "bar" | "pie" | "scatter" | "heatmap";

export interface ChartSeries {
  name?: string;
  data: Array<number | null>;
}

export interface PieDatum {
  name: string;
  value: number;
}

export type HeatCell = [number, number, number];

export interface ChartInput {
  type: ChartType;
  categories?: string[];
  data?: Array<number | PieDatum | HeatCell> | PieDatum[];
  series?: ChartSeries[];
  stacked?: boolean;
  smooth?: boolean;
  showLegend?: boolean;
  yName?: string;
  xCategories?: string[];
  yCategories?: string[];
}

export interface ChartGeometry {
  width?: number;
  height?: number;
  padding?: number;
}

export const REGISTERED_CHARTS: ChartType[];

export class ChartRegistrationError extends Error {
  code: "MISSING_CHART_REGISTRATION";
  type: string;
}

export function assertRegistered(type: string): ChartType;
export function buildChartOption(input?: Partial<ChartInput>): Record<string, unknown>;
export function sparklinePath(values: readonly number[], geometry?: ChartGeometry): string;
export interface SparklinePoint {
  x: number;
  y: number;
}
export function sparklinePoints(values: readonly number[], geometry?: ChartGeometry): SparklinePoint[];
export function sparklineAreaPath(values: readonly number[], geometry?: ChartGeometry): string;
export function sparklineDirection(values: readonly number[]): "up" | "down" | "neutral";
export function applySeriesText<T extends object>(option: T, tokens: Record<string, unknown>): T;
