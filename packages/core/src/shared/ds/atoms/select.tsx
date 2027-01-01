// 模板：由 dsm init --atoms 落到 <repo>/src/components/ui/。
// 只依赖 ./cn 与 ./recipes，不引仓内别名，任何 React+Tailwind 工程都能直接用。
import * as React from "react"
import { cn } from "./cn"
import { RECIPE, type FieldRecipe } from "../../components/ui/recipes"
import { emit, propsKeys } from "./observe"

// Select — the themed wrapper over the NATIVE select (design D2: no combobox).
// Native gives focus, typing, IME and screen-reader semantics for free, so the
// 23 hand-rolled `<select>` sites can move in one tag swap. Options are plain
// children, exactly as with the native element.

export interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  /** 零视觉：不叠加原子件样式（存量替换用，新增代码不要用） */
  unstyled?: boolean
  /** 控件配方（见 ./recipes.ts）。给了 recipe 就以它为准，unstyled 不再参与。 */
  recipe?: FieldRecipe
}

const Select = React.forwardRef<HTMLSelectElement, SelectProps>(
  ({ className, children, unstyled, recipe, onChange, ...props }, ref) => {
    if (unstyled && recipe) {
      throw new Error('Select: recipe 与 unstyled 互斥（unstyled 是待还债务，recipe 是已归一）')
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
                  "h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground transition-colors max-md:min-h-11 max-md:text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
                  className
                )
        }
        {...props}
        onChange={(e) => {
          // 只记「选了一次」，不记选了哪一项（选项值可能带业务标识）
          emit({ comp: "Select", evt: "pick", recipe, propsKeys: propsKeys(props) })
          onChange?.(e)
        }}
      >
        {children}
      </select>
    )
  }
)
Select.displayName = "Select"

export { Select }
