// 实现只有一份：@ds/atoms。仓侧 src/components/ui/dialog.tsx 退化为一行转发。
//
// 契约要点（这些不是可选装饰，去掉就是把人挡在门外）：
// - Escape 关闭；Tab 在弹层内循环（焦点陷阱）；关闭后焦点回到打开它的那个元素。
// - `role="dialog"` + `aria-modal` + `data-state="open"`：站内其它弹层靠
//   `[role="dialog"][data-state="open"]` 判断"键盘该让给谁"，改属性名会静默破坏嵌套弹层。
// - 初始焦点落在第一个可聚焦子节点，没有就落在弹层根。
//
// 一个已经踩过的坑记在这里：调用方通常传内联箭头函数当 onOpenChange，父级每敲一个键都是
// 新函数；若 effect 依赖它，就会每个字符跑一次 cleanup → 焦点被还回 opener 再被抢到第一个
// 输入框，表现为"打字时光标老是跳走"。所以 onOpenChange 存 ref，effect 只依赖 open。
import * as React from "react"
import { createPortal } from "react-dom"
import { cn } from "./cn"

/**
 * 全站焦点陷阱共用的可聚焦子节点口径（弹层自己的 trap 与宿主特化变体共享同一条）。
 */
export const FOCUSABLE_SELECTOR =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export interface DialogProps {
  open?: boolean
  onOpenChange?: (open: boolean) => void
  children: React.ReactNode
}

function Dialog({ open, onOpenChange, children }: DialogProps) {
  const rootRef = React.useRef<HTMLDivElement>(null)
  const restoreRef = React.useRef<HTMLElement | null>(null)
  const onOpenChangeRef = React.useRef(onOpenChange)
  onOpenChangeRef.current = onOpenChange
  const focusables = React.useCallback(
    () =>
      rootRef.current
        ? Array.from(rootRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
            (el) => !(el as HTMLButtonElement).disabled && el.offsetParent !== null
          )
        : [],
    []
  )

  React.useEffect(() => {
    if (!open) return
    restoreRef.current = document.activeElement as HTMLElement | null
    const f = focusables()
    ;(f[0] ?? rootRef.current)?.focus()

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onOpenChangeRef.current?.(false)
        return
      }
      if (e.key !== "Tab") return
      const list = focusables()
      if (!list.length) return
      const first = list[0]!
      const last = list[list.length - 1]!
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("keydown", onKey)
      restoreRef.current?.focus?.()
    }
  }, [open, focusables])

  if (!open) return null

  return createPortal(
    <div ref={rootRef} role="dialog" aria-modal="true" data-state="open" className="fixed inset-0 z-50">
      {/* 遮罩本身可点关闭；scrim 色由皮肤决定，没定义就退回一层黑 */}
      <div
        className="fixed inset-0 bg-[var(--color-scrim,rgb(0_0_0/0.5))] backdrop-blur-sm"
        onClick={() => onOpenChange?.(false)}
      />
      {/* max-h + 滚动：小屏上长表单仍然可用 */}
      <div className="fixed left-[50%] top-[50%] z-50 max-h-[90vh] w-full translate-x-[-50%] translate-y-[-50%] overflow-y-auto">
        {children}
      </div>
    </div>,
    document.body
  )
}

const DialogContent = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, children, ...props }, ref) => (
    <div
      ref={ref}
      tabIndex={-1}
      className={cn(
        "mx-auto w-full max-w-lg rounded-lg border bg-background p-6 shadow-lg",
        className
      )}
      {...props}
    >
      {children}
    </div>
  )
)
DialogContent.displayName = "DialogContent"

const DialogHeader = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn("flex flex-col space-y-1.5 text-center sm:text-left", className)} {...props} />
)
DialogHeader.displayName = "DialogHeader"

const DialogFooter = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn("flex flex-col-reverse sm:flex-row sm:justify-end sm:space-x-2", className)} {...props} />
)
DialogFooter.displayName = "DialogFooter"

const DialogTitle = React.forwardRef<HTMLHeadingElement, React.HTMLAttributes<HTMLHeadingElement>>(
  ({ className, ...props }, ref) => (
    <h2
      ref={ref}
      className={cn("flex items-center gap-2 text-lg font-semibold leading-none tracking-tight", className)}
      {...props}
    />
  )
)
DialogTitle.displayName = "DialogTitle"

const DialogDescription = React.forwardRef<HTMLParagraphElement, React.HTMLAttributes<HTMLParagraphElement>>(
  ({ className, ...props }, ref) => (
    <p ref={ref} className={cn("text-sm text-muted-foreground", className)} {...props} />
  )
)
DialogDescription.displayName = "DialogDescription"

export { Dialog, DialogContent, DialogHeader, DialogFooter, DialogTitle, DialogDescription }
