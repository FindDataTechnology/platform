// i18n bootstrap: two locales (zh-CN / en), system language as the first-run
// default, the persisted choice always winning afterwards. Assets are local —
// the instance has no localization contract (design D6).

import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import { I18nManager } from "react-native";
import zhCN from "./zh-CN.json";
import en from "./en.json";
import { missingTermLabel, termFallbackLng } from "@platform/core";
import { useAppStore } from "@/store/app-store";

export const APP_LOCALES = ["zh-CN", "en"] as const;

export function systemLocale(): "zh-CN" | "en" {
  const tag = I18nManager.getConstants().localeIdentifier ?? "";
  return tag.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
}

let initialized = false;
export function initI18n(): void {
  if (initialized) return;
  const stored = useAppStore.getState().locale;
  void i18next.use(initReactI18next).init({
    lng: stored ?? systemLocale(),
    // A shipped locale does NOT fall back to English: that is how a missing
    // Chinese string becomes a silent English one, and how nobody ever finds
    // out a key was never written. Missing keys go through the handler below.
    fallbackLng: termFallbackLng(stored ?? systemLocale()),
    resources: { "zh-CN": { translation: zhCN }, en: { translation: en } },
    interpolation: { escapeValue: false },
    returnEmptyString: false,
    // Missing key ⇒ 「待补 · <key>」 (or 「TODO · <key>」 in English), never the
    // bare key and never a blank.
    // i18next's third argument is not reliably a locale string; the kernel
    // helper guards for that, and we fall back to the active choice.
    parseMissingKeyHandler: (key, _defaultValue, lng) =>
      missingTermLabel(key, typeof lng === "string" ? lng : (stored ?? "en")),
  });
  initialized = true;
}

export async function changeLocale(locale: "zh-CN" | "en"): Promise<void> {
  useAppStore.getState().setLocale(locale);
  await i18next.changeLanguage(locale);
}
