// 模板（JS 版）：由 dsm init 落到 <repo>/src/components/ui/。
// 只依赖 ./cn 与 ./recipes，不引仓内别名，任何 React + Tailwind 工程都能直接用。
import * as React from "react"
import { cn } from "./cn"
import { RECIPE, STATE } from "./recipes"
import { emit, propsKeys } from "./observe"

/**
 * `bare` = 零视觉：只输出调用方给的 className，不加原子件的底色/内距/字号。
 * 存在的理由只有一个：让「原生 <button> → Button」做到**视觉零变化**的机械替换，
 * 使存量页面先统一到接入面（可被观测、可被统一改版），再逐页做视觉归一。
 * 它是过渡态，不是设计选项：新增代码不要用。
 */
const Button = React.forwardRef(function Button(
  { className, variant = "default", size = "default", recipe, state, onClick, ...props },
  ref,
) {
  // 按下即记一笔：outcome=blocked 说明「看着能点其实是禁用的」，是真实的摩擦信号
  const press = (e) => {
    emit({
      comp: "Button",
      evt: "press",
      outcome: props.disabled ? "blocked" : "ok",
      recipe,
      state,
      variant,
      size,
      propsKeys: propsKeys(props),
    })
    onClick?.(e)
  }

  if (variant === "bare") {
    if (recipe) {
      throw new Error('Button: recipe 与 variant="bare" 互斥（bare 是待还债务，recipe 是已归一）')
    }
    return <button className={className} ref={ref} {...props} onClick={press} />
  }
  if (recipe) {
    return <button className={cn(RECIPE[recipe], state && STATE[state], className)} ref={ref} {...props} onClick={press} />
  }
  return (
    <button
      className={cn(
        "inline-flex items-center justify-center rounded-md text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50",
        variant === "default" && "bg-slate-900 text-white hover:bg-slate-800",
        variant === "destructive" && "bg-red-600 text-white hover:bg-red-500",
        variant === "outline" && "border border-slate-300 bg-transparent hover:bg-slate-100",
        variant === "secondary" && "bg-slate-100 text-slate-900 hover:bg-slate-200",
        variant === "ghost" && "hover:bg-slate-100",
        variant === "link" && "underline-offset-4 hover:underline",
        size === "xs" && "h-7 rounded-md px-2 text-xs",
        size === "default" && "h-10 px-4 py-2",
        size === "sm" && "h-9 rounded-md px-3",
        size === "lg" && "h-11 rounded-md px-8",
        size === "icon" && "h-10 w-10",
        className,
      )}
      ref={ref}
      {...props}
      onClick={press}
    />
  )
})

export { Button }
