// 组合层自带的两个状态图标——内联 SVG，**不引任何图标库**。
//
// 为什么不 `import from "lucide-react"`：blocks 的文件物理上在 `.ds-tooling/ds/blocks/`，
// TS 从那里向上找 `node_modules` 找不到宿主的 lucide-react（会报 TS2307），
// 而给每个接 blocks 的仓加一条 tsconfig paths 只为两个图标，是把一个包的耦合换成 N 条配置。
//
// 所谓"组件库不该重复造轮子"，指的是一整类组件（表格、日期选择、虚拟滚动），
// 不是两个 24×24 的描边图标。把这两条路径内联，换来的是 blocks 的依赖闭包 = react + @ds/atoms，
// 任何一个 React+Tailwind 工程贴进去就能跑。
//
// 路径数据取自 lucide v0.469.0（ISC 许可），几何与描边参数逐字保留：
// viewBox 24×24、fill none、stroke currentColor、width 2、round cap/join。
// 尺寸与颜色一律由调用方 className 决定（`h-5 w-5 text-status-failed`），与用 lucide 时完全一致。
import * as React from "react"

const BASE = {
  xmlns: "http://www.w3.org/2000/svg",
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
}

export function CircleAlert({ className, ...props }: React.SVGProps<SVGSVGElement>) {
  return (
    <svg {...BASE} className={className} {...props}>
      <circle cx="12" cy="12" r="10" />
      <line x1="12" x2="12" y1="8" y2="12" />
      <line x1="12" x2="12.01" y1="16" y2="16" />
    </svg>
  )
}

export function CloudOff({ className, ...props }: React.SVGProps<SVGSVGElement>) {
  return (
    <svg {...BASE} className={className} {...props}>
      <path d="m2 2 20 20" />
      <path d="M5.782 5.782A7 7 0 0 0 9 19h8.5a4.5 4.5 0 0 0 1.307-.193" />
      <path d="M21.532 16.5A4.5 4.5 0 0 0 17.5 10h-1.79A7.008 7.008 0 0 0 10 5.07" />
    </svg>
  )
}

/** 关闭键的叉（lucide v0.469.0 的 X，ISC，路径逐字）。 */
export function X({ className, ...props }: React.SVGProps<SVGSVGElement>) {
  return (
    <svg {...BASE} className={className} {...props}>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  )
}
