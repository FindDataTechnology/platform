// 模板（JS 版）：与 atoms/table.tsx 是同一份契约。只包原生 <table>，子结构原样。
import * as React from "react"
import { cn } from "./cn"

const Table = React.forwardRef(({ className, unstyled, ...props }, ref) => (
  <table ref={ref} className={unstyled ? className : cn("w-full caption-bottom text-sm", className)} {...props} />
))
Table.displayName = "Table"

export { Table }
