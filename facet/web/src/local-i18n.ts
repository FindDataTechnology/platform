// Local operator surfaces (#/chat, #/infra, #/rbac and the embedded workspace
// panel) carry their source copy in Chinese. That copy is not part of the
// 5-language platform bundle because these surfaces are local-only; this module
// gives them an English rendering keyed by the Chinese source string so an
// English shell never shows Chinese UI chrome.
//
//   zh-*  → the Chinese source string, verbatim
//   other → the English table (es/fr/ja fall back to English rather than
//           leaking Chinese; full translations can be added per locale here)
//
// Calls are resolved at render / call time, so switching the shell locale
// re-renders every string. Do not call lt() at module top level (i18n may not
// be initialized yet and the value would be frozen in the boot language).
// Kept free of `@/…` aliases and the React i18next instance so plain
// `node --test` can import clients that share this table (acp-chat-client).
// The shared i18n init keeps <html lang> in sync with the active locale.
import en from "./local-i18n.en.json" with { type: "json" };

const TABLE = en as Record<string, string>;

function isZh(): boolean {
  if (typeof window === "undefined") return true;
  const htmlLang = typeof document !== "undefined" ? document.documentElement.lang.trim() : "";
  if (htmlLang) return htmlLang.toLowerCase().startsWith("zh");
  try {
    const stored = window.localStorage.getItem("platform.locale");
    if (stored) return stored.toLowerCase().startsWith("zh");
  } catch {
    /* localStorage unavailable */
  }
  const nav = typeof navigator !== "undefined" ? navigator.language : "";
  return nav.toLowerCase().startsWith("zh");
}

function interpolate(template: string, args: unknown[]): string {
  return template.replace(/\{\{(\d+)\}\}/g, (_m, i: string) => String(args[Number(i)]));
}

/** Translate one Chinese source string. */
export function lt(source: string): string {
  if (isZh()) return source;
  return Object.prototype.hasOwnProperty.call(TABLE, source) ? TABLE[source] : source;
}

/** Translate a Chinese template (`{{0}}`, `{{1}}` placeholders) and fill args. */
export function ltFmt(source: string, args: unknown[] = []): string {
  const template = isZh()
    ? source
    : Object.prototype.hasOwnProperty.call(TABLE, source)
      ? TABLE[source]
      : source;
  return interpolate(template, args);
}
