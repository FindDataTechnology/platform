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
export function sparklinePath(values: number[], geometry?: ChartGeometry): string;
