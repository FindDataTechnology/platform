// 模板（JS 版）：由 dsm init 落到 <repo>/src/components/ui/。
import * as React from "react"
import { cn } from "./cn"
import { RECIPE, STATE } from "./recipes"
import { emit, propsKeys } from "./observe"

const Input = React.forwardRef(function Input(
  { className, type, unstyled, recipe, mono, invalid, onChange, onFocus, onBlur, ...props },
  ref,
) {
  if (unstyled && recipe) {
    throw new Error("Input: recipe 与 unstyled 互斥（unstyled 是待还债务，recipe 是已归一）")
  }
  // 只记「发生了哪一类交互」，永不记输入了什么
  const note = (evt) => (e) => {
    emit({ comp: "Input", evt, recipe, state: invalid ? "invalid" : mono ? "mono" : undefined, propsKeys: propsKeys(props) })
    if (evt === "change") onChange?.(e)
    else if (evt === "focus") onFocus?.(e)
    else onBlur?.(e)
  }
  return (
    <input
      type={type}
      className={
        unstyled
          ? className
          : recipe
            ? cn(RECIPE[recipe], mono && STATE.mono, invalid && STATE.invalid, className)
            : cn(
                "flex h-10 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-50",
                className,
              )
      }
      ref={ref}
      {...props}
      onChange={note("change")}
      onFocus={note("focus")}
      onBlur={note("blur")}
    />
  )
})

export { Input }
