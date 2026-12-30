/**
 * Theme bridge — the only place that knows upstream theme field names.
 *
 * `--fc-*` CSS variables are the single source of truth for appearance. Upstream
 * libraries (charts, canvases, terminal, syntax highlighting) each want their own
 * theme object, so this module translates tokens into those objects and nowhere
 * else is allowed to. Business code that writes a colour literal into an upstream
 * theme field is caught by `lintThemeHardcoding`.
 */

/** Parse `--fc-<name>: <value>` declarations into a plain token map. */
export function parseTokens(cssText) {
  const tokens = {};
  const re = /--fc-([a-z0-9-]+)\s*:\s*([^;]+);/g;
  for (const match of cssText.matchAll(re)) {
    tokens[match[1]] = match[2].trim();
  }
  return tokens;
}

function need(tokens, name, fallback) {
  const value = tokens?.[name];
  if (value === undefined && fallback === undefined) {
    throw new Error(`theme token "--fc-${name}" is missing; declare it in the host stylesheet`);
  }
  return value ?? fallback;
}

const SERIES_SLOTS = ["primary", "info", "success", "warning", "destructive"];

/** ECharts option theme (pass to `init(el, theme)` or merge into setOption). */
export function echartsTheme(tokens) {
  const text = need(tokens, "color-text");
  const muted = tokens?.["color-text-muted"] ?? text;
  const border = tokens?.["color-border"] ?? muted;
  const series = SERIES_SLOTS.map((slot) => tokens?.[`color-${slot}`]).filter(Boolean);
  return {
    color: series.length ? series : [text],
    backgroundColor: "transparent",
    textStyle: { color: text, fontFamily: tokens?.["font-family"] ?? "inherit" },
    animation: false,
    axisLine: { lineStyle: { color: border } },
    axisTick: { lineStyle: { color: border } },
    axisLabel: { color: muted },
    splitLine: { lineStyle: { color: border, type: "dashed" } },
    tooltip: {
      backgroundColor: tokens?.["color-surface-raised"] ?? tokens?.["color-surface"] ?? "transparent",
      borderColor: border,
      textStyle: { color: text },
    },
    legend: { textStyle: { color: muted } },
  };
}

/** React Flow / canvas theme: node, edge and background colours. */
export function xyflowTheme(tokens) {
  return {
    background: need(tokens, "color-surface"),
    node: {
      background: need(tokens, "color-surface-raised"),
      border: need(tokens, "color-border-strong", need(tokens, "color-border")),
      color: need(tokens, "color-text"),
    },
    edge: { stroke: need(tokens, "color-border-strong", need(tokens, "color-border")), label: need(tokens, "color-text-muted") },
    selection: { outline: need(tokens, "color-primary") },
  };
}

/** Shiki theme: the values shiki needs to colour tokens. */
export function shikiTheme(tokens, mode = "light") {
  return {
    name: `facet-${mode}`,
    type: mode,
    colors: { background: need(tokens, "color-surface"), foreground: need(tokens, "color-text") },
    accent: need(tokens, "color-primary"),
  };
}

/** xterm.js theme object. */
export function xtermTheme(tokens) {
  return {
    background: need(tokens, "color-surface"),
    foreground: need(tokens, "color-text"),
    cursor: need(tokens, "color-primary"),
    selectionBackground: need(tokens, "color-primary-soft", need(tokens, "color-surface-hover")),
    black: need(tokens, "color-text"),
    brightBlack: need(tokens, "color-text-muted"),
  };
}

const UPSTREAM_IMPORT = /from\s+["'](echarts|@xyflow\/react|@xterm\/xterm|shiki|prismjs)[^"']*["']/;
const COLOUR_LITERAL = /(?:#(?:[0-9a-fA-F]{3}){1,2}\b|rgba?\([^)]*\))/g;

/**
 * Flag colour literals inside files that drive an upstream theme.
 * Tokens live in one stylesheet; an upstream component holding `#2563eb` is a
 * divergence that will never follow a theme change.
 */
export function lintThemeHardcoding(files) {
  const hits = [];
  for (const { file, source } of files) {
    if (!UPSTREAM_IMPORT.test(source)) continue;
    const matches = [...source.matchAll(COLOUR_LITERAL)].map((match) => match[0]);
    if (matches.length === 0) continue;
    hits.push({
      code: "THEME_HARDCODED",
      file,
      values: [...new Set(matches)],
      message: `${file}: colour literal(s) ${[...new Set(matches)].join(", ")} inside an upstream-theme module — read them from --fc-* tokens instead`,
    });
  }
  return hits;
}
