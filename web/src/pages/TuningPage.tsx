// 壹座原生调优面 (add-supply-studio-migration 4.4, design D5): the tuning
// area leaves the retired /agents four-zone facade and becomes its own route.
// Behavior contracts are untouched — skill-candidate review and the persona-
// amendment placeholder are the same views the hub mounted.
//
// Each view owns its own title/subtitle (the views are shared with Extensions),
// so this page renders the shell header once and stacks the views — no


// duplicate section headings, and no orphan heading when a queue is empty
// (SkillCandidatesView renders nothing when there is nothing pending).
import { useTranslation } from "react-i18next";
import { PageShell } from "@/components/ui/page-shell";
import { SkillCandidatesView } from "@/components/skills/SkillCandidatesView";
import { PersonaAmendmentsView } from "@/components/persona/PersonaAmendmentsView";
import { VerdictScorecard } from "@/components/tuning/VerdictScorecard";

export function TuningPage() {
  const { t } = useTranslation();
  return (
    <PageShell
      data-testid="tuning-page"
      title={t("tuning.title")}
      titleTestId="tuning-title"
      subtitle={t("tuning.subtitle")}
      bodyClassName="mx-auto w-full max-w-3xl"
    >
      <div className="flex flex-col gap-6 pb-4">
        {/* The bench's verdict ledger for this owner's objects
            (add-bench-verdict-read-face). Read-only: opening the page runs no
            evaluation. Placed first because "how is it doing" is the question
            you ask before "what do I need to act on". */}
        <section data-testid="tuning-verdict-scorecard">
          <VerdictScorecard />
        </section>
        <section data-testid="tuning-skill-candidates">
          <SkillCandidatesView />
        </section>
        <section data-testid="tuning-persona-amendments">
          <PersonaAmendmentsView />
        </section>
      </div>
    </PageShell>
  );
}
