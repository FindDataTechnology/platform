/**
 * @deprecated Frozen old primitive (component-library-base-ui 5.2).
 * New code must use `@finddatatechnology/facet-components`; this file’s
 * destination is listed in docs/component-library-migration.md. Existing
 * imports only shrink — design-lint’s `frozen-old-primitive` rule refuses a new
 * `@/components/ui/*` import and names the offending file.
 */
import * as React from "react"
import { cn } from "@/lib/utils"
import { RECIPE, type FieldRecipe } from "./recipes"
import { emit } from "./observe"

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
    // 「选了一次」是结构事实；选了哪一项是用户数据，不发
    const pick = (e: React.ChangeEvent<HTMLSelectElement>) => {
      emit({ comp: "Select", evt: "pick", recipe })
      onChange?.(e)
    }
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
                  "h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
                  className
                )
        }
        {...props}
        onChange={pick}
      >
        {children}
      </select>
    )
  }
)
Select.displayName = "Select"

export { Select }
