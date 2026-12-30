// 模板：由 dsm init --atoms 落到 <repo>/src/components/ui/。
// 只依赖 ./cn 与 ./recipes，不引仓内别名，任何 React+Tailwind 工程都能直接用。
import * as React from "react"
import { cn } from "./cn"
import { RECIPE, STATE, type FieldRecipe } from "../../components/ui/recipes"
import { emit, propsKeys } from "./observe"

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  /** 零视觉：不叠加原子件底色/边框/内距，只输出调用方 className（存量替换用，新增代码不要用） */
  unstyled?: boolean
  /** 控件配方（见 ./recipes.ts）。给了 recipe 就以它为准，unstyled 不再参与。 */
  recipe?: FieldRecipe
  /** 等宽文本（路径、命令、标识符） */
  mono?: boolean
  /** 校验失败态 */
  invalid?: boolean
}

const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, type, unstyled, recipe, mono, invalid, onChange, onFocus, onBlur, ...props }, ref) => {
    // 只发结构（哪个口径、哪类交互、带了哪些 prop 名），永不发输入的字
    const note = (evt: string) =>
      emit({
        comp: "Input",
        evt,
        recipe,
        state: invalid ? "invalid" : mono ? "mono" : undefined,
        propsKeys: propsKeys(props),
      })
    if (unstyled && recipe) {
      throw new Error('Input: recipe 与 unstyled 互斥（unstyled 是待还债务，recipe 是已归一）')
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
                  "flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm max-md:min-h-11 max-md:text-base ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50",
                  className
                )
        }
        ref={ref}
        {...props}
        onChange={(e) => {
          note("change")
          onChange?.(e)
        }}
        onFocus={(e) => {
          note("focus")
          onFocus?.(e)
        }}
        onBlur={(e) => {
          note("blur")
          onBlur?.(e)
        }}
      />
    )
  }
)
Input.displayName = "Input"

export { Input }
