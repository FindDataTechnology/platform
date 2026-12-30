// 模板：由 dsm init --atoms 落到 <repo>/src/components/ui/。
// 只依赖 ./cn 与 ./recipes，不引仓内别名，任何 React+Tailwind 工程都能直接用。
import * as React from "react"
import { cn } from "./cn"
import { RECIPE, STATE, type Recipe, type StateName } from "../../components/ui/recipes"
import { emit, propsKeys } from "./observe"

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /**
   * `bare` = 零视觉：只输出调用方给的 className，不加任何原子件的底色/内距/字号。
   *
   * 存在的理由只有一个：让「原生 <button> → Button」这一步可以做到**视觉零变化**的机械替换，
   * 从而使存量页面先统一到接入面（可被观测、可被统一改版），再逐页做视觉归一。
   * 它是过渡态，不是设计选项：新增代码不要用；台账里每个文件的 bare 数量就是待还的技术债。
   */
  variant?: "default" | "destructive" | "outline" | "secondary" | "ghost" | "link" | "bare"
  size?: "xs" | "sm" | "default" | "lg" | "icon"
  /**
   * 控件配方（见 ./recipes.ts）。给了 recipe 就以它为准，variant/size 不再参与。
   * 与 variant="bare" 互斥：一个控件要么已被归一（recipe），要么还在欠债（bare）。
   * 此时 className 只允许写布局类（w-full / mt-* / ml-auto …），闸门会查。
   */
  recipe?: Recipe
  /**
   * 状态叠加，仅与 recipe 搭配使用：
   * `active` 底色+强调（分段控件选中）、`selected` 只加底色（当前会话行）、
   * `current` 只加强调（当前项目）。
   */
  state?: StateName
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = "default", size = "default", recipe, state, onClick, ...props }, ref) => {
    // 按下即记一笔：outcome=blocked 说明「这个按钮看起来能点但其实是禁用的」，是真实的摩擦信号
    const press = (e: React.MouseEvent<HTMLButtonElement>) => {
      emit({
        comp: "Button",
        evt: "press",
        outcome: props.disabled ? "blocked" : "ok",
        recipe,
        state,
        variant: recipe ? undefined : variant,
        size: recipe ? undefined : size,
        propsKeys: propsKeys(props),
      })
      onClick?.(e)
    }
    // bare 必须完全短路：连 size 一起跳过，否则 h-10/px-4 会盖掉调用方自己的尺寸类。
    // 但手机上的 44pt 地板不能靠调用点自觉：真机审计里过滤片、刷新、重试、关闭、
    // 主题切换这批 bare 按钮全是 24–32px。这里只加“下限”不改尺寸类，min-height
    // 会压过调用方的 h-7/h-8；inline-flex 让纯文本按钮也吃到这个下限。
    if (variant === "bare") {
      if (recipe) {
        throw new Error('Button: recipe 与 variant="bare" 互斥（bare 是待还债务，recipe 是已归一）')
      }
      return (
        <button
          className={cn(className, "max-md:inline-flex max-md:min-h-11 max-md:min-w-11 max-md:items-center max-md:justify-center")}
          ref={ref}
          {...props}
          onClick={press}
        />
      )
    }
    if (recipe) {
      return <button className={cn(RECIPE[recipe], state && STATE[state], className)} ref={ref} {...props} onClick={press} />
    }
    return (
      <button
        className={cn(
          "inline-flex items-center justify-center rounded-md text-sm font-medium ring-offset-background transition-[background-color,box-shadow,color,transform] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50",
          variant === "default" && "bg-primary-deep text-primary-foreground shadow-sm hover:bg-primary-deep/90 active:translate-y-px",
          variant === "destructive" && "bg-destructive-deep text-destructive-foreground shadow-sm hover:bg-destructive-deep/90 active:translate-y-px",
          variant === "outline" && "border border-input bg-background hover:bg-accent hover:text-accent-foreground",
          variant === "secondary" && "bg-secondary text-secondary-foreground hover:bg-secondary/80",
          variant === "ghost" && "hover:bg-accent hover:text-accent-foreground",
          variant === "link" && "text-primary underline-offset-4 hover:underline",
          // Phones get the 44pt floor from the atom, once: every `size="sm"` /
          // `size="xs"` / icon button anywhere in the tree is a real fingertip
          // target below md, while desktop keeps its denser 28–40px metrics.
          // (mobile-clients#S-mobile-touch-and-perf-gate; min-height wins over
          // h-7/h-9, so no call site has to repeat the rule.)
          size === "xs" && "h-7 rounded-md px-2 text-xs max-md:min-h-11 max-md:min-w-11 max-md:px-3",
          size === "default" && "h-10 px-4 py-2 max-md:min-h-11",
          size === "sm" && "h-9 rounded-md px-3 max-md:min-h-11",
          size === "lg" && "h-11 rounded-md px-8",
          size === "icon" && "h-10 w-10 max-md:min-h-11 max-md:min-w-11",
          className
        )}
        ref={ref}
        {...props}
        onClick={press}
      />
    )
  }
)
Button.displayName = "Button"

export { Button }
