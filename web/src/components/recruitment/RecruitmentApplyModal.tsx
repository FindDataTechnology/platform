// RecruitmentApplyModal — 逐次确认弹窗（recruitment-local-executor §7.2 / §6.1）。
// 展示精确 payload（岗位、公司、来源、工具名+版本、简历别名、脱敏答案摘要）与风险提示；
// 未勾选「我已知悉账号风险」时确认按钮禁用；按钮文案固定「确认投递」；取消不发任何请求。

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { RISK_DISCLOSURE, maskAnswerValue } from "@/lib/recruitmentGate";
import type { RecruitmentJob } from "./RecruitmentJobCard";
import { Checkbox } from "@/components/ui/checkbox";

export interface RecruitmentApplyPayload {
  job: RecruitmentJob;
  /** 本地工具名 + 版本，如 boss-agent-cli@1.4.2。 */
  sourceTool: string;
  /** 简历别名（云端不存路径，只存别名）。 */
  resumeAlias: string;
  /** 答案 label → 值，渲染前脱敏。 */
  answers: Record<string, string>;
}

export interface RecruitmentApplyModalProps {
  payload: RecruitmentApplyPayload;
  onConfirm: () => void;
  onCancel: () => void;
}

export function RecruitmentApplyModal({ payload, onConfirm, onCancel }: RecruitmentApplyModalProps) {
  const { t } = useTranslation();
  const [acknowledged, setAcknowledged] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t("recruitmentApply.ariaLabel")}
      data-testid="recruitment-apply-modal"
    >
      <div className="flex max-h-[85vh] w-full max-w-lg flex-col rounded-lg border border-border bg-background">
        <header className="border-b border-border px-5 py-3">
          <h2 className="text-base font-semibold">{t("recruitmentApply.title")}</h2>
        </header>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <dl className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-2 text-sm">
            <dt className="text-muted-foreground">{t("recruitmentApply.job", { defaultValue: "岗位" })}</dt>
            <dd>{payload.job.title}</dd>
            <dt className="text-muted-foreground">{t("recruitmentApply.company", { defaultValue: "公司" })}</dt>
            <dd>{payload.job.company}</dd>
            <dt className="text-muted-foreground">{t("recruitmentApply.source", { defaultValue: "来源" })}</dt>
            <dd>{payload.job.source}</dd>
            <dt className="text-muted-foreground">{t("recruitmentApply.tool", { defaultValue: "工具" })}</dt>
            <dd>{payload.sourceTool}</dd>
            <dt className="text-muted-foreground">{t("recruitmentApply.resume", { defaultValue: "简历" })}</dt>
            <dd>{payload.resumeAlias}</dd>
            <dt className="text-muted-foreground">{t("recruitmentApply.answers", { defaultValue: "答案" })}</dt>
            <dd>
              <ul className="list-disc space-y-0.5 pl-5">
                {Object.entries(payload.answers).map(([label, value]) => (
                  <li key={label}>
                    {label}{t("recruitmentApply.colon")}{maskAnswerValue(value)}
                  </li>
                ))}
              </ul>
            </dd>
          </dl>

          <p className="rounded border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-warning dark:text-warning" data-testid="recruitment-risk">
            {RISK_DISCLOSURE}
          </p>

          <label className="flex items-start gap-2 text-sm">
            <Checkbox unstyled
              checked={acknowledged}
              onChange={(e) => setAcknowledged(e.target.checked)}
              data-testid="recruitment-risk-checkbox"
            />
            <span>{t("recruitmentApply.riskAck", { defaultValue: "我已知悉账号风险，确认投递。" })}</span>
          </label>
        </div>

        <footer className="flex justify-end gap-2 border-t border-border px-5 py-3">
          <Button type="button" variant="secondary" onClick={onCancel} data-testid="recruitment-apply-cancel">
            {t("recruitmentApply.cancel")}
          </Button>
          <Button type="button" disabled={!acknowledged} onClick={onConfirm} data-testid="recruitment-apply-confirm">
            {t("recruitmentApply.confirm", { defaultValue: "确认投递" })}
          </Button>
        </footer>
      </div>
    </div>
  );
}