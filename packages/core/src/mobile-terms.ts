// The phone's shared vocabulary, and what a missing word is allowed to look like.
//
// Why this file exists (openspec: mobile-clients / S-mobile-locale-and-type A1):
// the three ends each carried their own copy of "what the bottom bar calls
// things". The web locale bundles said 对话/项目/机器/待办, the mini program's
// static tabBar said the same, and the native app's zh bundle said 聊天 — nobody
// noticed, because a label is one string and every client looked fine alone.
// The vocabulary itself stays in the locale bundles (they are the source of
// truth, five languages deep); this module only pins WHICH keys belong to the
// phone chrome, and what a key that has no translation must say.
//
// The second half is the honest half. i18next's default for a missing key is to
// print the key itself, and a fallback language silently turns "not translated
// yet" into "translated". Both look like working copy and neither is: a user in
// a language we do not ship should see that the word is missing, not a Chinese
// string in an English page.

export const MOBILE_TERMS_SCHEMA = "mobile-terms/1";

/** Locale keys the phone chrome renders. Same keys the web bundles carry. */
export const MOBILE_CHROME_KEYS = ["nav.chat", "nav.projects", "nav.machines", "nav.inbox", "nav.more"] as const;

export type MobileChromeKey = (typeof MOBILE_CHROME_KEYS)[number];

/** Locales the native client actually ships translations for. */
export const MOBILE_SHIPPED_LOCALES = ["zh-CN", "en"] as const;

/** The marker a missing term is shown with. It must read as "not written yet". */
export const MOBILE_MISSING_TERM_MARK = "待补";

export function isShippedLocale(locale?: unknown): boolean {
  // i18next hands the missing-key handler a third argument that is not always a
  // locale string (it can be options/undefined), so this must not assume one.
  if (typeof locale !== "string" || !locale) return false;
  const tag = locale.toLowerCase();
  return MOBILE_SHIPPED_LOCALES.some(
    (shipped) => shipped.toLowerCase() === tag || tag.startsWith(`${shipped.toLowerCase()}-`),
  );
}

/**
 * Fallback language for a requested locale.
 *
 * `false` for a shipped locale: falling back to English inside zh-CN is exactly
 * how a missing Chinese string becomes a silent English one. A locale we do not
 * ship at all still falls back to `en`, because an all-待补 screen helps nobody —
 * and `unshippedLocaleNote` says so out loud.
 */
export function termFallbackLng(locale?: unknown): false | "en" {
  return isShippedLocale(locale) ? false : "en";
}

/** How a term with no translation is rendered. Never blank, never the raw key alone. */
export function missingTermLabel(key: string, locale?: unknown): string {
  const tag = typeof locale === "string" ? locale.toLowerCase() : "";
  return `${tag.startsWith("zh") ? MOBILE_MISSING_TERM_MARK : "TODO"} · ${key}`;
}

/** A one-line notice for a locale we do not ship (null when the locale is shipped). */
export function unshippedLocaleNote(locale?: unknown): string | null {
  if (typeof locale !== "string" || !locale || isShippedLocale(locale)) return null;
  return `${locale}: 该语言尚未上线，当前显示英文（此提示不是翻译）`;
}

/** The chrome key for a primary entry slug, or null when the slug is not chrome. */
export function chromeTermKey(slug: string): MobileChromeKey | null {
  const key = `nav.${slug}`;
  return (MOBILE_CHROME_KEYS as readonly string[]).includes(key) ? (key as MobileChromeKey) : null;
}
