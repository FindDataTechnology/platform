// 组合层（@ds/blocks）—— 依赖 atoms，允许业务形态，但同样只有一份。
//
// PageShell：工作面的固定标题层级。它存在的理由是一次视觉评审发现"页面标题老是输给筛选条和
// 数据行"（heading hierarchy collapse）。契约是结构性的：标题永远是第一阅读点；动作右对齐在它旁边；
// 筛选在 header **下面**、绝不在上面；body 在壳内滚动，header 保持不动。文案全部 props。
//
// 两个变体共用同一套标题字号（字号不是页面的自由变量）：
//   default    —— 列表 / 表单页：header + 可选 filters + 可滚动 body。
//   full-bleed —— 画布页（聊天、房间、工作台、舰队）：单行窄 header（可选 back · 标题 · status · actions）
//                 盖在 flex-1 / min-h-0 的内容槽上，内容槽**不自建滚动**，画布保留自己的分栏与滚动。
//
// 左上角那截留白不是常量：md 以下抽屉开关在那儿，md+ 隐藏导航栏的唤回键在同一个位置
// （shell-space-ownership）。宿主在 App 根上标 `data-nav`，header 只在真有人占着那儿时才留白——
// 之前确实发生过"标题第一个字被一个看不见的按钮盖住"。没有 data-nav 的宿主自动退回 md:pl-6。
import * as React from "react"
import { cn } from "@ds/atoms/cn"

export interface PageShellProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "title"> {
  title: React.ReactNode
  /** 标题自身的 testid：标题文本是 e2e 的断言，id 只提供锚点。 */
  titleTestId?: string
  subtitle?: React.ReactNode
  actions?: React.ReactNode
  filters?: React.ReactNode
  /** 仅 full-bleed：标题前的前导控件（例如返回键）。 */
  back?: React.ReactNode
  /** 仅 full-bleed：标题旁的状态指示。 */
  status?: React.ReactNode
  /** default = 列表/表单壳；full-bleed = 画布壳（不自建滚动）。 */
  variant?: "default" | "full-bleed"
  /** Inside a modal/sheet (e.g. Settings → Models): no app-drawer gutter and
      no nested scroll container — the host surface owns the scroll. */
  embedded?: boolean
  children: React.ReactNode
  className?: string
  bodyClassName?: string
}

const HEADING = "text-xl font-semibold leading-8 tracking-tight text-foreground"

// 56px: the below-md drawer toggle is a 44pt target at left-2, so 48px of
// gutter (the old 28px-button value) put the title's first glyph under it —
// exactly the "标题第一个字被看不见的按钮盖住" regression this file exists for.
const HEADER_GUTTER = "pl-14 md:pl-6 md:group-data-[nav=hidden]:pl-12"

export function PageShell({
  title,
  titleTestId,
  subtitle,
  actions,
  filters,
  back,
  status,
  variant = "default",
  embedded = false,
  children,
  className,
  bodyClassName,
  ...props
}: PageShellProps) {
  if (variant === "full-bleed") {
    return (
      <div className={cn("flex h-full flex-col overflow-hidden", className)} {...props}>
        {/* md 以下抽屉开关浮在左上，md+ 隐藏导航栏把唤回键放在同一位置；两种情况 header 都要留出这截 */}
        <header
          className={cn(
            "flex shrink-0 items-center gap-2 border-b border-border/60 pb-2 pr-4 pt-3 md:pr-6",
            HEADER_GUTTER
          )}
        >
          {back != null && <div className="shrink-0">{back}</div>}
          <div className="flex min-w-0 flex-1 flex-col justify-center">
            <h1 className={cn(HEADING, "truncate leading-tight")} data-testid={titleTestId}>
              {title}
            </h1>
            {subtitle != null && (
              <div className="mt-0.5 truncate text-xs text-muted-foreground">{subtitle}</div>
            )}
          </div>
          {status != null && <span className="shrink-0">{status}</span>}
          {actions != null && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </header>
        <div className={cn("flex min-h-0 flex-1 flex-col", bodyClassName)}>{children}</div>
      </div>
    )
  }

  return (
    <div className={cn(embedded ? "flex flex-col" : "flex h-full flex-col overflow-hidden", className)} {...props}>
      {/* md 以下抽屉开关占左上，header 留出这截——否则每个页面标题的第一个字都被它盖住
          （2026-11-09 在 640px 实测：「素材市场」的「材」丢了）。桌面恢复常规内距。
          embedded（设置弹层内）没有抽屉开关，不再留 48px 左侧空槽。 */}
      <header
        className={cn(
          "flex shrink-0 flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 pb-3 pt-4 md:px-6 md:pl-6",
          embedded ? "pl-4" : "pl-14",
        )}
      >
        {/* Keep a readable title column on phones. When the actions cannot fit
            beside 12rem of title (e.g. two buttons on a 390px viewport), the
            action row wraps below the title instead of squeezing the subtitle
            into a one-character column. */}
        <div className="min-w-[12rem] flex-1">
          <h1 className={HEADING} data-testid={titleTestId}>
            {title}
          </h1>
          {subtitle != null && <p className="mt-1 text-sm leading-5 text-muted-foreground">{subtitle}</p>}
        </div>
        {actions != null && (
          <div className="ml-auto flex min-w-0 max-w-full shrink-0 flex-wrap items-center gap-2">
            {actions}
          </div>
        )}
      </header>
      {filters != null && <div className="shrink-0 px-4 pb-3 md:px-6">{filters}</div>}
      <div
        className={cn(
          "px-4 pb-[calc(1rem+var(--facet-copilot-safe-bottom,0px))] md:px-6",
          !embedded && "min-h-0 flex-1 overflow-y-auto",
          bodyClassName,
        )}
      >
        {children}
      </div>
    </div>
  )
}
