// The platform ladder as a text figure: three platform pillars — Base, FACET,
// Constellation. Each row carries a two-character mark, the localized pillar
// name, and links to its official page; the FACET row is marked as the current
// site. Tide and domain solutions are listed separately as entries in the
// footer, not as old product lines.
import { useTranslation } from "react-i18next";
import { SiteMark } from "./SiteMark";

const LADDER = [
  { slug: "base", mark: "壹座" },
  { slug: "facet", mark: "千面" },
  { slug: "constellation", mark: "万星" },
] as const;

export function LineLadder() {
  const { t, i18n } = useTranslation();
  const lang = (i18n.resolvedLanguage ?? i18n.language ?? "").toLowerCase();
  const prefix = lang.startsWith("zh") ? "/zh" : "";

  return (
    <ul className="space-y-2">
      {LADDER.map(({ slug, mark }) => {
        const current = slug === "facet";
        return (
          <li key={slug}>
            <a
              href={`https://www.finddatatech.cloud${prefix}/products/${slug}/`}
              target="_blank"
              rel="noopener noreferrer"
              className={`flex items-center gap-2.5 text-sm transition-colors ${
                current ? "text-foreground" : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <SiteMark chars={mark} size="sm" variant={current ? "seal" : "outline"} />
              <span>{t(`facetFooter.lines.${slug}`)}</span>
              {current && (
                <span className="rounded-full border border-border px-2 py-px text-[10px] font-mono leading-4 text-muted-foreground">
                  {t("facetFooter.current")}
                </span>
              )}
            </a>
          </li>
        );
      })}
    </ul>
  );
}