/**
 * `<ChartOption>` — renders an *authored* ECharts option object.
 *
 * `<Chart>` is the default: a FACET widget describes data and the adapter builds
 * the option. This entry point exists for the one case that cannot be described
 * that way — a chart option that arrives as data at runtime (a model-authored
 * ```echarts fence in chat, a saved dashboard snapshot, an imported report).
 * Before it existed, every host wrote its own adapter: 壹座's `EChart.tsx`
 * registered its own module set, its own dark theme and its own tooltip strip,
 * which is exactly the duplicate-engine debt the supply registry forbids.
 *
 * Same engine, same theme, same registration set as `<Chart>`; the only extra
 * rule is the sanitizer: a raw option is untrusted data, so anything ECharts
 * would render as HTML (`tooltip.formatter` / `tooltip.extraCssText`) is removed
 * before `setOption`.
 */

import { useEffect, useRef, type CSSProperties } from "react";

import { applySeriesText } from "./options.mjs";
import { useFacetTokens } from "./tokens";

type EChartsInstance = {
  setOption: (option: unknown, notMerge?: boolean) => void;
  resize: () => void;
  dispose: () => void;
};

export interface ChartOptionProps {
  /** Raw ECharts option (untrusted: sanitized before it reaches the engine). */
  option: object;
  height?: number | string;
  className?: string;
  testId?: string;
  ariaLabel?: string;
}

/** Strip any option field ECharts would render as HTML. */
function sanitize(node: unknown): void {
  if (!node || typeof node !== "object") return;
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (key === "tooltip" && value && typeof value === "object") {
      const tooltip = value as Record<string, unknown>;
      delete tooltip.formatter;
      delete tooltip.extraCssText;
    }
    sanitize(value);
  }
}

function safeOption(option: object): object {
  try {
    const clone = structuredClone(option);
    sanitize(clone);
    return clone;
  } catch {
    // Non-cloneable option (functions/cycles): fall back to the original minus
    // the HTML surfaces we can still reach.
    sanitize(option);
    return option;
  }
}

export function ChartOption({
  option,
  height,
  className,
  testId = "facet-chart-option",
  ariaLabel,
}: ChartOptionProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const tokens = useFacetTokens();
  const themeKey = JSON.stringify(tokens);
  const painted = applySeriesText(safeOption(option), tokens);
  const optionKey = JSON.stringify(painted);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 重建实例只认序列化触发键（optionKey/tokens/themeKey…）；painted 与 tokens 是对象，直接进依赖会让每次父渲染都重 init，setOption 读的是当次快照。
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    let disposed = false;
    let instance: EChartsInstance | null = null;
    let observer: ResizeObserver | null = null;

    void (async () => {
      const { echarts, ensureFacetTheme, useFacetCharts } = await import("./register");
      // biome-ignore lint/correctness/useHookAtTopLevel: useFacetCharts 是 register 里的按需注册函数（名字带 use 不是 hook），必须在动态 import 之后调用。
      useFacetCharts();
      if (disposed || !hostRef.current) return;
      // Empty token set (host did not import tokens.css) keeps the stock palette
      // rather than registering a theme with no colours.
      const theme = themeKey === "{}" ? undefined : ensureFacetTheme(tokens);
      instance = echarts.init(hostRef.current, theme, { renderer: "canvas" }) as unknown as EChartsInstance;
      instance.setOption(painted, true);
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
    // `painted`/`tokens` are captured per render; the keys are their stable
    // serialisations, so the chart re-inits exactly when the pixels change.
  }, [themeKey, optionKey]);

  const frame: CSSProperties =
    height === undefined
      ? { width: "100%", position: "relative" }
      : { height: typeof height === "number" ? `${height}px` : height, width: "100%", position: "relative" };

  return (
    <div
      ref={hostRef}
      style={frame}
      className={className}
      role="img"
      aria-label={ariaLabel ?? "chart"}
      data-testid={testId}
    />
  );
}
