## 1. 令牌（先补，其余都依赖它）

- [ ] 1.1 `web/src/styles/globals.css` 的 `@theme` 补 `--color-warning` / `--color-warning-foreground`，用 `light-dark()` 两套值。验证：浅色与深色各渲染一次，那 7 处警示文字两种主题下都清晰可读；`grep -c "color-warning"` = 2。

## 2. 机械替换（可 grep 验）

- [ ] 2.1 七处硬编码调色板 → 令牌：`text-amber-600`×2、`text-amber-900`、`text-amber-200`、`bg-amber-950`、`bg-amber-50`、`border-amber-500`。验证：`grep -rE "(bg|text|border)-(red|blue|green|gray|slate|zinc|amber)-[0-9]+" web/src/pages/Zhiyu*.tsx web/src/components/zhiyu/*.tsx` 输出为空。
- [ ] 2.2 脱标度字号 → 标度内：`text-[10px]` 一处。验证：`grep -c "text-\["` 在三个 Zhiyu 页面为 0。
- [ ] 2.3 圆角收敛：`rounded`（4 处）与 `rounded-md`（15 处）统一到一个决定（气泡用 `rounded-2xl`、其余用 `rounded-md`）。验证：`grep -oE "rounded(-[a-z0-9]+)?"` 的取值集合 ⊆ {`rounded-md`, `rounded-2xl`, `rounded-full`}。

## 3. 骨架统一

- [ ] 3.1 房间页接入 `PageShell`（页头与整体留白），三栏 grid 保持。验证：页头间距与列表页一致（并排截图对照）；三栏宽度与滚动行为不变。
- [ ] 3.2 房间页 12 个原生 `<button>` 换成 `ui/button`。验证：`grep -c "<button" web/src/pages/ZhiyuRoomPage.tsx` = 0。
- [ ] 3.3 嵌入页把仅有的交互控件换成 ui 组件。验证：同上为 0。

## 4. 六类内容的层级

- [ ] 4.1 按 design D3 落实六类呈现：成员气泡右对齐主色底、智能体气泡左对齐 muted 底 + 席位名、系统事件居中无框、路由决定居中细边框卡片、指挥官回执居中更轻、连接状态通栏细条。验证：构造一个同时含六类的房间，并排截图；**人眼确认**四类以上能在不看文字的情况下分辨。
- [ ] 4.2 指挥官回执的视觉重量低于系统事件（它是过程性的）。验证：截图对比两者；回执用更浅的色调或更小的前导标记。

## 5. 判据（挡住回潮）

- [ ] 5.1 新增 `scripts/check-zhiyu-ui-tokens.mjs`：扫三个 Zhiyu 页面与 `components/zhiyu/`，断言 ①无硬编码调色板类 ②无脱标度字号 ③无原生 `<button>`。验证：对当前代码跑一次应为红（已知 7 处 + 1 处 + 12 处），改完后为绿。
- [ ] 5.2 把它挂进 `web:build` 前置链（与 check-locales 串行）。验证：门红时 build 不产出。

## 6. 收口

- [ ] 6.1 `npm --prefix web run typecheck`、`biome check`、`npm run web:build`、`check:locales` 全绿。验证：命令输出。
- [ ] 6.2 三页在浅色与深色主题下各截图对照（列表 / 房间 / 嵌入）。验证：截图保存到 change 的 notes，人眼确认无白块、层级可辨。
- [ ] 6.3 出片并滚四份同片；pod 内按字面量核（不要只看 build 成功——`grep -c "color-warning"` 在镜像的 CSS 产物里）。验证：digest 全等 + grep 命中。
- [ ] 6.4 生产验收：打开真实房间，确认六类内容可分、暗色无白块。验证：截图 + 一句实测记录。
