/**
 * FACET syntax-highlight adapter — the ONLY approved path to highlighted code.
 *
 *   import { highlightToHtml } from "@finddatatechnology/facet-components/adapters/highlight";
 *
 * Why an adapter and not a component import: shiki is an optional peer, and the
 * whole `shiki` entry is ~1.6MB gzip (all grammars + all themes). This module
 * keeps the kernel zero-dependency and pins the ONE fine-grained instance:
 * `shiki/core` + the oniguruma wasm engine + an explicit language list, loaded
 * on first highlight. Every surface (chat markdown, workspace editor, docs)
 * shares that instance, so a second copy can never land in a bundle.
 *
 * Dual-theme output: `defaultColor: false` emits both palettes as
 * `--shiki-light` / `--shiki-dark` custom properties per token; the token sheet
 * picks one with `light-dark()` (web/src/styles/globals.css). Flipping the theme
 * is a repaint, never a re-highlight.
 */

export const HIGHLIGHT_LANGS = [
  "typescript",
  "tsx",
  "javascript",
  "jsx",
  "python",
  "bash",
  "shellscript",
  "json",
  "markdown",
  "sql",
  "html",
  "css",
  "diff",
  "yaml",
  "go",
  "rust",
  "java",
  "c",
  "cpp",
] as const;

export type HighlightLang = (typeof HIGHLIGHT_LANGS)[number];

/** Shorthands people type in fences, edits, and file extensions. */
export const LANG_ALIAS: Record<string, HighlightLang> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  sh: "bash",
  zsh: "bash",
  md: "markdown",
  mdx: "markdown",
  yml: "yaml",
  rs: "rust",
  markup: "html",
  xml: "html",
  svg: "html",
  scss: "css",
  less: "css",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  h: "c",
};

export const LIGHT_THEME = "github-light";
export const DARK_THEME = "github-dark-dimmed";

let highlighterPromise: Promise<import("shiki/core").HighlighterCore> | null = null;

/** The one highlighter. First call pays the load; every later call reuses it. */
export function getHighlighter(): Promise<import("shiki/core").HighlighterCore> {
  if (!highlighterPromise) {
    highlighterPromise = (async () => {
      const [{ createHighlighterCore }, { createOnigurumaEngine }] = await Promise.all([
        import("shiki/core"),
        import("shiki/engine/oniguruma"),
      ]);
      return createHighlighterCore({
        themes: [import("@shikijs/themes/github-light"), import("@shikijs/themes/github-dark-dimmed")],
        langs: [
          import("@shikijs/langs/typescript"),
          import("@shikijs/langs/tsx"),
          import("@shikijs/langs/javascript"),
          import("@shikijs/langs/jsx"),
          import("@shikijs/langs/python"),
          import("@shikijs/langs/bash"),
          import("@shikijs/langs/shellscript"),
          import("@shikijs/langs/json"),
          import("@shikijs/langs/markdown"),
          import("@shikijs/langs/sql"),
          import("@shikijs/langs/html"),
          import("@shikijs/langs/css"),
          import("@shikijs/langs/diff"),
          import("@shikijs/langs/yaml"),
          import("@shikijs/langs/go"),
          import("@shikijs/langs/rust"),
          import("@shikijs/langs/java"),
          import("@shikijs/langs/c"),
          import("@shikijs/langs/cpp"),
        ],
        engine: createOnigurumaEngine(import("shiki/wasm")),
      });
    })();
  }
  return highlighterPromise;
}

/** Resolve a caller's language string to a registered grammar, or null. */
export function resolveLang(language: string | null | undefined): HighlightLang | null {
  const raw = String(language ?? "").trim().toLowerCase();
  if (!raw || raw === "text" || raw === "plaintext") return null;
  const alias = LANG_ALIAS[raw] ?? raw;
  return (HIGHLIGHT_LANGS as readonly string[]).includes(alias) ? (alias as HighlightLang) : null;
}

/**
 * Highlight `code` and return shiki's FULL `<pre>…</pre>` HTML, or null when the
 * language is not registered (callers then render plain, escaped text — an
 * unknown language is never an error worth a toast).
 */
export async function highlightToHtml(code: string, language: string): Promise<string | null> {
  const lang = resolveLang(language);
  if (!lang) return null;
  try {
    const highlighter = await getHighlighter();
    return highlighter.codeToHtml(code, {
      lang,
      themes: { light: LIGHT_THEME, dark: DARK_THEME },
      defaultColor: false,
    });
  } catch {
    return null;
  }
}

/**
 * The inner `<code>…</code>` of a shiki result, for surfaces that already own the
 * `<pre>` box (the workspace editor overlays its highlight layer on a textarea,
 * where a nested `<pre>` would break the pixel alignment).
 */
export function shikiInnerHtml(html: string): string {
  const withoutPre = html.replace(/^<pre[^>]*>/, "").replace(/<\/pre>\s*$/, "");
  return withoutPre.replace(/^<code[^>]*>/, "").replace(/<\/code>\s*$/, "");
}
