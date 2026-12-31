// 模板（JS 版）：与 atoms/checkbox.tsx 是同一份契约。
import * as React from "react"
import { cn } from "./cn"
import { emit, propsKeys } from "./observe"

const Checkbox = React.forwardRef(({ className, unstyled, indeterminate, onChange, ...props }, ref) => {
  const inner = React.useRef(null)
  const setRefs = React.useCallback(
    (node) => {
      inner.current = node
      if (typeof ref === "function") ref(node)
      else if (ref) ref.current = node
    },
    [ref],
  )
  React.useEffect(() => {
    if (inner.current) inner.current.indeterminate = Boolean(indeterminate)
  }, [indeterminate])
  return (
    <input
      ref={setRefs}
      type="checkbox"
      className={unstyled ? className : cn("h-4 w-4 rounded border-slate-300 text-slate-900 focus-visible:ring-2 focus-visible:ring-slate-300 disabled:opacity-50 disabled:cursor-not-allowed", className)}
      onChange={(event) => {
        emit({
          comp: "Checkbox",
          evt: "change",
          state: props.disabled ? "disabled" : props.checked ? "checked" : "unchecked",
          outcome: props.disabled ? "blocked" : "ok",
          propsKeys: propsKeys(props),
        })
        onChange?.(event)
      }}
      {...props}
    />
  )
})
Checkbox.displayName = "Checkbox"

export { Checkbox }
