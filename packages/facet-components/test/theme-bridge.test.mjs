import test from "node:test";
import assert from "node:assert/strict";

import {
  echartsTheme,
  isColourExpression,
  lintThemeHardcoding,
  parseTokens,
  resolveColour,
  resolveTokens,
  shikiTheme,
  xtermTheme,
  xyflowTheme,
} from "../src/theme-bridge/index.mjs";

const lightCss = `
  :root {
    --fc-color-text: #111827;
    --fc-color-text-muted: #6b7280;
    --fc-color-border: #e5e7eb;
    --fc-color-border-strong: #d1d5db;
    --fc-color-surface: #ffffff;
    --fc-color-surface-raised: #f9fafb;
    --fc-color-surface-hover: #f3f4f6;
    --fc-color-primary: #2563eb;
    --fc-color-primary-soft: #dbeafe;
    --fc-color-info: #0ea5e9;
    --fc-color-success: #16a34a;
    --fc-color-warning: #d97706;
    --fc-color-destructive: #dc2626;
    --fc-font-family: Inter, sans-serif;
  }
`;

const dark = {
  "color-text": "#f9fafb",
  "color-text-muted": "#9ca3af",
  "color-border": "#374151",
  "color-border-strong": "#4b5563",
  "color-surface": "#0b1220",
  "color-surface-raised": "#111827",
  "color-surface-hover": "#1f2937",
  "color-primary": "#60a5fa",
  "color-primary-soft": "#1e3a8a",
  "color-info": "#38bdf8",
  "color-success": "#4ade80",
  "color-warning": "#fbbf24",
  "color-destructive": "#f87171",
  "font-family": "Inter, sans-serif",
};

const light = parseTokens(lightCss);

test("light and dark token sets drive different upstream themes", () => {
  const lightTheme = echartsTheme(light);
  const darkTheme = echartsTheme(dark);
  assert.notEqual(lightTheme.textStyle.color, darkTheme.textStyle.color);
  assert.notEqual(lightTheme.categoryAxis.axisLine.lineStyle.color, darkTheme.categoryAxis.axisLine.lineStyle.color);
  assert.equal(lightTheme.color.length, 5, "five series slots come from tokens, not from a palette constant");
  assert.equal(shikiTheme(light, "light").type, "light");
  assert.equal(shikiTheme(dark, "dark").colors.background, dark["color-surface"]);
});

test("every upstream colour traces back to a token, none is baked in", () => {
  const theme = echartsTheme(light);
  const tokenValues = new Set(Object.values(light));
  assert.ok(tokenValues.has(theme.textStyle.color));
  assert.ok(tokenValues.has(theme.valueAxis.axisLabel.color));
  assert.ok(tokenValues.has(theme.categoryAxis.splitLine.lineStyle.color));
  for (const slot of theme.color) assert.ok(tokenValues.has(slot), `${slot} is not a token value`);

  const flow = xyflowTheme(light);
  assert.equal(flow.background, light["color-surface"]);
  assert.equal(flow.node.border, light["color-border-strong"]);

  const terminal = xtermTheme(light);
  assert.equal(terminal.cursor, light["color-primary"]);
});

test("THEME_HARDCODED: colour literals in an upstream-theme module are flagged", () => {
  const hits = lintThemeHardcoding([
    {
      file: "web/src/charts/TrendChart.tsx",
      source: `import * as echarts from "echarts/core";\nconst theme = { axisLine: { lineStyle: { color: "#2563eb" } }, splitLine: { lineStyle: { color: "rgba(0,0,0,0.1)" } } };`,
    },
    {
      file: "web/src/components/Foo.tsx",
      source: `export const Foo = () => null; // no upstream theme here`,
    },
  ]);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].code, "THEME_HARDCODED");
  assert.equal(hits[0].file, "web/src/charts/TrendChart.tsx");
  assert.deepEqual(hits[0].values.sort(), ["#2563eb", "rgba(0,0,0,0.1)"]);
});

test("a missing token fails loudly instead of falling back to grey", () => {
  assert.throws(() => echartsTheme({}), /--fc-color-text/);
  const tolerant = echartsTheme({ "color-text": "#000" });
  assert.equal(tolerant.valueAxis.axisLabel.color, "#000", "optional tokens fall back to a neighbouring token");
});

test("the theme is theme-shaped: axis styling lives under the axis blocks, never at the root", () => {
  /* ECharts ignores root-level axisLine/axisLabel/splitLine — an option-shaped blob
     passed as a theme silently greys every chart, which is exactly what a host
     render caught. Guard the shape so it cannot regress. */
  const theme = echartsTheme(light);
  for (const legacy of ["axisLine", "axisTick", "axisLabel", "splitLine"]) {
    assert.equal(legacy in theme, false, `root-level "${legacy}" is ignored by ECharts; put it under the axis blocks`);
  }
  for (const axis of ["categoryAxis", "valueAxis", "logAxis", "timeAxis"]) {
    assert.ok(theme[axis], `${axis} must exist so every axis type inherits the tokens`);
    assert.equal(theme[axis].axisLabel.color, light["color-text-muted"]);
  }
});

test("aliased colour slots collapse instead of painting every series the same", () => {
  /* tokens.css maps --fc-color-info onto --primary, so a naive five-slot palette
     hands series 1 and 2 identical colours. */
  const aliased = { ...light, "color-info": light["color-primary"] };
  const theme = echartsTheme(aliased);
  assert.equal(new Set(theme.color).size, theme.color.length, "palette entries must be distinct");
  assert.equal(theme.color.filter((slot) => slot === light["color-primary"]).length, 1);
});

test("colour expressions are recognised, and resolving them without a document is a no-op", () => {
  assert.equal(isColourExpression("light-dark(oklch(0.5 0 0), oklch(0.9 0 0))"), true);
  assert.equal(isColourExpression("color-mix(in oklab, var(--primary) 12%, transparent)"), true);
  assert.equal(isColourExpression("#2563eb"), true);
  assert.equal(isColourExpression("ui-monospace, Menlo, monospace"), false);
  assert.equal(isColourExpression("calc(0.625rem * 0.6)"), false);

  /* node has no document: the bridge must hand values through untouched rather
     than throw, so option fixtures stay testable in a bare checkout. */
  const resolved = resolveTokens({ "color-text": "light-dark(oklch(0.2 0 0), oklch(0.9 0 0))", "radius-sm": "calc(1rem * 0.6)" });
  assert.equal(resolved["color-text"], "light-dark(oklch(0.2 0 0), oklch(0.9 0 0))");
  assert.equal(resolved["radius-sm"], "calc(1rem * 0.6)");
  assert.equal(resolveColour("#2563eb"), "#2563eb");
});
