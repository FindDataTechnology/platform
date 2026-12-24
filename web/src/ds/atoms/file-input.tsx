// 模板：由 dsm init / dsm sync-atoms 落到 <repo>/src/components/ui/。
// 只依赖 ./cn 与 ./observe，不引仓内别名，任何 React+Tailwind 工程都能直接用。
//
// 契约要点：这是原生 <input> 的包装，**不是**自绘控件。
// 页面里 `<input type="file" ...>` 换成 `<FileInput unstyled ...>` 必须是视觉与行为双恒等：
// 键盘、表单取值、浏览器原生 UI 全部走原生。type 归原子件所有（契约里 Omit<"type">），
// 所以替换时 map 的 dropProps 会把外面的 type 一起删掉。
import * as React from "react"
import { cn } from "./cn"
import { emit, propsKeys } from "./observe"

export interface FileInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "type"> {
  /** 零视觉：只输出调用方 className（存量替换用，新增代码不要用） */
  unstyled?: boolean
}

const FileInput = React.forwardRef<HTMLInputElement, FileInputProps>(
  ({ className, unstyled, onChange, ...props }, ref) => (
    <input
      ref={ref}
      type="file"
      className={unstyled ? className : cn("block w-full text-sm text-slate-600 file:mr-3 file:rounded file:border-0 file:bg-slate-900 file:px-3 file:py-1.5 file:text-sm file:text-white hover:file:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed", className)}
      onChange={(event) => {
        const picked = event.target.files ? event.target.files.length : 0
        // 只发「选没选」，永不发文件名（文件名是业务内容）
        emit({
          comp: "FileInput",
          evt: "change",
          state: props.disabled ? "disabled" : picked ? "selected" : "empty",
          outcome: props.disabled ? "blocked" : "ok",
          propsKeys: propsKeys(props),
        })
        onChange?.(event)
      }}
      {...props}
    />
  ),
)
FileInput.displayName = "FileInput"

export { FileInput }
