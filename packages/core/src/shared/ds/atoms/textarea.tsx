// 模板：由 dsm init --atoms 落到 <repo>/src/components/ui/。
// 只依赖 ./cn 与 ./recipes，不引仓内别名，任何 React+Tailwind 工程都能直接用。
import * as React from "react"
import { cn } from "./cn"
import { RECIPE, type FieldRecipe } from "../../components/ui/recipes"
import { emit, propsKeys } from "./observe"

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  /** 零视觉：不叠加原子件样式（存量替换用，新增代码不要用） */
  unstyled?: boolean
  /** 控件配方（见 ./recipes.ts）。给了 recipe 就以它为准，unstyled 不再参与。 */
  recipe?: FieldRecipe
}

const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, unstyled, recipe, onChange, onFocus, onBlur, ...props }, ref) => {
    const note = (evt: string) => emit({ comp: "Textarea", evt, recipe, propsKeys: propsKeys(props) })
    if (unstyled && recipe) {
      throw new Error('Textarea: recipe 与 unstyled 互斥（unstyled 是待还债务，recipe 是已归一）')
    }
    return (
      <textarea
        className={
          unstyled
            ? className
            : recipe
              ? cn(RECIPE[recipe], className)
              : cn(
                  "flex min-h-[80px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50",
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
Textarea.displayName = "Textarea"

export { Textarea }
