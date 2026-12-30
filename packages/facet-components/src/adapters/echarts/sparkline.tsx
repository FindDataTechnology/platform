/**
 * `<Sparkline>` — the KPI card's "is this going up?" line, without a chart engine.
 *
 * Geometry comes from `sparklinePath` (pure, tested); this component only paints it
 * with token colours. It exists so nobody reaches for ECharts to draw a 60×20 line.
 */

import { useId } from "react";

import { sparklinePath } from "./options.mjs";

export interface SparklineProps {
  values: readonly number[];
  width?: number;
  height?: number;
  /** Trend colour: defaults to the primary token, or success/destructive by trend. */
  tone?: "primary" | "success" | "destructive" | "muted";
  strokeWidth?: number;
  ariaLabel?: string;
  testId?: string;
}

const TONE_VAR: Record<NonNullable<SparklineProps["tone"]>, string> = {
  primary: "var(--fc-color-primary)",
  success: "var(--fc-color-success)",
  destructive: "var(--fc-color-destructive)",
  muted: "var(--fc-color-text-muted)",
};

export function Sparkline({
  values,
  width = 60,
  height = 20,
  tone = "primary",
  strokeWidth = 1.5,
  ariaLabel = "趋势",
  testId = "facet-sparkline",
}: SparklineProps) {
  const gradientId = `fc-spark-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const path = sparklinePath(values, { width, height });
  if (!path) return null;

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={ariaLabel}
      data-testid={testId}
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={TONE_VAR[tone]} stopOpacity="0.28" />
          <stop offset="100%" stopColor={TONE_VAR[tone]} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${path} L${width - 1},${height - 1} L1,${height - 1} Z`} fill={`url(#${gradientId})`} />
      <path d={path} fill="none" stroke={TONE_VAR[tone]} strokeWidth={strokeWidth} strokeLinecap="round" />
    </svg>
  );
}
