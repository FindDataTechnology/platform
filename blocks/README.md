# @ds/blocks —— 组合层

**实现只有一份。** 和 `@ds/atoms` 同一条原则，区别只在于这一层允许"有形态"的东西：
带标题层级的页面壳、带队列的 toast、带安全侧的确认弹层。这些东西复用价值最高、
最容易被每个仓各写一遍，也最容易在各自演化中长歪——所以收进来，但**不收业务**。

## 三层边界

| 层 | 放什么 | 判据 | 依赖闭包 |
| --- | --- | --- | --- |
| `@ds/atoms` | 无业务语义、无形态主张的原子件（按钮、输入、表格基座…） | 拿掉业务照样能用 | react + 可选 `@ds/recipes` |
| `@ds/blocks` | 有形态、但仍与具体业务无关的复合件（空态、页面壳、弹层、提示条） | 能说清"它替谁保证什么行为" | **react + react-dom + @ds/atoms + 本目录相对路径** |
| 宿主仓 | 业务组件、品牌资产、国际化、图标集 | 换个产品就不成立 | 自由 |

判定口诀：**换个产品还成立吗？** 成立往上走，不成立留在宿主。
`PageShell` 往上走（标题层级是通识）；`SiteMark` 留宿主（`#A6402F` 是这家的封泥色）；
`Icon` 留宿主（`lucide-react` 的适配出口，属于宿主的图标集选择）。

## 现有件

| 文件 | 导出的东西 | 它替谁保证什么 |
| --- | --- | --- |
| `page-shell.tsx` | `PageShell` | 标题是第一阅读点；动作右锚；筛选在 header 之下；body 在壳内滚动。`full-bleed` 不自建滚动，画布保留自己的分栏。 |
| `states-kit.tsx` | `Skeleton` `SkeletonList` `EmptyState` `ErrorState` `UnavailableState` | 每次取数欠用户的四个状态。`UnavailableState` 与 `EmptyState`/`ErrorState` 三者不可混用：读不到 ≠ 空 ≠ 错。 |
| `route-skeleton.tsx` | `RouteSkeleton` | 懒加载页的 fallback 与 `PageShell` 同尺寸，真实页面接管时内容列不跳动。 |
| `status-pill.tsx` | `StatusPill` `StatusKind` | 颜色从不单独说话——`label` 必填。`unknown` 用虚线空心点，不许读成"没事"。 |
| `confirm-dialog.tsx` | `ConfirmDialog` | 取消在 DOM 顺序上先于确认（初始焦点落安全侧）；`danger` 涂 destructive；Esc = 取消。 |
| `prompt-dialog.tsx` | `usePromptDialog` `PromptOptions` `PromptLabels` | 拿掉 `window.prompt` 的同时保住焦点陷阱与 Esc 语义；输入框是首个可聚焦元素。 |
| `toast.tsx` + `toast-core.ts` | `showToast` `dismissToast` `useToasts` `ToastV2Host` `toastReduce` `TOAST_TTL` | 同屏 3 条、其余 FIFO 排队、延迟关闭幂等（晚到的 timer 不会破坏队列）。核心是纯 reducer，可无 DOM 单测。 |
| `icons.tsx` | `CircleAlert` `CloudOff` `X` | 只用到的三个描边图标，内联 SVG。 |

## 三条硬规则

**一、组件不拥有字符串。**
所有可见文案都是 props（`title` / `confirmLabel` / `retryLabel` / `closeLabel`）。
`usePromptDialog(labels)` 的 `labels` 是**必填**——它原本用 `react-i18next` 的
`t("common.cancel")` 兜底，那等于让组件库依赖一个国际化框架。现在国际化留在宿主的 adapter 层：

```tsx
// 宿主 src/components/ui/prompt-dialog.tsx
import { useTranslation } from "react-i18next"
import { usePromptDialog as useBlocksPrompt } from "@ds/blocks/prompt-dialog"
export type { PromptOptions, PromptLabels } from "@ds/blocks/prompt-dialog"
export function usePromptDialog() {
  const { t } = useTranslation()
  return useBlocksPrompt({ confirm: t("common.confirm"), cancel: t("common.cancel") })
}
```

调用点仍然是 `usePromptDialog()`，签名一字未变。**这一层适配是设计的一部分，不是妥协。**

