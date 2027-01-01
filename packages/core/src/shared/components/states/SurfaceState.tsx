// 统一的读面状态：加载 / 空 / 错误 / 未知，四种状态一套外观、一套 testid。
//
// 为什么要统一：能力页、pack 页、看板页过去各写一段「加载中… / 加载失败」的
// 裸 <p>，同一个故障在不同页面上长得不一样，验收脚本也只能逐个匹配。这里把
// 状态收敛成一处——底下的四态外观来自 FD components 的 `ui-states`（不 fork，
// 只做适配），本文件补的是「状态 → 语义、testid、可重试」这一层。
import type { ReactNode } from "react";
import {
  EmptyState,
  ErrorState,
  LoadingState,
} from "@finddatatechnology/facet-components/ui-states";

export type SurfaceStatus = "loading" | "error" | "empty" | "unknown";

export interface SurfaceStateProps {
  status: SurfaceStatus;
  /** 覆盖默认文案（已由调用方按语言解析）。 */
  title?: string;
  description?: string;
  /** 根节点 testid；默认 `surface-state-<status>`。 */
  testId?: string;
  /** loading 的骨架形状。 */
  loadingType?: "table" | "card" | "list" | "chart" | "full";
  onRetry?: () => void;
  retryLabel?: string;
  action?: { label: string; onClick: () => void; testId?: string } | null;
  compact?: boolean;
  children?: ReactNode;
}

export function SurfaceState({
  status,
  title,
  description,
  testId,
  loadingType = "card",
  onRetry,
  retryLabel,
  action,
  compact = false,
}: SurfaceStateProps) {
  const rootTestId = testId ?? `surface-state-${status}`;
  if (status === "loading") {
    return <LoadingState type={loadingType} label={title} testId={rootTestId} />;
  }
  if (status === "error") {
    return (
      <ErrorState
        message={title ?? "加载失败"}
        retryable={Boolean(onRetry)}
        onRetry={onRetry}
        testId={rootTestId}
        compact={compact}
        labels={retryLabel ? { retry: retryLabel } : undefined}
      />
    );
  }
  // empty 与 unknown 的区别是语义：empty = 确实没有数据；unknown = 没读到
  // 该对象（可能已下线、id 拼错），所以 unknown 永远给一条"回到列表"的出口。
  return (
    <EmptyState
      title={title ?? (status === "unknown" ? "没有找到这个对象" : "暂时没有内容")}
      description={description}
      size={compact ? "sm" : "md"}
      testId={rootTestId}
      action={action ?? null}
    />
  );
}
