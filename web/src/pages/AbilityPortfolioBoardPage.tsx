import { AbilityPortfolioBoard } from "@/components/domain/AbilityPortfolioBoard";

export function AbilityPortfolioBoardPage() {
  return (
    <div className="h-full overflow-y-auto px-4 pb-10 pt-6 md:px-6">
      <AbilityPortfolioBoard surface="app" backHref="/domains" />
    </div>
  );
}