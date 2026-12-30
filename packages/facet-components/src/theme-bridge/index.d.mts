export interface FacetTokens {
  [name: string]: string | undefined;
}

export function parseTokens(cssText: string): Record<string, string>;

/** True for token values authored as CSS colour expressions (`light-dark()`, `oklch()`, `#hex`, …). */
export function isColourExpression(value: string): boolean;

/** Resolve one colour value to a literal a chart engine can parse (`#rrggbb` / `rgba()`). */
export function resolveColour(value: string): string;

/** Resolve colour tokens through the document; non-colour tokens pass through. */
export function resolveTokens(tokens: FacetTokens): Record<string, string>;

/** Theme name registered with ECharts; charts init with it instead of a per-call blob. */
export const ECHARTS_THEME_NAME: string;

export function echartsTheme(tokens: FacetTokens): Record<string, unknown>;
export function xyflowTheme(tokens: FacetTokens): Record<string, unknown>;
export function shikiTheme(
  tokens: FacetTokens,
  mode?: "light" | "dark"
): { name: string; type: string; colors: { background: string; foreground: string }; accent: string };
export function xtermTheme(tokens: FacetTokens): Record<string, string>;

export function lintThemeHardcoding(
  files: Array<{ file: string; source: string }>
): Array<{ code: "THEME_HARDCODED"; file: string; values: string[]; message: string }>;
