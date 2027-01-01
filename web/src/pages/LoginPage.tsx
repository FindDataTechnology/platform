import { Check, Globe, LogIn, ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router-dom";
import { useAuthStore, withReturnTo } from "@/hooks/useAuth";
import { useAppConfig, useBranding } from "@/hooks/useAppConfig";
import { OfficialShowcaseStrip } from "@/components/login/OfficialShowcaseStrip";
import { resolveLoginHero } from "@/lib/login-hero";
import { useLanguage } from "@/i18n/useLanguage";
import type { Locale } from "@/i18n/config";
import { Select } from "@/components/ui/select";

// Anonymous language switcher: the same useLanguage mechanism Settings →
// General uses (localStorage `platform.locale` + i18n.changeLanguage), so the
// pre-login choice persists exactly like the in-app one.
function LocalePicker() {
  const { locale, locales, changeLocale } = useLanguage();
  return (
    <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground max-md:min-h-11">
      <Globe className="h-3.5 w-3.5" aria-hidden="true" />
      <Select unstyled
        value={locale}
        onChange={(e) => {
          // The pre-login picker is the first place a new visitor meets a
          // non-English locale, so the chunk fetch happens here too; a failure
          // keeps the current language (the spec requires nothing less).
          changeLocale(e.target.value as Locale).catch(() => {});
        }}
        data-testid="login-locale-select"
        aria-label={locale}
        className="rounded-md border border-input bg-background px-1.5 py-1 text-xs text-foreground focus:border-primary focus:outline-none max-md:min-h-11 max-md:min-w-11 max-md:px-2"
      >
        {locales.map((l) => (
          <option key={l.code} value={l.code}>
            {l.label}
          </option>
        ))}
      </Select>
    </label>
  );
}

export function LoginPage() {
  const { t, i18n } = useTranslation();
  const { brand } = useBranding();
  const { companyName, brandIconUrl, loginFooterText, loginHero } = useAppConfig();
  const auth = useAuthStore();
  const [searchParams] = useSearchParams();
  const authError = searchParams.get("auth_error");
  // The company name personalizes the copy; without one, the deployment brand
  // (assistant name / localized default) keeps the current wording.
  const company = companyName || brand;
  // Logto mode: the server passes ui_locales through to the hosted sign-in
  // page so it opens in the user's picked language. Other modes ignore it.
  const localeSuffix = auth.mode === "logto" ? `&ui_locales=${encodeURIComponent(i18n.language)}` : "";
  const loginUrl = `${withReturnTo(auth.loginUrl, window.location.href)}${localeSuffix}`;

  // add-login-hero: resolved slots follow the chain current-locale → en →
  // none. Unconfigured deployments keep the exact neutral single-column card;
  // the hero panel and the link row appear only when configured.
  const { hero, links } = resolveLoginHero(loginHero, i18n.language);
  const brandIcon = brandIconUrl ? (
    <img src={brandIconUrl} alt="" className="h-8 w-8 rounded object-contain" data-testid="login-brand-icon" />
  ) : (
    <ShieldCheck className="h-8 w-8" aria-hidden="true" />
  );

  const card = (
    <section className="w-full max-w-md rounded-lg border border-border bg-card p-8 shadow-lg">
      <div className="mb-6 flex items-center gap-3 text-primary-deep">
        {brandIcon}
        <h1 className="text-xl font-semibold text-foreground">{t("login.title")}</h1>
        <span className="ml-auto">
          <LocalePicker />
        </span>
      </div>
      <p className="text-sm leading-6 text-muted-foreground">
        {auth.mode === "none" ? t("settings.account.optionalSsoHint") : t("login.description", { company })}
      </p>
      {authError && (
        <p className="mt-4 rounded-md border border-destructive bg-destructive/10 p-3 text-xs text-destructive" role="alert">
          {t(authError === "state" ? "login.stateError" : "login.callbackError")}
        </p>
      )}
      {auth.error && (
        <p className="mt-4 rounded-md border border-destructive bg-destructive/10 p-3 text-xs text-destructive" role="alert">
          {t("login.loadFailed", { error: auth.error })}
        </p>
      )}
      <a
        href={loginUrl}
        data-testid="sso-login"
        className="mt-6 inline-flex h-10 w-full items-center justify-center gap-2 rounded-md bg-primary-deep px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary-deep/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 max-md:min-h-11"
      >
        <LogIn className="h-4 w-4" aria-hidden="true" />
        {t("login.action")}
      </a>
      {auth.mode === "none" && (
        <Link
          to="/chat"
          data-testid="login-continue-anonymous"
          className="mt-3 block text-center text-xs text-muted-foreground hover:text-foreground max-md:inline-flex max-md:min-h-11 max-md:w-full max-md:items-center max-md:justify-center"
        >
          {t("bindings.continueAnonymous")}
        </Link>
      )}
      {loginFooterText && (
        <p className="mt-6 text-center text-xs text-muted-foreground" data-testid="login-footer">
          {loginFooterText}
        </p>
      )}
      {/* 法务链接 (add-legal-doc-entry-points): 用户协议 / 隐私政策 */}
      <nav className="mt-2 flex flex-wrap items-center justify-center gap-x-4 text-xs text-muted-foreground" data-testid="login-legal-links">
        <Link to="/legal/terms" className="inline-flex items-center justify-center hover:text-foreground hover:underline max-md:min-h-11 max-md:min-w-11">
          {t("legal.terms.title")}
        </Link>
        <Link to="/legal/privacy" className="inline-flex items-center justify-center hover:text-foreground hover:underline max-md:min-h-11 max-md:min-w-11">
          {t("legal.privacy.title")}
        </Link>
      </nav>
      {/* 备案号（门面家具 spec）：应用壳无站点页脚，落未登录访客必经的登录页。
          号码是法律标识，逐字不翻译。 */}
      <p className="mt-3 flex flex-wrap items-center justify-center gap-x-3 text-xs text-muted-foreground">
        <a
          href="https://beian.miit.gov.cn/"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center justify-center hover:text-foreground max-md:min-h-11 max-md:min-w-11"
        >
          粤ICP备2026118740号-1
        </a>
        <a
          href="https://beian.mps.gov.cn/#/query/webSearch?code=44030002016558"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center justify-center hover:text-foreground max-md:min-h-11 max-md:min-w-11"
        >
          粤公网安备44030002016558号
        </a>
      </p>
      {links && (
        <nav data-testid="login-hero-links" className="mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
          {links.map((link) => (
            <a
              key={link.url}
              href={link.url}
              className="inline-flex items-center justify-center text-xs text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline max-md:min-h-11 max-md:min-w-11 max-md:px-1"
            >
              {link.label}
            </a>
          ))}
        </nav>
      )}
    </section>
  );

  if (!hero) {
    // Neutral form (unconfigured, or links-only): the pre-change layout,
    // byte-for-byte — the open-source default.
    return (
      <main className="flex h-dvh flex-col items-center justify-center gap-4 overflow-auto bg-background p-6" data-testid="login-page" data-page-state="ready">
        {card}
        <OfficialShowcaseStrip testId="login-official-neutral" />
      </main>
    );
  }

  return (
    <main className="flex min-h-dvh flex-col bg-background md:flex-row" data-testid="login-page" data-page-state="ready">
      <section
        data-testid="login-hero"
        className="flex flex-1 flex-col items-center justify-center gap-4 overflow-hidden border-b border-border bg-gradient-to-br from-primary-deep/15 via-primary-deep/5 to-transparent p-6 text-center md:border-b-0 md:border-r md:p-12 md:text-left"
      >
        <div className="text-primary-deep">
          {brandIconUrl ? (
            <img src={brandIconUrl} alt="" className="h-10 w-10 rounded object-contain" />
          ) : (
            <ShieldCheck className="h-10 w-10" aria-hidden="true" />
          )}
        </div>
        {hero.title && (
          <p className="max-w-md text-2xl font-semibold leading-snug text-foreground md:text-3xl" data-testid="login-hero-title">
            {hero.title}
          </p>
        )}
        {hero.subtitle && <p className="max-w-md text-sm leading-6 text-muted-foreground md:text-base">{hero.subtitle}</p>}
        {hero.imageUrl && (
          <img src={hero.imageUrl} alt="" className="max-h-56 w-auto rounded-lg object-contain" data-testid="login-hero-image" />
        )}
        {hero.points.length > 0 && (
          <ul className="flex max-w-md flex-col gap-2.5">
            {hero.points.map((point) => (
              <li key={point} className="flex items-start justify-center gap-2 text-sm leading-6 text-foreground/90 md:justify-start">
                <Check className="mt-1 h-4 w-4 shrink-0 text-primary-deep" aria-hidden="true" />
                {point}
              </li>
            ))}
          </ul>
        )}
        {/* Official assets (add-official-pack-showcase): renders nothing on an
            unconfigured deployment; cards never write, they surface the
            sign-in guidance. */}
        <OfficialShowcaseStrip />
      </section>
      <div className="flex flex-1 items-center justify-center p-6">{card}</div>
    </main>
  );
}
