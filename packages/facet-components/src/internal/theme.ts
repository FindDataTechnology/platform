/**
 * Theming primitives.
 *
 * Every visual value in this package is read from a CSS custom property at
 * paint time. That is the whole appearance contract: a host re-themes by
 * declaring `--fc-*` variables, never by editing component source. The helpers
 * below keep that indirection honest — a component that hard-codes `#2563eb`
 * cannot use them.
 */

import type { CSSProperties } from "react";

/** The package-wide variable prefix. */
export const PREFIX = "fc";

/** `var(--fc-<name>)`, optionally with a fallback for hostile hosts. */
export function v(name: string, fallback?: string | number): string {
  const ref = `var(--${PREFIX}-${name}`;
  return fallback === undefined ? `${ref})` : `${ref}, ${fallback})`;
}

/** Join class names, dropping falsy parts. Semantic hooks only — no styling. */
export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

/** Shallow style merge; later wins. `undefined` entries are ignored. */
export function mergeStyle(
  ...styles: Array<CSSProperties | undefined | null | false>
): CSSProperties {
  return Object.assign({}, ...styles.filter(Boolean));
}

/** `calc(var(--fc-spacing) * n)` — vertical rhythm follows the host. */
export function sp(n: number): string {
  return `calc(var(--fc-spacing) * ${n})`;
}

/** `calc(var(--fc-radius) * n)` — corner language follows the host. */
export function radius(n = 1): string {
  return `calc(var(--fc-radius) * ${n})`;
}

/** Font shorthand for one of the named sizes. */
export function font(
  size: "xs" | "sm" | "md" | "lg" | "xl",
  weight?: 400 | 500 | 600
): CSSProperties {
  return {
    fontSize: v(`font-size-${size}`),
    ...(weight ? { fontWeight: weight } : null),
  };
}

/** Focus ring shared by every interactive surface. */
export const FOCUS_RING: CSSProperties = {
  outline: "none",
  boxShadow: v("focus-ring"),
};

/** Reset applied to plain button/input elements we render. */
export const CONTROL_RESET: CSSProperties = {
  font: "inherit",
  color: "inherit",
  margin: 0,
};
