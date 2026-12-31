/**
 * `<Chart>` — the only way a FACET surface draws a chart.
 *
 * Responsibilities kept deliberately small: mount/dispose, resize, theme from
 * tokens, and the three honest states (loading / empty / error). The option itself
 * comes from `options.mjs`, which is pure and testable without ECharts; ECharts
 * arrives through a dynamic `import("./register")`, so the engine is only
 * downloaded by surfaces that actually render a chart.
 *
 * Appearance travels one way only: `--fc-*` tokens → `resolveTokens` → a registered
 * ECharts theme → `init(el, "facet")`. The theme is never merged into the option,
 * because an option-shaped theme silently drops `legend.show` / `tooltip.trigger`
 * and greys out every series.
 *
 * A chart type outside REGISTERED_CHARTS renders an unsupported state — never a
 * silent fallback to the whole engine.
 */

import { useEffect, useRef, type CSSProperties } from "react";

import { EmptyState, ErrorState, LoadingState } from "../../ui-states/index";
import { applySeriesText, buildChartOption, ChartRegistrationError, type ChartInput } from "./options.mjs";
import { useFacetTokens } from "./tokens";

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
  const tokens = useFacetTokens();
  const hasData = input.type === "pie" ? Boolean(input.data?.length) : Boolean(input.data?.length || input.series?.length);
  const blocked = Boolean(loading) || Boolean(error) || Boolean(empty) || !hasData;

  let option: unknown = null;
  let registrationError: string | null = null;
  try {
    option = applySeriesText(buildChartOption(input), tokens);
  } catch (cause) {
    registrationError =
      cause instanceof ChartRegistrationError ? `${cause.code}: ${cause.message}` : String(cause);
  }

  const chartType = input.type;
  const themeKey = JSON.stringify(tokens);
  const optionKey = JSON.stringify(option);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 重建实例只认 {blocked, registrationError, themeKey, optionKey, onPointClick, chartType}；option 是对象，用序列化后的 optionKey 当触发键（依赖 option 本身会让每次父组件渲染都重 init），setOption 读的是挂载时的快照。
  useEffect(() => {
    const host = hostRef.current;
    if (blocked || registrationError || !host || !themeKey || themeKey === "{}") return undefined;
    let disposed = false;
    let instance: EChartsInstance | null = null;
    let observer: ResizeObserver | null = null;

    void (async () => {
      const { echarts, ensureFacetTheme, useFacetCharts } = await import("./register");
      // biome-ignore lint/correctness/useHookAtTopLevel: useFacetCharts 是 register.ts 里的按需注册函数（名字带 use 但不含 hook 语义），这里必须在动态 import 之后调用。
      useFacetCharts();
      if (chartType === "heatmap") {
        const { useFacetHeatmap } = await import("./register-heatmap");
        // biome-ignore lint/correctness/useHookAtTopLevel: 同上 —— 这是 register-heatmap 的按需注册函数，名字带 use 但不是 hook。
        useFacetHeatmap();
      }
      if (disposed || !hostRef.current) return;
      const themeName = ensureFacetTheme(JSON.parse(themeKey) as Record<string, string>);
      instance = echarts.init(hostRef.current, themeName, { renderer: "canvas" }) as unknown as EChartsInstance;
      instance.setOption(option as object, true);
      if (onPointClick) {
        instance.on("click", (params) => {
          const point = params as { name?: string; value?: unknown; seriesName?: string };
          onPointClick({ name: point.name, value: point.value, seriesName: point.seriesName });
        });
      }
      if (typeof ResizeObserver !== "undefined" && hostRef.current) {
        observer = new ResizeObserver(() => instance?.resize());
        observer.observe(hostRef.current);
      }
    })();

    return () => {
      disposed = true;
      observer?.disconnect();
      observer = null;
      instance?.dispose();
      instance = null;
    };
  }, [blocked, registrationError, themeKey, optionKey, onPointClick, chartType]);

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
        <EmptyState description={empty ?? undefined} />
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
