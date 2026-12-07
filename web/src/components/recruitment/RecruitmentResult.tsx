// RecruitmentResult — 结果页（recruitment-local-executor §7.3）。
// 五态：已投递 / 已投过 / 结果未知 / 被平台阻断 / 失败；unknown 显示核对命令，绝不说「已投递」。

import { resultView } from "@/lib/recruitmentGate";

export type Outcome = "submitted" | "already_applied" | "unknown" | "blocked" | "failed";

const TONE_CLASS: Record<NonNullable<ReturnType<typeof resultView>["tone"]>, string> = {
  success: "border-green-600/50 text-green-700 dark:text-green-400",
  muted: "border-border text-muted-foreground",
  warning: "border-amber-500/50 text-amber-700 dark:text-amber-400",
  danger: "border-red-500/50 text-red-700 dark:text-red-400",
};

export function RecruitmentResult({ outcome, errorCode }: { outcome: Outcome; errorCode?: string }) {
  const view = resultView(outcome);
  return (
    <section
      className={`rounded-lg border p-4 ${TONE_CLASS[view.tone]}`}
      data-testid={`recruitment-result-${outcome}`}
    >
      <p className="text-sm font-medium">{view.label}</p>
      {errorCode ? <p className="mt-1 text-xs opacity-80">错误码：{errorCode}</p> : null}
      {view.verifyCommand ? (
        <pre className="mt-2 overflow-x-auto rounded bg-muted px-2 py-1 text-xs">{view.verifyCommand}</pre>
      ) : null}
    </section>
  );
}