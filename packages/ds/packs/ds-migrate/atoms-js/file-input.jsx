// 模板（JS 版）：与 atoms/fileinput.tsx 是同一份契约。
import * as React from "react"
import { cn } from "./cn"
import { emit, propsKeys } from "./observe"

const FileInput = React.forwardRef(({ className, unstyled, onChange, ...props }, ref) => (
  <input
    ref={ref}
    type="file"
    className={unstyled ? className : cn("block w-full text-sm text-slate-600 file:mr-3 file:rounded file:border-0 file:bg-slate-900 file:px-3 file:py-1.5 file:text-sm file:text-white hover:file:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed", className)}
    onChange={(event) => {
      const picked = event.target.files ? event.target.files.length : 0
      emit({{ comp: "FileInput", evt: "change", state: props.disabled ? "disabled" : picked ? "selected" : "empty", outcome: props.disabled ? "blocked" : "ok", propsKeys: propsKeys(props) }})
      onChange?.(event)
    }}
    {...props}
  />
))
FileInput.displayName = "FileInput"

export { FileInput }
