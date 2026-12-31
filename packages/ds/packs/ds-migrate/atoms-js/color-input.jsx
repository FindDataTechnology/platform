// 模板（JS 版）：与 atoms/colorinput.tsx 是同一份契约。
import * as React from "react"
import { cn } from "./cn"
import { emit, propsKeys } from "./observe"

const ColorInput = React.forwardRef(({ className, unstyled, onChange, ...props }, ref) => (
  <input
    ref={ref}
    type="color"
    className={unstyled ? className : cn("h-9 w-12 cursor-pointer rounded border border-slate-300 bg-transparent p-0 disabled:opacity-50 disabled:cursor-not-allowed", className)}
    onChange={(event) => {
      emit({{ comp: "ColorInput", evt: "change", state: props.disabled ? "disabled" : undefined, outcome: props.disabled ? "blocked" : "ok", propsKeys: propsKeys(props) }})
      onChange?.(event)
    }}
    {...props}
  />
))
ColorInput.displayName = "ColorInput"

export { ColorInput }
