// 组合层（@ds/blocks）—— 依赖 atoms，允许业务形态，但同样只有一份。
//
// ConfirmDialog：原生 `window.confirm` 的替换。焦点陷阱 / Escape / 焦点归还全部复用 Dialog。
// 两条钉住的行为：
//   1. **取消在确认之前**（DOM 顺序），于是 Dialog 的"聚焦第一个可聚焦元素"把键盘落在安全的一侧。
//      反过来写，回车就会执行破坏性操作——这是这一条存在的唯一理由。
//   2. `danger` 变体把确认键涂成 destructive；Escape 等同取消（Dialog 负责）。
// 所有文案来自 props，组件自己不拥有字符串。
import * as React from "react"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@ds/atoms/dialog"
import { Button } from "@ds/atoms/button"

export interface ConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: React.ReactNode
  confirmLabel: string
  cancelLabel: string
  onConfirm: () => void
  variant?: "default" | "danger"
  /** 确认后是否自动关闭（默认是）。异步确认、失败要留在弹层里时传 false，由父级管生命周期。 */
  closeOnConfirm?: boolean
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  onConfirm,
  variant = "default",
  closeOnConfirm = true,
}: ConfirmDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* testid 与 data-variant 挂在共享组件上：规范里断言的契约（danger 变体、安全侧初始焦点、
          Esc 等同取消）在**一处**可断，不必每个调用点各写一遍。 */}
      <DialogContent className="max-w-md" data-testid="confirm-dialog" data-variant={variant}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description != null && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <DialogFooter className="gap-2 sm:gap-2">
          <Button
            type="button"
            variant="outline"
            data-testid="confirm-dialog-cancel"
            onClick={() => onOpenChange(false)}
          >
            {cancelLabel}
          </Button>
          <Button
            type="button"
            data-testid="confirm-dialog-confirm"
            variant={variant === "danger" ? "destructive" : "default"}
            onClick={() => {
              onConfirm()
              if (closeOnConfirm) onOpenChange(false)
            }}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
