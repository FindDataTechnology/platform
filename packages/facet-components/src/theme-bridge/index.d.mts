export interface FacetTokens {
  [name: string]: string | undefined;
}

export function parseTokens(cssText: string): Record<string, string>;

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
