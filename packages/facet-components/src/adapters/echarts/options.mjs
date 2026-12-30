/**
 * Chart option building — pure data, zero dependencies.
 *
 * Kept apart from the React wrapper on purpose: "what option does this widget
 * produce" is the part that must be reviewed, tested and diffed; "how is it
 * mounted" is the part that may be swapped. Nothing here imports ECharts, so it
 * is testable in a bare checkout and usable server-side for option fixtures.
 *
 * Only the chart types listed in REGISTERED_CHARTS exist. A wrapper that mounts
 * ECharts registers exactly these; anything else is an honest failure state
 * (MISSING_CHART_REGISTRATION), never a silent whole-package fallback.
 */

export const REGISTERED_CHARTS = ["line", "bar", "pie", "scatter", "heatmap"];

export class ChartRegistrationError extends Error {
  constructor(type) {
    super(
      `chart type "${type}" is not registered; registered types: ${REGISTERED_CHARTS.join(", ")}`
    );
    this.name = "ChartRegistrationError";
    this.code = "MISSING_CHART_REGISTRATION";
    this.type = type;
  }
}

export function assertRegistered(type) {
  if (!REGISTERED_CHARTS.includes(type)) throw new ChartRegistrationError(type);
  return type;
}

const isFiniteNumber = (value) => typeof value === "number" && Number.isFinite(value);

function numericSeries(values) {
  return values.map((value) => (isFiniteNumber(value) ? value : null));
}

/** Cartesian charts share axis + tooltip plumbing; only the series type differs. */
function cartesianOption({ type, categories, series, stacked, smooth, showLegend, yName }) {
  const list = series?.length ? series : [{ name: "value", data: [] }];
  return {
    grid: { left: 8, right: 8, top: showLegend ? 32 : 12, bottom: 8, containLabel: true },
    tooltip: { trigger: "axis" },
    ...(showLegend && list.length > 1 ? { legend: { show: true, top: 0 } } : {}),
    xAxis: {
      type: "category",
      data: categories ?? [],
      boundaryGap: type !== "line" && type !== "scatter",
      axisTick: { show: false },
    },
    yAxis: {
      type: "value",
      name: yName,
      splitLine: { show: true },
    },
    series: list.map((entry) => ({
      name: entry.name ?? "value",
      type,
      data: numericSeries(entry.data ?? []),
      ...(stacked ? { stack: "total" } : {}),
      ...(type === "line" && smooth ? { smooth: true } : {}),
      ...(type === "line" ? { showSymbol: false } : {}),
    })),
  };
}

/**
 * Build an ECharts option for one widget.
 * `data` is the single-series shorthand; `series` overrides it for multi-series.
 */
export function buildChartOption(input = {}) {
  const { type, categories, data, series, stacked, smooth, showLegend, yName, xCategories, yCategories } = input;
  assertRegistered(type);

  if (type === "pie") {
    const rows = (series?.[0]?.data ?? data ?? []).filter((row) => row && isFiniteNumber(row.value));
    return {
      tooltip: { trigger: "item" },
      ...(showLegend ? { legend: { show: true, bottom: 0 } } : {}),
      series: [
        {
          type: "pie",
          radius: ["48%", "72%"],
          avoidLabelOverlap: true,
          /* `alignTo: "edge"` + `edgeDistance` is what keeps outside labels inside the
             canvas: without it a label on the right-hand slice is drawn past the box and
             arrives as "…". `width` caps the text so one long category name cannot push
             its neighbours out. */
          labelLayout: { hideOverlap: true },
          label: {
            show: rows.length <= 8,
            formatter: "{b}\n{d}%",
            alignTo: "edge",
            edgeDistance: 4,
            width: 90,
            overflow: "truncate",
          },
          labelLine: { length: 8, length2: 6, smooth: true },
          data: rows.map((row) => ({ name: row.name, value: row.value })),
        },
      ],
    };
  }

  if (type === "heatmap") {
    const cells = (data ?? []).filter((cell) => Array.isArray(cell) && cell.length === 3 && isFiniteNumber(cell[2]));
    const values = cells.map((cell) => cell[2]);
    return {
      tooltip: { position: "top" },
      /* The legend sits to the right of the grid: under it, it overlaps the
         category labels and every cell ends up half-covered. */
      grid: { left: 8, right: 64, top: 12, bottom: 12, containLabel: true },
      xAxis: { type: "category", data: xCategories ?? [], splitArea: { show: true } },
      yAxis: { type: "category", data: yCategories ?? [], splitArea: { show: true } },
      visualMap: {
        min: values.length ? Math.min(...values) : 0,
        max: values.length ? Math.max(...values) : 1,
        calculable: true,
        orient: "vertical",
        right: 4,
        top: "middle",
        itemWidth: 12,
        itemHeight: 96,
      },
      series: [{ type: "heatmap", data: cells, label: { show: false } }],
    };
  }

  return cartesianOption({
    type,
    categories,
    series: series ?? (data ? [{ name: yName ?? "value", data }] : []),
    stacked,
    smooth,
    showLegend,
    yName,
  });
}

