# Tasks

## 1. tiny-control 只计交互元素

- [ ] 1.1 重写 `scripts/design-lint.mjs` 的 `tiny-control`：不再全文匹配。扫 JSX 起始标签片段（`<Tag ... className="...">`），仅当 `Tag ∈ {button,a}` 或该标签带 `role="button"|"tab"|"menuitem"` 或含 `onClick` 时，才检查 className 是否含 `py-0.5`（或 `h-5/h-6` 无 `min-h-*` 兜底）；命中才 +1。
- [ ] 1.2 非交互标签（`span/svg/p/Skeleton/div` 无 role 无 onClick）同名 class 不计；`Skeleton`（大写组件）不计。
- [ ] 1.3 `text-[10px]` 从 `tiny-control` 剔除，归 `hardcoded-micro-label`（避免双重计数/误伤合规 micro-label）。

## 2. hex-color 画布/SVG 例外

- [ ] 2.1 选定方案：SVG/canvas 上下文（`FleetGraph.tsx`、`EChart.tsx` 的节点/系列色）以 `// design-lint-allow hex-color` 行注释标记豁免；规则识别该注释（同文件或就近行）。或：规则识别 `.tsx` 内 `svg`/canvas 上下文——优先注释方案（显式、可审计）。
- [ ] 2.2 普通 DOM 硬编码 `#rrggbb`（绕主题 token）仍判红。
- [ ] 2.3 给 `FleetGraph.tsx`/`EChart.tsx` 相应处加 allow 注释。

## 3. 基线重算

- [ ] 3.1 `design-lint --update-baseline`，记录 before（tiny-control 376 / hex-color 68）→ after；抽查 after 前若干条确为真债（真小交互按钮、真 DOM 硬编码色）。

## 4. 验收与负例

- [ ] 4.1 `scripts/test-design-lint.mjs`：
  - `<button className="px-2 py-0.5 text-xs">` → tiny-control 计 1；
  - `<span className="rounded-full px-2 py-0.5 text-xs">徽章</span>` → 计 0；
  - `<Skeleton className="h-5 w-5" />` → 计 0；
  - `<a onClick={..} className="py-0.5">` → 计 1；
  - 普通 DOM `style={{color:"#22c55e"}}` 或 `className="text-[#22c55e]"` → hex-color 计 1；
  - SVG 处（带 allow 注释）的 `#6b7280` → 计 0。
- [ ] 4.2 `node --test scripts/test-design-lint.mjs` 绿；全仓 `design-lint` CI 绿（基线重算后不回弹）。
- [ ] 4.3 真机无回归（纯 CI 工具，不改运行时组件逻辑）。