// 模板（JS 版）：由 dsm init 落到 <repo>/src/components/ui/。
import * as React from "react"
import { cn } from "./cn"
import { RECIPE } from "./recipes"
import { emit, propsKeys } from "./observe"

const Textarea = React.forwardRef(function Textarea(
  { className, unstyled, recipe, onChange, onFocus, onBlur, ...props },
  ref,
) {
  if (unstyled && recipe) {
    throw new Error("Textarea: recipe 与 unstyled 互斥（unstyled 是待还债务，recipe 是已归一）")
  }
  const note = (evt) => (e) => {
    emit({ comp: "Textarea", evt, recipe, propsKeys: propsKeys(props) })
    if (evt === "change") onChange?.(e)
    else if (evt === "focus") onFocus?.(e)
    else onBlur?.(e)
  }
  return (
    <textarea
      className={
        unstyled
          ? className
          : recipe
            ? cn(RECIPE[recipe], className)
            : cn(
                "flex min-h-[80px] w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-50",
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

export { Textarea }