/**
 * Series-label text styling that the theme cannot deliver.
 *
 * `registerTheme()` styles axes, legend and tooltip, but a series' own label keeps the
 * engine default: fill `#333` plus a white outline. In light mode that reads as normal
 * dark text, so the bug is invisible — in dark mode it arrives as dark glyphs wearing a
 * white halo (the "hollow" pie labels). Labels are therefore coloured here, from the
 * tokens actually on screen, and the outline is switched off. An explicit label colour
 * from the caller still wins.
 */
export function applySeriesText(option, tokens) {
  const text = tokens?.["color-text"];
  if (!option || !text) return option;
  const series = Array.isArray(option.series) ? option.series : option.series ? [option.series] : [];
  for (const item of series) {
    if (!item || typeof item !== "object") continue;
    item.label = { color: text, textBorderWidth: 0, ...(item.label ?? {}) };
    item.emphasis = {
      ...(item.emphasis ?? {}),
      label: { color: text, textBorderWidth: 0, ...(item.emphasis?.label ?? {}) },
    };
  }
  return option;
}

/**
 * Inline sparkline geometry for the KPI card: ~1KB of maths instead of a chart
 * engine. One implementation serves both `<Sparkline>` and the dashboard grid.
 */
export function sparklinePoints(values, geometry = {}) {
  const width = geometry.width ?? 60;
  const height = geometry.height ?? 20;
  const padding = geometry.padding ?? 1;
  const clean = (values ?? []).filter(isFiniteNumber);
  if (clean.length === 0) return [];

  const innerW = Math.max(0, width - padding * 2);
  const innerH = Math.max(0, height - padding * 2);
  const min = Math.min(...clean);
  const max = Math.max(...clean);
  const span = max - min;

  return clean.map((value, index) => {
    const x = clean.length === 1 ? padding + innerW / 2 : padding + (index / (clean.length - 1)) * innerW;
    const ratio = span === 0 ? 0.5 : (value - min) / span;
    const y = padding + innerH - ratio * innerH;
    return { x: round(x), y: round(y) };
  });
}

/** `M0,10 L...` — the line itself. */
export function sparklinePath(values, geometry = {}) {
  const points = sparklinePoints(values, geometry);
  if (points.length === 0) return "";
  if (points.length === 1) {
    const point = points[0];
    return `M${point.x},${point.y} L${point.x},${point.y}`;
  }
  return points.map((point, index) => `${index === 0 ? "M" : "L"}${point.x},${point.y}`).join(" ");
}

/** Closed path for a translucent area fill under the line. */
export function sparklineAreaPath(values, geometry = {}) {
  const line = sparklinePath(values, geometry);
  if (!line) return "";
  const points = sparklinePoints(values, geometry);
  const first = points[0];
  const last = points[points.length - 1];
  const height = geometry.height ?? 20;
  const padding = geometry.padding ?? 1;
  return `${line} L${last.x},${height - padding} L${first.x},${height - padding} Z`;
}

/** Up / down / neutral, from first to last — the card's trend fallback. */
export function sparklineDirection(values) {
  const clean = (values ?? []).filter(isFiniteNumber);
  if (clean.length < 2) return "neutral";
  const first = clean[0];
  const last = clean[clean.length - 1];
  if (last > first) return "up";
  if (last < first) return "down";
  return "neutral";
}

function round(value) {
  return Math.round(value * 100) / 100;
}
