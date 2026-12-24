// 模板：由 dsm init / dsm sync-atoms 落到 <repo>/src/components/ui/。
// 只依赖 ./cn 与 ./observe，不引仓内别名，任何 React+Tailwind 工程都能直接用。
//
// 契约要点：这是原生 <input> 的包装，**不是**自绘控件。
// 页面里 `<input type="range" ...>` 换成 `<Range unstyled ...>` 必须是视觉与行为双恒等：
// 键盘、表单取值、浏览器原生 UI 全部走原生。type 归原子件所有（契约里 Omit<"type">），
// 所以替换时 map 的 dropProps 会把外面的 type 一起删掉。
import * as React from "react"
import { cn } from "./cn"
import { emit, propsKeys } from "./observe"

export interface RangeProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "type"> {
  /** 零视觉：只输出调用方 className（存量替换用，新增代码不要用） */
  unstyled?: boolean
}

const Range = React.forwardRef<HTMLInputElement, RangeProps>(
  ({ className, unstyled, onChange, ...props }, ref) => (
    <input
      ref={ref}
      type="range"
      className={unstyled ? className : cn("h-2 w-full cursor-pointer appearance-none rounded-full bg-slate-200 accent-slate-900 disabled:opacity-50 disabled:cursor-not-allowed", className)}
      onChange={(event) => {
        emit({
          comp: "Range",
          evt: "change",
          state: props.disabled ? "disabled" : undefined,
          outcome: props.disabled ? "blocked" : "ok",
          propsKeys: propsKeys(props),
        })
        onChange?.(event)
      }}
      {...props}
    />
  ),
)
Range.displayName = "Range"

export { Range }
