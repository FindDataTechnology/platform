/**
 * The `--fc-*` token reader shared by every chart entry point.
 *
 * Appearance travels one way: CSS custom properties → resolved engine-safe
 * colours. `getComputedStyle` only exposes the declarations that are actually
 * in scope, so a host that never imports `facet-tokens/tokens.css` yields `{}`
 * and the adapters fall back to the stock palette instead of drawing black.
 */

import { useEffect, useState } from "react";

import { resolveTokens } from "../../theme-bridge/index.mjs";

/** Minimal `--fc-*` reader; the parser's shape without the file parser. */
export function parseDeclarations(cssText: string): Record<string, string> {
  const tokens: Record<string, string> = {};
  for (const match of cssText.matchAll(/--fc-([a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    const name = match[1];
    const value = match[2];
    if (name && value) tokens[name] = value.trim();
  }
  return tokens;
}

/** Tokens currently in effect, resolved to engine-safe values (`#rrggbb`). */
export function readFacetTokens(): Record<string, string> {
  if (typeof window === "undefined") return {};
  const declared: string[] = [];
  const style = getComputedStyle(document.documentElement);
  for (let index = 0; index < style.length; index += 1) {
    const name = style.item(index);
    if (name.startsWith("--fc-")) declared.push(`${name}: ${style.getPropertyValue(name)};`);
  }
  return resolveTokens(parseDeclarations(declared.join("\n")));
}

/** Tokens in effect, re-read whenever the page's colour scheme flips. */
export function useFacetTokens(): Record<string, string> {
  const [tokens, setTokens] = useState<Record<string, string>>({});
  useEffect(() => {
    const read = () => setTokens(readFacetTokens());
    read();
    const query = window.matchMedia?.("(prefers-color-scheme: dark)");
    query?.addEventListener?.("change", read);
    // Hosts that pin a theme flip `document.documentElement.dataset.theme`
    // (e.g. 壹座's useTheme); the OS colour-scheme media query never fires for
    // an explicit override, so watch the attribute too (charts re-init on it).
    const observer =
      typeof MutationObserver === "undefined" ? null : new MutationObserver(read);
    observer?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "class", "style"],
    });
    return () => {
      query?.removeEventListener?.("change", read);
      observer?.disconnect();
    };
  }, []);
  return tokens;
}
