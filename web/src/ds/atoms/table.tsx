// 模板：由 dsm init / dsm sync-atoms 落到 <repo>/src/components/ui/。
// 只依赖 ./cn，任何 React+Tailwind 工程都能直接用。
//
// 契约要点：这是原生 <table> 的包装，不是 DataTable。
// 存量页面的表格自带表壳/列宽/斑马纹，迁移只允许「换标签、不改结构」：
// `<table className="...">{children}</table>` → `<Table unstyled className="...">{children}</Table>`。
// thead/tbody/tr/th/td/colgroup/caption 全部原样留在页面里——它们不是原子件的私有语法，
// 而是 HTML 表格语义本身；把它收进 DataTable 会逼所有页面重写结构，那不是迁移。
import * as React from "react"
import { cn } from "./cn"

export interface TableProps extends React.TableHTMLAttributes<HTMLTableElement> {
  /** 零视觉：只输出调用方 className（存量替换用，新增代码不要用） */
  unstyled?: boolean
}

const Table = React.forwardRef<HTMLTableElement, TableProps>(({ className, unstyled, ...props }, ref) => (
  <table ref={ref} className={unstyled ? className : cn("w-full caption-bottom text-sm", className)} {...props} />
))
Table.displayName = "Table"

export { Table }
