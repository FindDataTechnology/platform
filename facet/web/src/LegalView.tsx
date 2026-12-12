import { useTranslation } from "react-i18next";

/**
 * Legal text view (add-legal-doc-entry-points).
 * PLACEHOLDER — 文案待法务出. Only structural layout, no fabricated legal text.
 */
export function LegalView({ docType }: { docType: "terms" | "privacy" }) {
  const { t } = useTranslation();
  const title = docType === "terms" ? t("legal.terms.title") : t("legal.privacy.title");
  const placeholder = docType === "terms" ? t("legal.terms.placeholder") : t("legal.privacy.placeholder");

  return (
    <div className="mx-auto max-w-2xl px-6 py-12" data-testid="legal-view">
      <h1 className="text-2xl font-semibold text-foreground">{title}</h1>
      <div className="mt-8 rounded-lg border border-border bg-card p-8">
        <p className="text-sm leading-7 text-muted-foreground">{placeholder}</p>
      </div>
    </div>
  );
}