// Native client palette (S-mobile-locale-and-type A2, third client).
//
// v1 was one light-only set of constants, with a comment promising "one file
// so a future dark theme is additive". This is that additive pass: the same
// file now carries both halves, selected by the system color scheme
// (`useColorScheme()`), with no in-app switch.
//
// Why a hook instead of two exported constant sets that screens pick from:
// React Native's `StyleSheet.create()` bakes colors into the object at module
// evaluation, so toggling the system scheme never recomputes them. Styles must
// therefore be computed per scheme — `makeStyles(palette)` plus a cache in
// `useThemedStyles`. So that all 486 `palette.xxx` references in screens stay
// untouched, the factory parameter is itself named `palette` (shadowed pass-in)
// and existing references keep resolving.
//
// Contrast is computed, not eyeballed: section ten of
// scripts/mobile-parity-gate.mjs runs WCAG per pair over the dark half
// (body >= 4.5:1, secondary >= 3:1) and fails the gate when a pair is short.

import { useColorScheme } from "react-native";
import { useMemo } from "react";

/** Light: the v1 look, kept verbatim (a dark pass must not restyle light). */
export const lightPalette = {
  paper: "#FAF9F6",
  card: "#FFFFFF",
  ink: "#1F2328",
  muted: "#6E7781",
  line: "#E4E1DA",
  primary: "#2F5AF4",
  danger: "#D14343",
  good: "#1F883D",
  codeBg: "#F3F1EC",
  // Semantic fills: soft backgrounds, their hairlines, and the ink that sits on
  // a filled primary button. Light keeps the exact hexes the screens shipped.
  onPrimary: "#FFFFFF",
  stackMuted: "#C9C9C9",
  dangerSoft: "#FFF6F5",
  dangerSoftAlt: "#FDECEC",
  dangerSoftEdge: "#F3D9D5",
  dangerEdge: "#F3C6C6",
  primarySoft: "#EEF1FE",
  primarySoftAlt: "#EEF2FF",
  primarySoftFaint: "#F4F7FF",
  warnSoft: "#FFF7E6",
  warnInk: "#8A6D3B",
  warnStrong: "#A15C00",
  warnBanner: "#B08800",
  goodSoft: "#EAF6EC",
  goodSoftEdge: "#BFE3C6",
  bubbleSoft: "#DBEAFE",
};

/**
 * Dark: warm paper becomes warm near-black (not pure black — hairlines and
 * shadows vanish on #000), text lifts to clear 4.5:1 on both paper and card,
 * and primary/danger/good lift so they stay legible on a dark floor.
 */
export const darkPalette: typeof lightPalette = {
  paper: "#141413",
  card: "#1F1F1D",
  ink: "#E9E7E2",
  muted: "#9AA0A6",
  line: "#33322F",
  primary: "#8AB0FF",
  danger: "#FF9088",
  good: "#5FD3A3",
  codeBg: "#1B1B19",
  // Soft fills invert to near-black tints of the same hue; `onPrimary` becomes
  // dark ink because the dark primary is a pale blue, not a saturated button.
  onPrimary: "#0B1120",
  stackMuted: "#9A9A9A",
  dangerSoft: "#2A1917",
  dangerSoftAlt: "#2A1917",
  dangerSoftEdge: "#4A2C28",
  dangerEdge: "#4A2C28",
  primarySoft: "#1C2540",
  primarySoftAlt: "#1C2540",
  primarySoftFaint: "#1C2540",
  warnSoft: "#2B2413",
  warnInk: "#E8C57A",
  warnStrong: "#F0C674",
  warnBanner: "#C99A1E",
  goodSoft: "#16291D",
  goodSoftEdge: "#275037",
  bubbleSoft: "#1B2B44",
};

export type Palette = typeof lightPalette;

/** The colors for the current system scheme; unknown means light, never a guess. */
export function usePalette(): Palette {
  const scheme = useColorScheme();
  return scheme === "dark" ? darkPalette : lightPalette;
}

/**
 * Computes a stylesheet for the current scheme, recomputed only when the
 * scheme changes. `factory` must be pure (depend on the passed palette only),
 * otherwise the cache would lie.
 */
export function useThemedStyles<T>(factory: (palette: Palette) => T): T {
  const palette = usePalette();
  return useMemo(() => factory(palette), [factory, palette]);
}

/**
 * Scheme-independent inks: surfaces that are dark on purpose (a toast over the
 * list, the crash screen). These are NOT a third theme — a toast is dark in
 * light mode too, so putting it in either half would make one of them wrong.
 */
export const schemeConstant = {
  overlayInk: "#FFFFFF",
  overlayBg: "rgba(31,35,40,0.92)",
  crashInk: "#C9C9C9",
};

/** For tests and evidence: both halves must be valid hex with identical keys. */
export const PALETTE_SCHEMES = { light: lightPalette, dark: darkPalette };
