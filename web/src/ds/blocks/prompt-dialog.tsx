// 组合层（@ds/blocks）—— 依赖 atoms，允许业务形态，但同样只有一份。
//
// PromptDialog：原生 `window.prompt` 的替换。焦点陷阱 / Escape / 焦点归还全部复用 Dialog。
// 输入框是第一个可聚焦子元素，所以初始焦点落在输入框；取消在 DOM 顺序上先于确认
// （Escape = 取消），与 ConfirmDialog 同一条安全侧规则。
//
// hook 让调用点尽量贴近旧的 `window.prompt(...)`：
//   const v = await prompt({ title, defaultValue })   // 取消/ Esc → null
//
// **与 paas-tide 原实现唯一的差别**：原来两处兜底文案走 `react-i18next` 的
// `t("common.cancel") / t("common.confirm")`，等于让组件库依赖一个国际化框架。
// 现在 `labels` 是必填参数：组件库不拥有字符串，国际化是宿主的职责（adapter 层传进来）。
import * as React from "react"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@ds/atoms/dialog"
import { Button } from "@ds/atoms/button"
import { Input } from "@ds/atoms/input"
import { Label } from "@ds/atoms/label"

export interface PromptOptions {
  title: string
  /** 输入框上方的可选字段名。 */
  label?: string
  defaultValue?: string
  confirmLabel?: string
  cancelLabel?: string
}

/** 兜底文案，由宿主提供（通常是它的 i18n 层）。必填——组件库自己不拥有字符串。 */
export interface PromptLabels {
  confirm: string
  cancel: string
}

interface PendingPrompt extends PromptOptions {
  resolve: (value: string | null) => void
}

export function usePromptDialog(labels: PromptLabels) {
  const [pending, setPending] = React.useState<PendingPrompt | null>(null)
  const [value, setValue] = React.useState("")
  // 在 state updater 之外 resolve：StrictMode 的二次调用不会把同一个 promise resolve 两次。
  const pendingRef = React.useRef<PendingPrompt | null>(null)

  const prompt = React.useCallback((opts: PromptOptions) => {
    return new Promise<string | null>((resolve) => {
      const p = { ...opts, resolve }
      pendingRef.current = p
      setValue(opts.defaultValue ?? "")
      setPending(p)
    })
  }, [])

  const close = React.useCallback((next: string | null) => {
    const cur = pendingRef.current
    pendingRef.current = null
    setPending(null)
    cur?.resolve(next)
  }, [])

  const dialog = (
    <Dialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) close(null)
      }}
    >
      <DialogContent className="max-w-md" data-testid="prompt-dialog">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            close(value)
          }}
        >
          <DialogHeader>
            <DialogTitle>{pending?.title}</DialogTitle>
          </DialogHeader>
          {pending?.label ? (
            <Label className="mt-3 block text-xs text-muted-foreground" htmlFor="prompt-dialog-input">
              {pending.label}
            </Label>
          ) : null}
          <Input
            id="prompt-dialog-input"
            className="mt-1"
            autoFocus
            value={value}
            onChange={(e) => setValue(e.target.value)}
            data-testid="prompt-dialog-input"
          />
          <DialogFooter className="mt-4 gap-2 sm:gap-2">
            <Button type="button" variant="outline" onClick={() => close(null)} data-testid="prompt-dialog-cancel">
              {pending?.cancelLabel ?? labels.cancel}
            </Button>
            <Button type="submit" data-testid="prompt-dialog-confirm">
              {pending?.confirmLabel ?? labels.confirm}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )

  return { prompt, dialog }
}
