// i18n locale configuration + resolution.
//
// Locale metadata lives in `web/src/locales/registry.json`: adding a language
// is a data change (a locale directory with common.json + a registry entry),
// not a code edit. Every registered locale is labeled in its own language in
// the switcher. `en` is the source-of-truth and default fallback bundle.

import localeRegistry from "../locales/registry.json";

export interface LocaleEntry {
  code: string;
  label: string;
  dir?: "ltr" | "rtl";
}

const registry = localeRegistry as { default?: string; locales: LocaleEntry[] };

export const LOCALE_REGISTRY: readonly LocaleEntry[] = registry.locales;

export const SUPPORTED_LOCALES: readonly string[] = LOCALE_REGISTRY.map((entry) => entry.code);
export type Locale = string;

export const DEFAULT_LOCALE: Locale =
  typeof registry.default === "string" && SUPPORTED_LOCALES.includes(registry.default)
    ? registry.default
    : SUPPORTED_LOCALES[0] ?? "en";
export const STORAGE_KEY = "platform.locale";

// Each locale's endonym (displayed in its own language in the switcher).
export const LOCALE_DISPLAY_NAMES: Record<string, string> = Object.fromEntries(
  LOCALE_REGISTRY.map((entry) => [entry.code, entry.label]),
);

export function localeDirection(locale: string): "ltr" | "rtl" {
  return LOCALE_REGISTRY.find((entry) => entry.code.toLowerCase() === String(locale).toLowerCase())?.dir === "rtl"
    ? "rtl"
    : "ltr";
}

// Resolve the active locale: explicit stored choice -> browser language best
// match (exact, then primary-subtag) -> default. Safe under SSR/no-window.
export function resolveLocale(): Locale {
  if (typeof window === "undefined") return DEFAULT_LOCALE;
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored) {
      const match = SUPPORTED_LOCALES.find((code) => code.toLowerCase() === stored.toLowerCase());
      if (match) return match;
    }
  } catch {
    /* localStorage unavailable */
  }
  const langs =
    typeof navigator !== "undefined"
      ? Array.from(navigator.languages?.length ? navigator.languages : [navigator.language ?? ""])
      : [];
  // Exact match first (case-insensitive), e.g. "zh-CN" -> "zh-CN".
  for (const lang of langs) {
    if (!lang) continue;
    const lower = lang.toLowerCase();
    const exact = SUPPORTED_LOCALES.find((s) => s.toLowerCase() === lower);
    if (exact) return exact;
  }
  // Then primary-subtag match, e.g. "zh-TW" -> "zh-CN", "es-MX" -> "es".
  for (const lang of langs) {
    if (!lang) continue;
    const primary = lang.toLowerCase().split(/[-_]/)[0];
    if (!primary) continue;
    const match = SUPPORTED_LOCALES.find(
      (s) => s.toLowerCase().split("-")[0] === primary,
    );
    if (match) return match;
  }
  return DEFAULT_LOCALE;
}
