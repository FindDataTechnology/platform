/**
 * @deprecated Frozen old primitive (component-library-base-ui 5.2).
 * New code must use `@finddatatechnology/facet-components`; this file’s
 * destination is listed in docs/component-library-migration.md. Existing
 * imports only shrink — design-lint’s `frozen-old-primitive` rule refuses a new
 * `@/components/ui/*` import and names the offending file.
 */
import * as React from "react"
import { cn } from "@/lib/utils"
import { RECIPE, STATE, type FieldRecipe } from "./recipes"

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
  ({ className, type, unstyled, recipe, mono, invalid, ...props }, ref) => {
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
                  "flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50",
                  className
                )
        }
        ref={ref}
        {...props}
      />
    )
  }
)
Input.displayName = "Input"

export { Input }
