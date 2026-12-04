# Proposal

## Why

`design-lint` 的 `tiny-control` 规则目标是「按钮/命中目标低于 28px 触控底线」（可访问性）。但它的匹配式是 `/\b(?:h-5|h-6)\b|\bpy-0\.5\b|text-\[10px\]/g`——对**文件中任意** `h-5`/`h-6`/`py-0.5`/`text-[10px]` 计数，**不区分是不是交互元素**。于是：

- 证据（`scripts/design-lint-baseline.json`）：`tiny-control` 仍grandfather **376 处**，是全部规则里最多的。
- 真机/源码核对（`web/src/pages/FleetsPage.tsx`，26 处）：几乎全是**状态徽章 `<span className="rounded-full px-2 py-0.5 text-xs">`**——非交互的 pill、标签、派生数据徽章；还有 `Skeleton h-5 w-2/5`、装饰图标等。它们**不是命中目标**，28px 底线对它无意义。
- 同族：`h-5 w-5` 在图标上合法；`text-[10px]` 在本仓 micro-label 规范里是**允许**的小号字（另有 `hardcoded-micro-label` 规则专治标签自设尺寸）。

后果：这条规则把「装饰/徽章/图标」也算成「小控件」，376 的基线被**噪声**淹没——真正需要修的交互小按钮（可点却 <28px）淹没在假阳性里，棘轮因此**形同虚设**（永远无法有效收紧），也让人误以为「有 376 个 a11y 债」。这是「判据域比其名声窄/宽」（`judge-domain-must-not-narrow-beneath-its-name`）在**门禁自身**上的体现：规则名说「控件」，实际数的是「任意含这几个 class 的节点」。

## What Changes

让 `tiny-control` 与 `hex-color` 两条规则的**判据域对准它们的名声**（控件 / 主题色），而非「任意出现该字面量」：

### A. tiny-control 只对**交互元素**计数

1. 不再全文匹配 `h-5|h-6|py-0.5|text-[10px]`。改为扫 JSX 起始标签，仅当 `Tag ∈ {button,a}` 或带 `role=button/tab/menuitem` 或 `onClick` 时，检查其 className 是否含 `py-0.5`（或 `h-5/h-6` 无 `min-h-*` 兜底）；命中才 +1。纯 `span/svg/p/Skeleton/div` 无 role 无 onClick 上同名 class **不计**。
2. `text-[10px]` 从 `tiny-control` 剔除，交给 `hardcoded-micro-label`（已有规则），避免双重计数 + 误伤合规 micro-label。

### B. hex-color 只对**非画布/非 SVG 特例**计数

1. SVG/canvas 上下文（`FleetGraph` 节点色、`EChart` 系列色——SVG 吃不了 Tailwind class，必须字面量）显式豁免：以 `// design-lint-allow hex-color` 行注释标记，或规则识别这些文件/上下文。
2. 其它（普通 DOM 里硬编码 `#rrggbb` 绕主题 token）仍判红——那才是真债。

### C. 重算基线 + 负例

1. 两条规则收紧后 `--update-baseline`，记录 before（tiny-control 376 / hex-color 68）→ after；抽查 after 条目确为真债（真小交互按钮、真 DOM 硬编码色）。
2. 负例（关键，见 tasks）保证真目标仍被抓、假阳性消失。

## Impact

- 能力：`web-design-system` 的 `design-lint` 棘轮门、`tiny-control` 与 `hex-color` 规则。
- 文件：`scripts/design-lint.mjs`（tiny-control 需轻量 JSX 交互元素识别；hex-color 需 SVG/canvas 豁免或 allow 注释）、`scripts/design-lint-baseline.json`（重算）、`scripts/test-design-lint.mjs`（交互/非交互、DOM/SVG 用例）、`web/src/components/FleetGraph.tsx` 与 `EChart.tsx`（加 allow 注释，若选注释方案）。
- 真源：不改任何组件；只改**门禁的判据域**。既有真实小按钮会被正确暴露（可能需真的修几处），假阳性消失。
- 风险：中——改 lint 规则实现要小心 JSX 解析（避免引入真解析器；用「元素起始标签 + className 就近 + 交互 tag 判定」的轻量扫描，宁可漏报也不要假阳性满天）。要回归：既有 `test-design-lint` 用例不误伤；真实小按钮仍被抓；基线重算后 CI 绿。
- 负例自证（关键）：同一份含 `<button className="px-2 py-0.5 text-xs">` 与 `<span className="px-2 py-0.5 text-xs">徽章</span>` 的测试文件 → 只计前者 1，不误计 span；`<Skeleton className="h-5 w-5" />` 不计。

## Non-goals

- 不移除 `tiny-control` 规则、不降底线；只是把**判据对准真控件**。
- 不顺手改所有 376 处：先让门禁诚实，再按重算后的真实清单逐批修（棘轮）。

## 证据：棘轮的真实形态

`scripts/design-lint-baseline.json` 当前非零只剩两条规则：`tiny-control` 376、`hex-color` 68；其余（含本会话新加的 `unavailable-bypass-stateskit`、`unknown-mapped-to-neutral`、`hardcoded-micro-label`、`native-confirm`、`second-markdown`、`second-component`）**全为 0**——即能正确判定域的门禁都已被清到零。唯二卡住的，恰是**匹配式误把非目标算进来**的两条：`tiny-control` 数到了徽章/图标/骨架，`hex-color` 数到了 SVG/canvas 必需的色字面量（图表节点色 `#6b7280` 等，SVG 吃不了 Tailwind class）。所以这两条不是「有债没还」，是「判据没对准」，棘轮因此无法有效收紧。
