// 实现只有一份：@ds/atoms。仓侧 src/components/ui/card.tsx 退化为一行转发。
//
// 契约要点：Card 是**纯展示件**——只有 render，不发事件（展示件不越界：不该因为"画了个卡片"
// 就往遥测里写一条，那会把信号淹掉）。所有文案从 props 来，组件自己不拥有一条字符串。
//
// 海拔只声明一次：那根 1px hairline 边框**就是**海拔，下面不再叠阴影
// （1px 边框 + 软阴影 = 幽灵卡片，是最常见的一种脏）。
import * as React from "react"
import { cn } from "./cn"

export interface CardProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "title"> {
  title?: React.ReactNode
  actions?: React.ReactNode
}

const Card = React.forwardRef<HTMLDivElement, CardProps>(
  ({ className, title, actions, children, ...props }, ref) => (
    <div
      ref={ref}
      className={cn("rounded-md border border-border bg-card p-4 text-card-foreground", className)}
      {...props}
    >
      {(title != null || actions != null) && (
        <div className="mb-3 flex items-start justify-between gap-3">
          {title != null && <div className="min-w-0 text-sm font-semibold leading-6">{title}</div>}
          {actions != null && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </div>
  )
)
Card.displayName = "Card"

export { Card }
