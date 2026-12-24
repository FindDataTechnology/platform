// 模板：由 dsm init / dsm sync-atoms 落到 <repo>/src/components/ui/。
// 只依赖 ./cn 与 ./observe，不引仓内别名，任何 React+Tailwind 工程都能直接用。
//
// 契约要点：这是原生 <input type="checkbox"> 的包装，**不是**自绘勾选控件。
// 页面里 `<input type="checkbox" checked={x} onChange={f}>` 换成 `<Checkbox unstyled checked={x} onChange={f}>`
// 必须是视觉与行为双恒等：默认勾选态、半选（indeterminate）、键盘 Tab + 空格、表单提交值全都走原生。
import * as React from "react"
import { cn } from "./cn"
import { emit, propsKeys } from "./observe"

export interface CheckboxProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "type"> {
  /** 零视觉：不叠加原子件尺寸/边框，只输出调用方 className（存量替换用，新增代码不要用） */
  unstyled?: boolean
  /** 半选：原生 input 没有这个属性，只能通过 ref 设 DOM 属性，别人手写过一遍才不会漏 */
  indeterminate?: boolean
}

const Checkbox = React.forwardRef<HTMLInputElement, CheckboxProps>(
  ({ className, unstyled, indeterminate, onChange, ...props }, ref) => {
    const inner = React.useRef<HTMLInputElement | null>(null)
    const setRefs = React.useCallback(
      (node: HTMLInputElement | null) => {
        inner.current = node
        if (typeof ref === "function") ref(node)
        else if (ref) (ref as React.MutableRefObject<HTMLInputElement | null>).current = node
      },
      [ref],
    )
    React.useEffect(() => {
      if (inner.current) inner.current.indeterminate = Boolean(indeterminate)
    }, [indeterminate])
    return (
      <input
        ref={setRefs}
        type="checkbox"
        className={unstyled ? className : cn("h-4 w-4 rounded border-slate-300 text-slate-900 focus-visible:ring-2 focus-visible:ring-slate-300 disabled:opacity-50 disabled:cursor-not-allowed", className)}
        onChange={(event) => {
          // 只发结构：勾选这件事发生了，不发勾的是什么业务字段
          emit({
            comp: "Checkbox",
            evt: "change",
            state: props.disabled ? "disabled" : props.checked ? "checked" : "unchecked",
            outcome: props.disabled ? "blocked" : "ok",
            propsKeys: propsKeys(props),
          })
          onChange?.(event)
        }}
        {...props}
      />
    )
  },
)
Checkbox.displayName = "Checkbox"

export { Checkbox }
