// 实现只有一份：@ds/atoms。仓侧 src/components/ui/tooltip.tsx 退化为一行转发。
//
// 契约要点：这是站内 `title=` 的替代品。悬停 300ms 才出现，键盘 focus **立即**出现
// （键盘用户已经为"聚焦"付过代价了），blur / Escape 关闭。文案从 props 来。
//
// 纯展示件，不发事件：tooltip 打开是"看"，不是"操作"，不该进遥测。
import * as React from "react"
import { cn } from "./cn"

export const TOOLTIP_SHOW_DELAY = 300

export interface TooltipProps {
  content: React.ReactNode
  side?: "top" | "bottom"
  delayMs?: number
  children: React.ReactElement
  className?: string
}

/** 键盘聚焦要不要延迟：不要（纯函数，便于断言） */
export function tooltipShouldOpenOnFocus(): boolean {
  return true
}

export function Tooltip({ content, side = "top", delayMs = TOOLTIP_SHOW_DELAY, children, className }: TooltipProps) {
  const [open, setOpen] = React.useState(false)
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  React.useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
    },
    []
  )
  const show = (immediate: boolean) => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setOpen(true), immediate ? 0 : delayMs)
  }
  const hide = () => {
    if (timer.current) clearTimeout(timer.current)
    setOpen(false)
  }
  return (
    <span
      className={cn("relative inline-flex", className)}
      onMouseEnter={() => show(false)}
      onMouseLeave={hide}
      onFocus={() => show(tooltipShouldOpenOnFocus())}
      onBlur={hide}
      onKeyDown={(e) => {
        if (e.key === "Escape") hide()
      }}
    >
      {children}
      {open && (
        <span
          role="tooltip"
          className={cn(
            "pointer-events-none absolute left-1/2 z-50 -translate-x-1/2 whitespace-nowrap rounded-md border border-border bg-popover px-2 py-1 text-xs text-popover-foreground",
            side === "top" ? "bottom-full mb-1" : "top-full mt-1"
          )}
        >
          {content}
        </span>
      )}
    </span>
  )
}
