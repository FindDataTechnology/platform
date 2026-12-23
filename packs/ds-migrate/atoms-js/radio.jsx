// 模板（JS 版）：与 atoms/radio.tsx 是同一份契约。
import * as React from "react"
import { cn } from "./cn"
import { emit, propsKeys } from "./observe"

const Radio = React.forwardRef(({ className, unstyled, onChange, ...props }, ref) => (
  <input
    ref={ref}
    type="radio"
    className={unstyled ? className : cn("h-4 w-4 rounded-full border-slate-300 text-slate-900 focus-visible:ring-2 focus-visible:ring-slate-300 disabled:opacity-50 disabled:cursor-not-allowed", className)}
    onChange={(event) => {
      emit({{ comp: "Radio", evt: "change", state: props.disabled ? "disabled" : props.checked ? "checked" : "unchecked", outcome: props.disabled ? "blocked" : "ok", propsKeys: propsKeys(props) }})
      onChange?.(event)
    }}
    {...props}
  />
))
Radio.displayName = "Radio"

export { Radio }
