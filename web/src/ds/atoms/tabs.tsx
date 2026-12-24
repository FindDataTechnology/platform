// 实现只有一份：@ds/atoms。仓侧 src/components/ui/tabs.tsx 退化为一行转发。
//
// 契约要点：一条键盘契约管所有 tab bar —— 方向键同时移动焦点**和**视图（面板跟随选中项），
// Home/End 跳到首/末个可用项，禁用的 tab 会被跨过（自动激活，不是"焦点走一圈再回车"）。
// 只拥有 tablist，不拥有面板：面板由父级根据 value 渲染。文案全部来自 items，组件零字符串。
import * as React from "react"
import { cn } from "./cn"

export interface TabItem {
  id: string
  label: React.ReactNode
  disabled?: boolean
}

export type TabKey = "ArrowRight" | "ArrowLeft" | "Home" | "End"

/** 纯函数：返回按键后应聚焦的可用下标，没有可用项返回 -1。方向键环绕，禁用项双向跨过。 */
export function tabFocusStep(items: { disabled?: boolean }[], from: number, key: TabKey): number {
  const n = items.length
  if (!n) return -1
  const enabled = (i: number) => i >= 0 && i < n && items[i] && !items[i].disabled
  if (key === "Home") {
    for (let i = 0; i < n; i++) if (enabled(i)) return i
    return -1
  }
  if (key === "End") {
    for (let i = n - 1; i >= 0; i--) if (enabled(i)) return i
    return -1
  }
  const dir = key === "ArrowRight" ? 1 : -1
  let cur = from
  for (let k = 0; k < n; k++) {
    cur = ((cur + dir) % n + n) % n
    if (enabled(cur)) return cur
  }
  return -1
}

export interface TabsProps {
  items: TabItem[]
  value: string
  onChange: (id: string) => void
  className?: string
  /** 生成的 tab id 前缀；面板要接 aria-controls 时传一个 */
  idPrefix?: string
  ariaLabel?: string
  /**
   * 每个 tab 的额外属性。对外有公开测试契约（e2e 断言的 data-testid / data-active）的宿主
   * 从这里传，而不是再手搓一个 tab bar —— role、选中态、键盘契约仍归原子件所有。
   */
  itemProps?: (id: string) => Record<string, string | number | boolean | undefined>
}

export function Tabs({ items, value, onChange, className, idPrefix, ariaLabel, itemProps }: TabsProps) {
  const refs = React.useRef<(HTMLButtonElement | null)[]>([])
  const onKeyDown = (e: React.KeyboardEvent) => {
    const key = e.key as TabKey
    if (key !== "ArrowRight" && key !== "ArrowLeft" && key !== "Home" && key !== "End") return
    e.preventDefault()
    const from = items.findIndex((t) => t.id === value)
    const next = tabFocusStep(items, from < 0 ? 0 : from, key)
    const target = next >= 0 ? items[next] : undefined
    if (target) {
      onChange(target.id)
      refs.current[next]?.focus()
    }
  }
  return (
    <div
      role="tablist"
      aria-orientation="horizontal"
      aria-label={ariaLabel}
      onKeyDown={onKeyDown}
      className={cn("flex items-center gap-1", className)}
    >
      {items.map((item, i) => (
        <button
          key={item.id}
          type="button"
          ref={(el) => {
            refs.current[i] = el
          }}
          role="tab"
          id={idPrefix ? `${idPrefix}-tab-${item.id}` : undefined}
          aria-selected={item.id === value}
          disabled={item.disabled}
          tabIndex={item.id === value ? 0 : -1}
          onClick={() => onChange(item.id)}
          {...itemProps?.(item.id)}
          className={cn(
            "rounded-md px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 disabled:pointer-events-none disabled:opacity-50",
            item.id === value
              ? "bg-primary/12 text-primary"
              : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
            itemProps?.(item.id)?.className as string | undefined
          )}
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}
