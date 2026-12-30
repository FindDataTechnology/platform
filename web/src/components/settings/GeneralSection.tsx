// Settings → General: appearance and language.
//
// Both controls previously had no good home — theme did not exist, and the
// locale <select> occupied permanent space in the sidebar footer.

import { useTranslation } from "react-i18next";
import { useTheme, type Theme } from "@/hooks/useTheme";
import { useLanguage } from "@/i18n/useLanguage";
import type { Locale } from "@/i18n/config";
import { showToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";

export function GeneralSection() {
  const { t } = useTranslation();
  const { theme, themes, setTheme } = useTheme();
  const { locale, locales, changeLocale } = useLanguage();

  return (
    <div className="flex flex-col gap-6 p-6" data-testid="settings-general">
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold text-foreground">{t("settings.general.theme")}</h2>
        <p className="text-xs text-muted-foreground">{t("settings.general.themeHint")}</p>
        <div
          role="radiogroup"
          aria-label={t("settings.general.theme")}
          data-testid="theme-control"
          className="mt-1 inline-flex w-fit rounded-md border border-input p-0.5"
        >
          {themes.map((opt: Theme) => (
            <Button variant="bare"
              key={opt}
              type="button"
              role="radio"
              aria-checked={theme === opt}
              data-testid={`theme-option-${opt}`}
              data-active={theme === opt ? "true" : "false"}
              onClick={() => setTheme(opt)}
              className={cn(
                "rounded px-3 py-1.5 text-xs transition-colors",
                theme === opt
                  ? "bg-primary-deep text-primary-foreground"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              {t(`settings.general.themeOption.${opt}`)}
            </Button>
          ))}
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold text-foreground">{t("sidebar.language")}</h2>
        <Select unstyled
          value={locale}
          onChange={(e) => {
            // Only the active locale rides the first paint, so switching is an
            // async chunk load; a failure leaves the UI in its current locale
            // and says so rather than silently doing nothing.
            changeLocale(e.target.value as Locale).catch(() => {
              showToast({ severity: "error", title: t("sidebar.language"), description: t("common.languageLoadFailed") });
            });
          }}
          data-testid="locale-select"
          aria-label={t("sidebar.language")}
          className={cn(
            "w-fit min-w-48 rounded-md border border-input bg-background px-2 py-1.5 text-xs text-foreground max-md:min-h-11 max-md:text-base",
            "focus:border-primary focus:outline-none",
          )}
        >
          {locales.map((l) => (
            <option key={l.code} value={l.code}>
              {l.label}
            </option>
          ))}
        </Select>
      </section>

      {/* Re-open the intent questionnaire (intent-onboarding). Re-answering
          updates the profile and roles and re-runs provisioning add-only. */}
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold text-foreground">{t("onboarding.reopenTitle")}</h2>
        <p className="text-xs text-muted-foreground">{t("onboarding.reopenHint")}</p>
        <Button variant="bare"
          type="button"
          data-testid="onboarding-reopen"
          onClick={() => {
            // The panel lives in the chat welcome state. This only ASKS it to
            // re-open (pre-filled from the stored profile); nothing is written
            // until the user submits. ChatWelcome listens, so closing Settings
            // lands on the questionnaire.
            window.dispatchEvent(new CustomEvent("onboarding:reopen"));
          }}
          className="w-fit rounded-md border border-border px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground"
        >
          {t("onboarding.reopen")}
        </Button>
      </section>
    </div>
  );
}
