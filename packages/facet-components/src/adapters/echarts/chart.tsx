/**
 * `<Chart>` — the only way a FACET surface draws a chart.
 *
 * Responsibilities kept deliberately small: mount/dispose, resize, theme from
 * tokens, and the three honest states (loading / empty / error). The option itself
 * comes from `options.mjs`, which is pure and testable without ECharts; ECharts
 * arrives through a dynamic `import("./register")`, so the engine is only
 * downloaded by surfaces that actually render a chart.
 *
 * A chart type outside REGISTERED_CHARTS renders an unsupported state — never a
 * silent fallback to the whole engine.
 */

import { useEffect, useRef, type CSSProperties } from "react";

import { EmptyState, ErrorState, LoadingState } from "../../ui-states/index";
import { buildChartOption, ChartRegistrationError, type ChartInput } from "./options.mjs";
import { echartsTheme, parseTokens } from "../../theme-bridge/index.mjs";

type EChartsInstance = {
  setOption: (option: unknown, notMerge?: boolean) => void;
  resize: () => void;
  dispose: () => void;
  on: (event: string, handler: (params: unknown) => void) => void;
};

export interface ChartProps extends ChartInput {
  height?: number | string;
  loading?: boolean;
  error?: string | null;
  empty?: string | null;
  onPointClick?: (point: { name?: string; value?: unknown; seriesName?: string }) => void;
  testId?: string;
  ariaLabel?: string;
}

function readTokens(): Record<string, string> {
  if (typeof window === "undefined") return {};
  return parseTokens(toCssText(getComputedStyle(document.documentElement)));
}

function toCssText(style: CSSStyleDeclaration): string {
  const parts: string[] = [];
  for (let index = 0; index < style.length; index += 1) {
    const name = style.item(index);
    if (name.startsWith("--fc-")) parts.push(`${name}: ${style.getPropertyValue(name)};`);
  }
  return parts.join("\n");
}

export function Chart({
  height = 240,
  loading = false,
  error = null,
  empty = null,
  onPointClick,
  testId = "facet-chart",
  ariaLabel,
  ...input
}: ChartProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<EChartsInstance | null>(null);
  const hasData = input.type === "pie" ? Boolean(input.data?.length) : Boolean(input.data?.length || input.series?.length);
  const blocked = Boolean(loading) || Boolean(error) || Boolean(empty) || !hasData;

  let option: unknown = null;
  let registrationError: string | null = null;
  try {
    option = buildChartOption(input);
  } catch (cause) {
    registrationError =
      cause instanceof ChartRegistrationError ? `${cause.code}: ${cause.message}` : String(cause);
  }

  useEffect(() => {
    if (blocked || registrationError || !hostRef.current) return undefined;
    let disposed = false;

    void (async () => {
      const { echarts, useFacetCharts } = await import("./register");
      useFacetCharts();
      if (disposed || !hostRef.current) return;
      const instance = echarts.init(hostRef.current, undefined, { renderer: "canvas" }) as unknown as EChartsInstance;
      chartRef.current = instance;
      instance.setOption({ ...(option as object), ...echartsTheme(readTokens()) }, true);
      if (onPointClick) {
        instance.on("click", (params) => {
          const point = params as { name?: string; value?: unknown; seriesName?: string };
          onPointClick({ name: point.name, value: point.value, seriesName: point.seriesName });
        });
      }

      const observer = new ResizeObserver(() => instance.resize());
      observer.observe(hostRef.current);
      return () => observer.disconnect();
    })();

    return () => {
      disposed = true;
      chartRef.current?.dispose();
      chartRef.current = null;
    };
  }, [blocked, registrationError, JSON.stringify(option), onPointClick]);

  const frame: CSSProperties = {
    height: typeof height === "number" ? `${height}px` : height,
    width: "100%",
    position: "relative",
  };

  if (loading) return <div style={frame} data-testid={testId}><LoadingState type="chart" minHeight={height} /></div>;
  if (error) return <div style={frame} data-testid={testId}><ErrorState message={error} /></div>;
  if (registrationError)
    return (
      <div style={frame} data-testid={testId}>
        <ErrorState message={registrationError} code="MISSING_CHART_REGISTRATION" />
      </div>
    );
  if (empty || !hasData)
    return (
      <div style={frame} data-testid={testId}>
        <EmptyState description={empty ?? "暂无数据"} />
      </div>
    );

  return (
    <div
      ref={hostRef}
      style={frame}
      role="img"
      aria-label={ariaLabel ?? `${input.type} chart`}
      data-testid={testId}
    />
  );
}
