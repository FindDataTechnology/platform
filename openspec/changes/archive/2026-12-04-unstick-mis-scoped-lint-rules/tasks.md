# Tasks

## 1. tiny-control 只计交互元素

- [x] 1.1 重写 `scripts/design-lint.mjs` 的 `tiny-control`：不再全文匹配。扫 JSX 起始标签片段（`<Tag ... className="...">`），仅当 `Tag ∈ {button,a,input,select,textarea,summary}` 或该标签带 `role="button"|"tab"|"menuitem"`/`onClick`/可聚焦（`tabIndex`/`contentEditable`）时，才检查 className 是否含 `py-0.5`（或 `h-5/h-6` 无 `min-h-*` 兜底）；命中才 +1。元素自身或其最近的交互祖先满足即计。
- [x] 1.2 非交互标签（`span/svg/p/Skeleton/div` 无 role 无 onClick）同名 class 不计；`Skeleton`（大写组件）不计。
- [x] 1.3 `text-[10px]` 从 `tiny-control` 剔除，归 `hardcoded-micro-label`（避免双重计数/误伤合规 micro-label）。

## 2. hex-color 画布/SVG 例外

- [x] 2.1 选定方案：文件级 `// design-lint-allow hex-color` 注释豁免；规则识别该注释。显式、可 grep 审计。
- [x] 2.2 普通 DOM 硬编码 `#rrggbb`（绕主题 token）仍判红。
- [x] 2.3 给 `FleetGraph.tsx`/`EChart.tsx`/`FleetConfigBar.tsx`/`RunTimeline.tsx`/`PreviewDrawer.tsx` 加 allow 注释；`BotPlatformIcons.tsx`（品牌色）不加，继续计数以拦截额外 hex。

## 3. 基线重算

- [x] 3.1 `design-lint --update-baseline`：tiny-control 376 → 122，hex-color 68 → 23（仅剩 BotPlatformIcons 品牌色 23 条）。

## 4. 验收与负例

- [x] 4.1 `scripts/test-design-lint.mjs` 覆盖：
  - `<button className="px-2 py-0.5 text-xs">` → tiny-control 计 1；
  - `<span className="rounded-full px-2 py-0.5 text-xs">徽章</span>` → 计 0；
  - `<Skeleton className="h-5 w-5" />` → 计 0；
  - `<a onClick={..} className="py-0.5">` → 计 1；
  - `<div onClick><span className="py-0.5">` → 计 1（交互祖先）；
  - `<button className="h-5 min-h-7">` → 计 0；
  - 普通 DOM `style={{color:"#22c55e"}}` → hex-color 计 1；
  - SVG 文件带 allow 注释的 `#6b7280` → 计 0。
- [x] 4.2 `node --test scripts/test-design-lint.mjs` 28/28 绿；全仓 `design-lint` canary 对重算基线绿。
- [x] 4.3 真机无回归（纯 CI 工具，不改运行时组件逻辑）。

## 5. 红绿证据（实现 sha d2878957e）

- 绿：改后 `node --test scripts/test-design-lint.mjs` → pass 28, fail 0。
- 红：同一新测试文件对 `gitee/main` 旧 `design-lint.mjs` 跑 → 3 条负例失败（span 徽章/Skeleton 被误计、`min-h-*` 兜底未识别、SVG allow 未生效）。
- 基线 after 抽查：tiny 前几位（OwnerBoardStrip/MemoryPage/ChartBinding）均为真实交互控件；hex 仅余 BotPlatformIcons 品牌色。
