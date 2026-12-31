// The one shared top bar for navigationStyle:"custom" pages (sessions, cron,
// login, share — the chat page keeps its own three-zone bar). Title centered
// between the back zone and a spacer balancing it; the capsule's width is
// reserved on the row so the title can never underlap it. Padded to the
// 88rpx hit bar per the touch standard.

import { Text, View } from "@tarojs/components";
import { topInsets } from "@/lib/top-insets";
import { safeBack } from "@/lib/nav";

export default function PageHeader({
  title,
  onBack,
  backless = false,
}: {
  title: string;
  // Omit for the standard back — pop the stack, or land on the kernel's
  // parent for this route when the page was opened directly (lib/nav.ts).
  // Pass a callback for in-page back (the cron viewer's 返回任务列表).
  onBack?: () => void;
  // A tab root has no parent: no back chevron at all (kernel rule 3).
  backless?: boolean;
}) {
  const ins = topInsets();
  return (
    <View
      className="page-header"
      style={{ paddingTop: `${ins.statusBar}px`, paddingRight: `${ins.capsuleReserve}px` }}
    >
      <View className="page-header-row" style={{ height: `${ins.navHeight}px` }}>
        {backless ? (
          // 占位保持标题居中：tab 根没有父级，但标题不该被挤到左边。
          <View className="page-header-back" />
        ) : onBack ? (
          <Text className="page-header-back" aria-label="返回" data-testid="mp-header-back" onClick={onBack}>
            ‹
          </Text>
        ) : (
          <Text
            className="page-header-back"
            aria-label="返回"
            data-testid="mp-header-back"
            onClick={() => safeBack()}
          >
            ‹
          </Text>
        )}
        <Text className="page-header-title">{title}</Text>
        <View className="page-header-spacer" />
      </View>
    </View>
  );
}
