// i18next initialization. `initI18n()` is awaited by main.tsx BEFORE the
// React tree renders, so the active locale's bundle is present at first paint
// and there is no flash-of-English.
//
// Bundles are discovered from `web/src/locales/*/common.json` via Vite's glob
// import, so any locale listed in `registry.json` with a locale directory is
// automatically a lazy chunk. Only the active locale (plus the static English
// fallback) rides the first paint; every other locale is loaded on demand
// (openspec: slim-i18n-payload; gate: scripts/check-i18n-split.mjs).
//
// `fallbackLng` guarantees a missing key in the active locale renders its
// English value instead of the raw key - the UI never breaks.
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import en from "../locales/en/common.json";
import { resolveLocale, DEFAULT_LOCALE, localeDirection, type Locale } from "./config";

const LOCALE_MODULES = import.meta.glob<{ default: Record<string, unknown> }>(
  "../locales/*/common.json",
);

function localeFromPath(path: string): string {
  return path.split("/").slice(-2)[0] ?? "";
}

function loaderFor(locale: string): (() => Promise<{ default: unknown }>) | null {
  const lower = locale.toLowerCase();
  const key = Object.keys(LOCALE_MODULES).find(
    (path) => localeFromPath(path).toLowerCase() === lower,
  );
  return key ? (LOCALE_MODULES[key] as () => Promise<{ default: unknown }>) : null;
}

/**
 * Load one locale's bundle and register it. Resolves when the bundle is in
 * place; rejects (without touching what is already loaded) when the chunk
 * cannot be fetched.
 */
export async function loadLocale(locale: Locale): Promise<void> {
  if (i18n.hasResourceBundle(locale, "common")) return;
  if (locale.toLowerCase() === DEFAULT_LOCALE.toLowerCase()) return; // static, always present
  const loader = loaderFor(locale);
  if (!loader) throw new Error(`no locale bundle registered for "${locale}"`);
  const mod = await loader();
  i18n.addResourceBundle(locale, "common", mod.default, true, true);
}

let initialized = false;

/**
 * Initialize i18next with the default fallback + the active locale,
 * registering the react binding. Idempotent: a second call resolves immediately.
 */
export async function initI18n(): Promise<void> {
  if (initialized) return;
  const active = resolveLocale();
  // The active bundle goes in WITH `resources`: i18n.init REPLACES the resource
  // store, so an addResourceBundle() called before it is silently discarded —
  // which would render English to a zh-CN user.
  // Typed as the shape i18next itself expects (`Resource`): `unknown` does not
  // satisfy `ResourceKey`, and CI's typecheck caught exactly that.
  const resources: Record<string, { common: Record<string, unknown> }> = {
    [DEFAULT_LOCALE]: { common: en as Record<string, unknown> },
  };
  let lng: Locale = active;
  if (active.toLowerCase() !== DEFAULT_LOCALE.toLowerCase()) {
    try {
      const loader = loaderFor(active);
      if (!loader) throw new Error(`no locale bundle registered for "${active}"`);
      const mod = await loader();
      resources[active] = { common: mod.default as Record<string, unknown> };
    } catch (e) {
      // The app must start regardless (product principle 1). Falling back to
      // the default keeps every string resolvable; rendering with NO resource
      // store would paint raw keys. The caller reports the failure.
      console.warn(`[i18n] "${active}" bundle failed to load; starting in ${DEFAULT_LOCALE}`, e);
      lng = DEFAULT_LOCALE;
    }
  }

  i18n.use(initReactI18next);
  await i18n.init({
    resources,
    lng,
    fallbackLng: DEFAULT_LOCALE,
    defaultNS: "common",
    ns: ["common"],
    interpolation: { escapeValue: false },
    returnNull: false,
  });
  initialized = true;
}

// Keep <html lang> (a11y + font rendering) and dir in sync with the locale.
function applyHtmlAttrs(l: string): void {
  if (typeof document === "undefined") return;
  document.documentElement.lang = l;
  document.documentElement.dir = localeDirection(l);
}
applyHtmlAttrs(i18n.language ?? resolveLocale());
i18n.on("languageChanged", applyHtmlAttrs);

export default i18n;
