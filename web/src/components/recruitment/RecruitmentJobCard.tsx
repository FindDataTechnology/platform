// RecruitmentJobCard — 岗位卡（recruitment-local-executor §7.1）。
// 「投递」按钮只在设备在线 + write_enabled + 来源开启时渲染；离线态改为显示启动命令，
// 其余隐藏态只给一句解释。gating 判定全部来自 recruitmentGate，本组件不做第二套判断。

import { Button } from "@/components/ui/button";
import { canShowApplyButton, applyButtonDisabledReason } from "@/lib/recruitmentGate";

export interface RecruitmentJob {
  id: string;
  title: string;
  company: string;
  source: "boss" | "linkedin";
  location?: string;
  salaryText?: string | null;
}

export interface RecruitmentJobCardProps {
  job: RecruitmentJob;
  deviceOnline: boolean;
  writeEnabled: boolean;
  sourceEnabled: boolean;
  onApply?: (job: RecruitmentJob) => void;
}

function SourceBadge({ source }: { source: RecruitmentJob["source"] }) {
  return <span className="rounded border border-border px-1.5 py-0.5 text-xs text-muted-foreground">{source}</span>;
}

export function RecruitmentJobCard({ job, deviceOnline, writeEnabled, sourceEnabled, onApply }: RecruitmentJobCardProps) {
  const show = canShowApplyButton({ deviceOnline, writeEnabled, sourceEnabled });
  const reason = applyButtonDisabledReason({ deviceOnline, writeEnabled, sourceEnabled });

  return (
    <article className="flex flex-col gap-3 border border-border rounded-lg p-4" data-testid="recruitment-job-card">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-base font-medium truncate">{job.title}</h3>
          <p className="text-sm text-muted-foreground">
            {job.company}
            {job.location ? ` · ${job.location}` : ""}
            {job.salaryText ? ` · ${job.salaryText}` : ""}
          </p>
        </div>
        <SourceBadge source={job.source} />
      </header>

      {show ? (
        <Button type="button" onClick={() => onApply?.(job)} data-testid="recruitment-apply-button">
          投递
        </Button>
      ) : (
        <div className="flex flex-col gap-1 text-sm text-muted-foreground" data-testid="recruitment-apply-hidden">
          {reason.reason === "offline" ? (
            <>
              <span>本机执行器离线，先运行</span>
              <code className="rounded bg-muted px-1.5 py-0.5">fd-recruitment-bridge run</code>
              <span>再回来投递。</span>
            </>
          ) : reason.reason === "write_disabled" ? (
            <span>写投递尚未为你的账号开启，联系管理员开启后可见。</span>
          ) : (
            <span>该来源的本地工具未开启，无法投递。</span>
          )}
        </div>
      )}
      {/* 来源徽标下的非官方提示：本地工具、非官方接入。完整风险披露在确认弹窗。 */}
      <p className="text-xs text-muted-foreground">本地工具，非官方接入（账号风险由用户承担）</p>
    </article>
  );
}