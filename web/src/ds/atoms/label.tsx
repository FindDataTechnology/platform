// 实现只有一份：@ds/atoms。仓侧 src/components/ui/label.tsx 退化为一行转发。
//
// 纯展示件（只有 render）。`peer-disabled:*` 依赖父级把 Label 与控件放在同一个
// `.peer` 容器里——这是 form-field 组合件的责任，不是 Label 自己去找兄弟节点。
import * as React from "react"
import { cn } from "./cn"

const Label = React.forwardRef<HTMLLabelElement, React.LabelHTMLAttributes<HTMLLabelElement>>(
  ({ className, ...props }, ref) => (
    <label
      ref={ref}
      className={cn(
        "text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70",
        className
      )}
      {...props}
    />
  )
)
Label.displayName = "Label"

export { Label }
