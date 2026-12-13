// RecruitmentSourceMeta — §6.1 来源徽标 / 模式徽标 / captured_at / company_anchor 状态。
// 四块各自仅在数据存在时渲染：无数据不显示空徽标，不挂平台 logo，不出现岗位列表。

import { useTranslation } from "react-i18next";
import { recruitmentSourceNotices, type RecruitmentSourceMeta as Meta } from "@/lib/recruitmentSourceCopy";

export function RecruitmentSourceMeta(meta: Meta) {
  const { t } = useTranslation();
  const notices = recruitmentSourceNotices(meta);
  const hasData = Boolean(
    meta.source || meta.captureMode || meta.capturedAt || meta.companyAnchor || meta.sourceTool || meta.officialApiGated,
  );
  if (!hasData) return null;

  const noticeLabels = {
    manualPaste: t("recruitmentProvenance.manualPaste"),
    localTool: t("recruitmentProvenance.localTool"),
    anchorRequired: t("recruitmentProvenance.anchorRequired"),
    gatedApi: t("recruitmentProvenance.gatedApi"),
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground" data-testid="recruitment-source-meta">
      {meta.source ? (
        <span className="rounded border border-border px-1.5 py-0.5" data-testid="recruitment-source-badge">
          {t("recruitmentProvenance.source")}: {meta.source}
        </span>
      ) : null}
      {meta.captureMode ? (
        <span className="rounded border border-border px-1.5 py-0.5" data-testid="recruitment-mode-badge">
          {t("recruitmentProvenance.mode")}: {meta.captureMode}
        </span>
      ) : null}
      {meta.capturedAt ? (
        <span className="font-mono" data-testid="recruitment-captured-at">
          {t("recruitmentProvenance.capturedAt")}: {meta.capturedAt}
        </span>
      ) : null}
      {meta.companyAnchor ? (
        <span data-testid="recruitment-company-anchor">
          {t("recruitmentProvenance.companyAnchor")}: {meta.companyAnchor}
        </span>
      ) : null}
      {meta.sourceTool ? (
        <span data-testid="recruitment-source-tool">
          {t("recruitmentProvenance.sourceTool")}: {meta.sourceTool}
          {meta.sourceToolVersion ? ` ${meta.sourceToolVersion}` : ""}
        </span>
      ) : null}
      {notices.map((notice) => (
        <span key={notice} data-testid={`recruitment-notice-${notice}`}>
          {noticeLabels[notice]}
        </span>
      ))}
    </div>
  );
}
