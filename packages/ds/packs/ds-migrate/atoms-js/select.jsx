// 模板（JS 版）：Select 是对**原生** select 的主题包装（决定 D2：不自造 combobox）。
// 原生自带焦点、输入、IME 与读屏语义，存量 <select> 可以一次标签替换就搬进来。
import * as React from "react"
import { cn } from "./cn"
import { RECIPE } from "./recipes"
import { emit } from "./observe"

const Select = React.forwardRef(function Select({ className, children, unstyled, recipe, onChange, ...props }, ref) {
  if (unstyled && recipe) {
    throw new Error("Select: recipe 与 unstyled 互斥（unstyled 是待还债务，recipe 是已归一）")
  }
  // 「选了一次」是结构事实；选了哪一项是用户数据，不发
  const pick = (e) => {
    emit({ comp: "Select", evt: "pick", recipe })
    onChange?.(e)
  }
  return (
    <select
      ref={ref}
      className={
        unstyled
          ? className
          : recipe
            ? cn(RECIPE[recipe], className)
            : cn(
                "h-10 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 disabled:pointer-events-none disabled:opacity-50",
                className,
              )
      }
      {...props}
      onChange={pick}
    >
      {children}
    </select>
  )
})

export { Select }
