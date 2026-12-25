// RecruitmentResult — 结果页（recruitment-local-executor §7.3 / D10）。
// 五态：已投递 / 已投过 / 结果未知 / 被平台阻断 / 失败；unknown 显示核对命令，绝不说「已投递」。
// 失败态带 errorCode 时补「原因 + 下一步」（D10 十种），不暗示自动重试。
// §6.6 unknown 分支：可标记「已核对：已投递/未投递」，标记只写 verification_note，不改 outcome。

import { useTranslation } from "react-i18next";
import { failureRecovery, resultView, verifyMarkedLabel } from "@/lib/recruitmentGate";
import { Button } from "@/components/ui/button";

export type Outcome = "submitted" | "already_applied" | "unknown" | "blocked" | "failed";

const TONE_CLASS: Record<NonNullable<ReturnType<typeof resultView>["tone"]>, string> = {
  success: "border-success/50 text-success dark:text-success",
  muted: "border-border text-muted-foreground",
  warning: "border-warning/50 text-warning dark:text-warning",
  danger: "border-destructive/50 text-destructive dark:text-destructive",
};

export function RecruitmentResult({
  outcome,
  errorCode,
  verifiedApplied,
  onMarkVerified,
}: {
  outcome: Outcome;
  errorCode?: string;
  verifiedApplied?: boolean | null;
  onMarkVerified?: (applied: boolean) => void;
}) {
  const { t } = useTranslation();
  const view = resultView(outcome);
  const recovery = failureRecovery(errorCode);
  const markedLabel = verifyMarkedLabel(verifiedApplied ?? null);
  const isUnknown = outcome === "unknown";

  return (
    <section
      className={`rounded-lg border p-4 ${TONE_CLASS[view.tone]}`}
      data-testid={`recruitment-result-${outcome}`}
    >
      <p className="text-sm font-medium">{view.label}</p>
      {recovery ? (
        <div className="mt-1 space-y-0.5" data-testid="recruitment-recovery">
          <p className="text-xs">{recovery.label}</p>
          {/* unknown 已有核对命令块（view.verifyCommand），下一步不重复渲染。 */}
          {view.verifyCommand ? null : <p className="text-xs opacity-80">{t("recruitmentResult.nextStep", { defaultValue: "下一步：" })}{recovery.action}</p>}
        </div>
      ) : null}
      {errorCode ? <p className="mt-1 text-xs opacity-80">{t("recruitmentResult.errorCode", { defaultValue: "错误码：" })}{errorCode}</p> : null}
      {view.verifyCommand ? (
        <pre className="mt-2 overflow-x-auto rounded bg-muted px-2 py-1 text-xs">{view.verifyCommand}</pre>
      ) : null}
      {isUnknown ? (
        <div className="mt-3 space-y-2">
          {markedLabel ? (
            <p className="text-sm font-medium text-muted-foreground">{markedLabel}</p>
          ) : onMarkVerified ? (
            <div className="flex gap-2">
              <Button type="button" size="sm" onClick={() => onMarkVerified(true)} data-testid="recruitment-verify-submitted">
                {t("recruitmentResult.verifiedApplied", { defaultValue: "已核对：已投递" })}
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => onMarkVerified(false)} data-testid="recruitment-verify-not-submitted">
                {t("recruitmentResult.verifiedNotApplied", { defaultValue: "已核对：未投递" })}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}