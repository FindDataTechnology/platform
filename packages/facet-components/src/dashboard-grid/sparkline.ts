/**
 * Sparkline geometry — an inline SVG path, no chart library.
 *
 * The KPI card asks one question: "is this going up?" A 60×20 polyline answers
 * it in ~1KB, where ECharts answers it in ~300KB. `values` are scaled into the
 * box with a 1px padding so the stroke is never clipped, and a flat series sits
 * on the middle line instead of dividing by zero.
 */

export interface SparklinePoint {
  x: number;
  y: number;
}

export interface SparklineGeometry {
  width?: number;
  height?: number;
  padding?: number;
}

const DEFAULTS = { width: 60, height: 20, padding: 1 };

export function sparklinePoints(
  values: readonly number[],
  geometry: SparklineGeometry = {}
): SparklinePoint[] {
  const width = geometry.width ?? DEFAULTS.width;
  const height = geometry.height ?? DEFAULTS.height;
  const padding = geometry.padding ?? DEFAULTS.padding;
  const clean = values.filter((value) => Number.isFinite(value));
  if (clean.length === 0) return [];

  const innerW = Math.max(0, width - padding * 2);
  const innerH = Math.max(0, height - padding * 2);
  const min = Math.min(...clean);
  const max = Math.max(...clean);
  const span = max - min;

  return clean.map((value, index) => {
    const x = clean.length === 1 ? padding + innerW / 2 : padding + (index / (clean.length - 1)) * innerW;
    const ratio = span === 0 ? 0.5 : (value - min) / span;
    // SVG y grows downwards; the chart must grow upwards.
    const y = padding + (1 - ratio) * innerH;
    return { x: round(x), y: round(y) };
  });
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/** `M0,10 L...` — the line itself. */
export function sparklinePath(values: readonly number[], geometry: SparklineGeometry = {}): string {
  const points = sparklinePoints(values, geometry);
  if (points.length === 0) return "";
  if (points.length === 1) {
    const point = points[0] as SparklinePoint;
    return `M${point.x},${point.y} L${point.x},${point.y}`;
  }
  return points.map((point, index) => `${index === 0 ? "M" : "L"}${point.x},${point.y}`).join(" ");
}

/** Closed path for a translucent area fill under the line. */
export function sparklineAreaPath(values: readonly number[], geometry: SparklineGeometry = {}): string {
  const line = sparklinePath(values, geometry);
  if (!line) return "";
  const points = sparklinePoints(values, geometry);
  const first = points[0] as SparklinePoint;
  const last = points[points.length - 1] as SparklinePoint;
  const height = geometry.height ?? DEFAULTS.height;
  const padding = geometry.padding ?? DEFAULTS.padding;
  return `${line} L${last.x},${height - padding} L${first.x},${height - padding} Z`;
}

/** Up / down / neutral, from first to last — the card's trend fallback. */
export function sparklineDirection(values: readonly number[]): "up" | "down" | "neutral" {
  const clean = values.filter((value) => Number.isFinite(value));
  if (clean.length < 2) return "neutral";
  const first = clean[0] as number;
  const last = clean[clean.length - 1] as number;
  if (last > first) return "up";
  if (last < first) return "down";
  return "neutral";
}
