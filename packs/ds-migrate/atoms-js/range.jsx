// 模板（JS 版）：与 atoms/range.tsx 是同一份契约。
import * as React from "react"
import { cn } from "./cn"
import { emit, propsKeys } from "./observe"

const Range = React.forwardRef(({ className, unstyled, onChange, ...props }, ref) => (
  <input
    ref={ref}
    type="range"
    className={unstyled ? className : cn("h-2 w-full cursor-pointer appearance-none rounded-full bg-slate-200 accent-slate-900 disabled:opacity-50 disabled:cursor-not-allowed", className)}
    onChange={(event) => {
      emit({{ comp: "Range", evt: "change", state: props.disabled ? "disabled" : undefined, outcome: props.disabled ? "blocked" : "ok", propsKeys: propsKeys(props) }})
      onChange?.(event)
    }}
    {...props}
  />
))
Range.displayName = "Range"

export { Range }
