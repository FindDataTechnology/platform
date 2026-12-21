/**
 * @deprecated Frozen old primitive (component-library-base-ui 5.2).
 * New code must use `@finddatatechnology/facet-components`; this file’s
 * destination is listed in docs/component-library-migration.md. Existing
 * imports only shrink — design-lint’s `frozen-old-primitive` rule refuses a new
 * `@/components/ui/*` import and names the offending file.
 */
import * as React from "react"
import { useTranslation } from "react-i18next"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

// PromptDialog — the themed replacement for native `window.prompt`. Reuses
// ui/dialog's focus trap, Escape handling and focus restore verbatim. The input
// is the first focusable child, so initial focus lands there; Cancel precedes
// Confirm in DOM order (Escape = cancel), matching ConfirmDialog's safe side.
//
// The hook keeps call sites as close to the old `window.prompt(...)` as the
// async gap allows: `const v = await prompt({ title, defaultValue })` resolves
// the value, or `null` on cancel/Escape.

export interface PromptOptions {
  title: string
  /** Optional field label above the input. */
  label?: string
  defaultValue?: string
  confirmLabel?: string
  cancelLabel?: string
}

interface PendingPrompt extends PromptOptions {
  resolve: (value: string | null) => void
}

export function usePromptDialog() {
  const { t } = useTranslation()
  const [pending, setPending] = React.useState<PendingPrompt | null>(null)
  const [value, setValue] = React.useState("")
  // Resolve outside the state updater so StrictMode's double-invoke can't
  // resolve the same promise twice.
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
    <Dialog open={pending !== null} onOpenChange={(open) => { if (!open) close(null) }}>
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
              {pending?.cancelLabel ?? t("common.cancel")}
            </Button>
            <Button type="submit" data-testid="prompt-dialog-confirm">
              {pending?.confirmLabel ?? t("common.confirm")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )

  return { prompt, dialog }
}
