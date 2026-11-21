# Proposal

## Why

2026-11-21 的门面归位（`front-door-on-facet`）把供给域收敛到一个正门，但它落错了一个
关键位置：**素材广场的静态页被放到了 `facet.finddatatech.cloud/`**。

后果是谦面自己的界面整片消失。facet 的 SPA 挂在同一个 `/` 上（hash 路由），而
`express.static(SITE_ROOT)` 排在 `WEB_DIST` 前面、带着 `index: "index.html"`——于是
`GET /` 被广场页抢走，`#/mine`（我的发布）、`#/curate`（运营板）、`#/studio`（创作台）、
`#/packs`（橱窗）、`#/docs`（文档）、`#/fleets`（舰队）全部不可达。

这不是"少了一个页面"，是**产品失去了它的操作界面**。而 C2 归档的规格写的是相反的：

> 门厅、橱窗、素材目录、文档、创作台、控制台，以及机器面，都要在同一个 host 下可达

两个面抢一个根路径，一个赢一个死——我把"放到同一个域名"当成了"融合"。

## What Changes

- **`/` 归还 SPA**：`facet.finddatatech.cloud/` 渲染谦面的入口视图，六个操作视图
  全部恢复可达。
- **广场从独立页变成入口页的一段**：广场的四段叙事（素材有什么 / 怎么供给 /
  素材目录 / 给谁用）并入入口视图，与 IntroView 原有的两段（团队模板 / 创作路径）
  排成一条：**素材为主、产品叙事为辅**，顺序为 素材有什么 → 素材目录 → 怎么供给
  → 团队 → 创作路径 → 给谁用。
- **素材画廊重写成 React 组件**：现有 271 行 DOM 直操的 `script.js` 改为受控组件，
  取数仍用 `generated/catalog.json` 与 `generated/counts.json`，**降级语义不变**：
  实时刷新失败 → 回落快照并显示 as-of 日期，永不渲染空目录。
- **门厅不再写站点根的 `index.html`**：`seedFrontHall` 只铺 locales 等辅助资产，
  根路径交给 SPA。这是本次回归的直接修法。
- **文案键迁入 facet 的 i18n 命名空间**：广场的 5 份 locales（每份约 120 键）并入
  `facetIntro.*`，`check-locales.js` 的五语 parity 当场生效。
- **机器面零改动**：`/llms.txt`、`/llms-full.txt`、`/catalog.json`、`/robots.txt`、
  `/generated/materials/*` 的路径、内容、产出方式全部不变——它们由导出器供给，
  与根路径归谁无关。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `facet-platform`: 新增一条「根路径归 SPA，入口页承载素材叙事」的要求；
  「门厅由静态页占据根路径」这一既有形态被取代。同时把「六个操作视图必须可达」
  从隐含约定升为可判红的要求——它恰恰是本次回归里没人验的那一条。
- `agent-materials-plaza`: 人面从「独立静态站」改为「入口视图的一段」，但
  **机器面、素材页、五语 parity、降级语义四条不变量原样保留**；广场不再拥有
  独立域名或独立根路径。

## Impact

- **后端**：`facet/index.js`（静态挂载顺序、`seedFrontHall` 调用）、
  `facet/plaza-export-schedule.js`（不再写 `index.html`）。
- **前端**：新增入口视图组件（合并广场四段 + IntroView 两段）、新增素材画廊组件
  （React 重写）、`facet/web/src/App.tsx`（`#/` 指向新入口页）、
  `facet/web/src/locales/*`（迁入约 120 个键 × 5 语）。
- **导出链**：只改 `seedFrontHall` 的行为，导出器与产物不动。
- **不受影响**：四个机器面路径、1074 张素材页、`catalog.json` / `counts.json` 的内容、
  `agent.` / `skills.` / `mcp.` 三个兼容门的现有行为、其余 8 个域名。
- **风险**：i18n 五语要补约 120 键 × 5——**parity 闸会当场判红缺译**，这是它该做的事，
  但意味着不能"只改中文先上线"。画廊重写是唯一有状态逻辑的部分，降级语义必须
  逐条对齐现有行为。
