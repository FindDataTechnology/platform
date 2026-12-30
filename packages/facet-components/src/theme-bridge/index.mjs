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

/* ───────────────────────── token → engine-safe value ───────────────────────
 * Tokens are authored as CSS expressions: `light-dark(oklch(...), oklch(...))`,
 * `color-mix(...)`, `calc(...)`. Chart engines cannot read any of those — ECharts'
 * own colour parser only understands hex/rgb/hsl and otherwise silently falls back
 * to grey. So the bridge converts colour tokens to concrete `#rrggbb` /
 * `rgba()` values before they reach the engine, and leaves other tokens alone.
 *
 * The conversion has to happen through the browser (colour maths is not
 * re-implemented here): a hidden probe element resolves `light-dark()` against
 * the page's active `color-scheme`, then a 1×1 canvas turns the result into sRGB
 * bytes. Outside a document (SSR, node tests) the raw value is returned, so this
 * module stays importable in a bare checkout.
 */

const COLOUR_EXPRESSION =
  /^(?:#|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|light-dark|color-mix)\(|transparent$|currentcolor$)/i;

export function isColourExpression(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && COLOUR_EXPRESSION.test(trimmed);
}

let probeElement = null;
let canvasContext = null;
const resolvedColourCache = new Map();

function probe() {
  if (typeof document === "undefined" || !document.body) return null;
  if (probeElement && probeElement.isConnected) return probeElement;
  probeElement = document.createElement("span");
  probeElement.setAttribute("aria-hidden", "true");
  probeElement.style.cssText =
    "position:absolute;left:-9999px;top:0;width:0;height:0;visibility:hidden;pointer-events:none";
  document.body.appendChild(probeElement);
  return probeElement;
}

/** `light-dark()` / `color-mix()` need a document with a colour-scheme to resolve. */
function resolveAgainstDocument(value) {
  const element = probe();
  if (!element) return value;
  element.style.color = "";
  element.style.color = value;
  return getComputedStyle(element).color || value;
}

function toEngineColour(value) {
  const cached = resolvedColourCache.get(value);
  if (cached) return cached;
  if (typeof document === "undefined") return value;
  if (!canvasContext) {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    canvasContext = canvas.getContext("2d", { willReadFrequently: true });
  }
  if (!canvasContext) return value;
  canvasContext.clearRect(0, 0, 1, 1);
  canvasContext.fillStyle = "#000";
  canvasContext.fillStyle = value;
  canvasContext.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = canvasContext.getImageData(0, 0, 1, 1).data;
  const output =
    a === 0
      ? "transparent"
      : a === 255
        ? `#${[r, g, b].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`
        : `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
  resolvedColourCache.set(value, output);
  return output;
}

/** One colour token value → a literal the chart engine can parse. */
export function resolveColour(value) {
  return toEngineColour(resolveAgainstDocument(String(value).trim()));
}

/**
 * Resolve a whole token map. Colour tokens become engine-safe literals; every
 * other token (font stacks, radii, spacing) passes through untouched.
 */
export function resolveTokens(tokens) {
  const resolved = {};
  for (const [name, value] of Object.entries(tokens ?? {})) {
    resolved[name] = isColourExpression(value) ? resolveColour(value) : value;
  }
  return resolved;
}

const SERIES_SLOTS = ["primary", "info", "success", "warning", "destructive"];

/** Registered theme name — charts init with this, never with a per-call blob. */
export const ECHARTS_THEME_NAME = "facet";

/**
 * ECharts *theme* object (for `echarts.registerTheme(name, theme)`).
 *
 * A theme is not an option: axis styling lives under `categoryAxis` / `valueAxis`
 * blocks, and root-level `axisLabel` / `splitLine` / `axisLine` are ignored by the
 * engine. Passing an option-shaped blob to `init()`'s theme slot is how charts end
 * up silently grey, so the shape here mirrors what ECharts actually reads.
 *
 * Colours must already be engine-safe (run `resolveTokens` first).
 */
export function echartsTheme(tokens) {
  const text = need(tokens, "color-text");
  const muted = tokens?.["color-text-muted"] ?? text;
  const border = tokens?.["color-border"] ?? muted;
  const surface = tokens?.["color-surface"] ?? "transparent";
  const raised = tokens?.["color-surface-raised"] ?? surface;
  const rawSeries = SERIES_SLOTS.map((slot) => tokens?.[`color-${slot}`]).filter(Boolean);
  /* Slots can alias each other (`--fc-color-info` is `var(--primary)` in tokens.css),
     which would hand every series the same colour. Keep first occurrence only. */
  const series = [...new Set(rawSeries)];
  const axis = {
    axisLine: { lineStyle: { color: border } },
    axisTick: { lineStyle: { color: border } },
    axisLabel: { color: muted },
    nameTextStyle: { color: muted },
    splitLine: { lineStyle: { color: border, type: "dashed" } },
    splitArea: { areaStyle: { color: [surface, raised] } },
  };
  return {
    color: series.length ? series : [text],
    backgroundColor: "transparent",
    textStyle: { color: text, fontFamily: tokens?.["font-family"] ?? "inherit" },
    animation: false,
    categoryAxis: axis,
    valueAxis: axis,
    logAxis: axis,
    timeAxis: axis,
    legend: { textStyle: { color: muted } },
    tooltip: { backgroundColor: raised, borderColor: border, textStyle: { color: text } },
    visualMap: { textStyle: { color: muted } },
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
