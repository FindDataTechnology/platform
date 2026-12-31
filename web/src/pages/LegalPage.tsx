import { useTranslation } from "react-i18next";

/**
 * Legal pages: user agreement (terms) and privacy policy.
 *
 * This is a PLACEHOLDER. The actual legal text is pending review from the
 * legal team (文案待法务出). Do NOT fabricate legal clauses — only the
 * structural layout is here.
 */
export function LegalPage({ docType }: { docType: "terms" | "privacy" }) {
  const { t } = useTranslation();
  const title = docType === "terms" ? t("legal.terms.title") : t("legal.privacy.title");
  const placeholder = docType === "terms" ? t("legal.terms.placeholder") : t("legal.privacy.placeholder");

  return (
    <main className="mx-auto max-w-2xl px-6 py-12" data-testid="legal-page">
      <h1 className="text-2xl font-semibold text-foreground">{title}</h1>
      <div className="mt-8 rounded-lg border border-border bg-card p-8">
        <p className="text-sm leading-7 text-muted-foreground">{placeholder}</p>
      </div>
    </main>
  );
}