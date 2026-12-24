// 实现只有一份：@ds/atoms。仓侧 src/components/ui/switch.tsx 退化为一行转发。
//
// 契约要点：**原生 <input type="checkbox" role="switch"> 是交互面本身**，横向铺满整条轨道
// （transparent + 在上层），点击直接落在 input 上。不要改成 sr-only input + 视觉轨道盖上去：
// 那样只有 label 激活能切换，Playwright 这类合成点击会被轨道吃掉（1px 的 input 被拦截），
// 于是测试里永远"点不动"。
//
// 视觉与行为双恒等：键盘 Tab + 空格、表单提交值、disabled 全都走原生。
import * as React from "react"
import { cn } from "./cn"
import { emit, propsKeys } from "./observe"

export interface SwitchProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "type"> {
  checked?: boolean
  onCheckedChange?: (checked: boolean) => void
}

const Switch = React.forwardRef<HTMLInputElement, SwitchProps>(
  ({ className, checked, onCheckedChange, onChange, ...props }, ref) => {
    const change = (e: React.ChangeEvent<HTMLInputElement>) => {
      // 开关的状态本身就是信号：on/off 比"点了一下"有用得多
      emit({
        comp: "Switch",
        evt: "toggle",
        state: props.disabled ? "disabled" : e.target.checked ? "on" : "off",
        outcome: props.disabled ? "blocked" : "ok",
        propsKeys: propsKeys(props),
      })
      onCheckedChange?.(e.target.checked)
      onChange?.(e)
    }
    return (
      <label className="relative inline-flex items-center cursor-pointer">
        <input
          type="checkbox"
          role="switch"
          className="peer absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0"
          checked={checked}
          onChange={change}
          ref={ref}
          {...props}
        />
        <div
          className={cn(
            "relative peer h-6 w-11 rounded-full bg-input transition-colors",
            "peer-focus-visible:outline-none peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-background",
            // 选中态的填充色是**皮肤事实**，不是组件事实：这里给一个单点注入位
            // --switch-on，没定义就退回 --color-primary。用 className 覆盖是不行的——
            // cn 是零依赖字符串拼接，不做 tailwind-merge，后写的类不保证赢。
            "peer-checked:bg-[var(--switch-on,var(--color-primary))]",
            // 滑块用 background 而不是写死白色：明暗两套主题下都要能看清
            "after:absolute after:top-[2px] after:start-[2px] after:h-5 after:w-5 after:rounded-full after:border after:border-border after:bg-background after:transition-all after:content-['']",
            "peer-checked:after:translate-x-full rtl:peer-checked:after:-translate-x-full",
            className
          )}
        />
      </label>
    )
  }
)
Switch.displayName = "Switch"

export { Switch }