**二、颜色走显式契约，不做隐式兜底。**
状态色一律 `--color-status-{running,paused,failed,waiting,unknown}`，由宿主在 `@theme` 里定义。
宿主没定义时 Tailwind 根本不会生成那个 utility，颜色退回继承——这是**可观测的降级**
（一眼看得出没配色），而不是"看起来正常但其实用了别人的色"。`neutral` 走 `--color-muted-foreground`。

**三、皮肤差异只走 CSS 变量单点注入。**
`cn` 是零依赖字符串拼接，不是 `tailwind-merge`——后写的类不保证赢。
所以"调用方传 className 覆盖组件内置色"这条老办法在这里不成立。
皮肤要变，就在变量上变：组件写 `bg-[var(--switch-on,var(--color-primary))]`，
宿主写一行 `--switch-on: var(--color-primary-deep)`，组件 API 零变化。

## 接线（三处，缺一不可）

```ts
// vite.config.ts
"@ds/blocks": path.resolve(import.meta.dirname, "../../.ds-tooling/ds/blocks"),
```

```jsonc
// tsconfig.json（不写 baseUrl，值以 ./ 开头；否则 TS5090/TS5101）
"paths": { "@ds/blocks/*": ["../../.ds-tooling/ds/blocks/*"] }
```

```css
/* 相对**这个 CSS 文件所在目录**算，不是项目根 */
@source "../../../../.ds-tooling/ds/atoms";
@source "../../../../.ds-tooling/ds/blocks";
```

仓内 `src/components/ui/<name>.tsx` 降为一行转发：

```tsx
// 实现只有一份：@ds/blocks（ds/blocks/x.tsx）。本文件只做转发，不要再写实现。
export * from "@ds/blocks/x";
```

## 判据：怎么证明它是真的接上了

`tsc` 过、`vite build` 过，都不算。三种假通过都真发生过：

1. **`@source` 相对基准算错一级** → Tailwind 静默忽略 → build 照样成功 → CSS 字节数纹丝不动。
2. **判据比较写错**（拿 `'fail: 详情'` 去 `!== 'fail'`）→ 永远为真 → tsc 挂了也判"接上了"。
3. **读到旧产物** → 上一次 build 的 CSS 里当然有那些类。

所以判据必须绑定**本轮证据**：

```bash
npm run build   # 之后
f=$(ls -t dist/assets/*.css | head -1)
grep -c "nav=hidden" "$f"          # PageShell 独有（group-data-[nav=hidden]）
grep -c "text-status-failed" "$f"  # ErrorState 独有
grep -c "z-\[70\]" "$f"            # Toast host 独有
```

`@source` 只扫 atoms 与 blocks 两个目录，所以这些类**只可能**来自组件库。
没有新产物就 `skip`，不放行。

**视觉零变化**用类集合双向差集判，比截图硬（类集合相等 + 元素结构未动 ⇒ 渲染不可能不同）：

```bash
# 原文 vs blocks 版，各自抽 className 里出现的 tailwind token
# 期望 "只在原文 无 | 只在 blocks 无"
```

`PageShell` 43/43、`ConfirmDialog` 6/6，双向空集。

## 已知边界

- **`data-nav` 是可选的。** `PageShell` 的 `md:group-data-[nav=hidden]:pl-12` 依赖宿主在 App 根标
  `data-nav="hidden"`；没标的宿主自动退回 `md:pl-6`，不会错位，只是那截留白不跟着导航栏走。
- **`toast.tsx` 内部两处原生 `<button>`**（action 与关闭键）暂时保留。按 ds-migrate 的车道顺序，
  native 车道先收接入面（零视觉），normalize 车道再归一；它们是组件内部实现细节，不在页面调用点上，
  等 normalize 车道再过一遍。
- **`icon.tsx` 不进 blocks。** 它是宿主对 `lucide-react` 的适配出口；blocks 只内联了自己需要的三个图标。
  如果将来某处需要一整组图标，正确做法是宿主侧建适配层，而不是让 blocks 依赖图标库
  （那会让每个接 blocks 的仓都得装它，或各自加一条 tsconfig paths）。

## 运行时单实例（接线第四处）

blocks 的文件在项目根之外，`import * as React from "react"` 会解析到 `.ds-tooling/ds/node_modules/react`，
与宿主的 react 不是同一个实例 → `Cannot read properties of null (reading 'useMemo')`。

宿主的 `vite.config.*` 与 `vitest.config.*` 都必须有：

```ts
resolve: { dedupe: ["react", "react-dom"] }
```

只跑 build 发现不了（react 是 external）。`atoms-wire` 会自动补。
