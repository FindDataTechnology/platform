# 组件供给体系（v1，已可运行）

这份文档是规范本体。**命令能判死的规则才写在这里**，其余都是建议。

## 1. 四层，各自只干一件事

| 层 | 内容 | 现在有什么 |
|---|---|---|
| L0 变量 | `--fc-*` CSS 变量（`src/styles.css`） | 251 个变量，`@finddatatechnology/facet-tokens` 同源 |
| L1 原语 | `@base-ui/react`（无样式、可访问性上游负责） | 唯一运行时依赖，`registry/kernel-boundary.json` 锁死 |
| L2 pattern | 自有 5 件 + 状态与 hooks | DataTable / MasterDetail / FormDialog / FilterBar / DashboardGrid / KPIRow / ui-states / data-hooks |
| L3 适配器 | 上游能力包成 wrapper | `adapters/echarts`（Chart + Sparkline）、`theme-bridge`（echarts/xyflow/shiki/xterm） |

规则：L1 不开第二条底座；L2 不引第三方 pattern；L3 必须是 wrapper，业务代码不 import 上游。

## 2. 登记表是唯一准入真相

`registry/supply.json`。每条含 `id / layer / package / version / license / status / replacesGroup /
wrapper / owner / gzipKB / measuredAt`。`status` ∈ `active | planned | candidate | deprecated | banned`。

- 没登记的可视能力不许 import；
- 同一 `replacesGroup` 只允许一个 `active`；
- `banned`（antd / MUI / Chakra 等整包 UI 套件）永不进产品包。

## 3. 四道闸门（都可复跑，失败给文件与修复建议）

```bash
node scripts/check-component-registry.mjs     # 未登记依赖 / 双运行时 / 往下退役的棘轮
node scripts/check-surface-budget.mjs         # 四表面 gzip 预算 + 大件必须 import()
node scripts/check-chart-bundle.mjs           # 图表：无整包引入、单一 renderer、注册与白名单一致、引擎懒加载
node scripts/check-ai-surface-decision.mjs    # 对话面：一个主选、一个备选、登记表只有一个 active
```

单测（29 条，纯 node，无需安装任何依赖）：

```bash
cd packages/facet-components && node --test registry/test/*.test.mjs \
  test/chart-adapter.test.mjs test/theme-bridge.test.mjs test/chat-surface.test.mjs
```

`--strict` 用于发布：把「已废弃但仍在用」「大件静态引入」从警告提升为失败。默认跑是绿色的，
所以体系可以先全仓生效、再逐个迁走历史调用点。

## 4. 图表怎么用

```tsx
import { Chart, Sparkline } from "@finddatatechnology/facet-components/adapters/echarts";

<Chart type="line" categories={months} series={[{ name: "检索成功率", data: rates }]} height={220} />
<Sparkline values={last30} tone="success" />
```

- 核心集只注册 line / bar / pie / scatter + Canvas renderer（`register.ts`）；heatmap + visualMap
  在 `register-heatmap.ts`，只有 `type="heatmap"` 时才 `import()` 进来；
- 类型不在 `REGISTERED_CHARTS` 里会渲染 `MISSING_CHART_REGISTRATION` 失败态，绝不回退整包；
- option 由 `options.mjs` 纯函数生成（可测、可 diff），React 只管挂载、尺寸变化与四态；
- 引擎通过 `import("./register")` 到达：不画图的页面不下载引擎。

**实测（2026-12-30，react 外置、minify + gzip）**：核心引擎 191.7KB；再加 heatmap/visualMap 是
210.2KB（增量 18.5KB）；`<Chart>` 包装本身含动态图谱 223KB。整包口径 373.6KB 只作对照，
不用来评估预算。dashboard 预算 260KB，核心集留了 68KB 给页面自身。

**渲染验证（这是唯一能证明主题形状对的方式）**：

```bash
node packages/facet-components/scripts/render-chart-demo.mjs --deps <有 react/echarts 的 node_modules>
cd <打印出的目录> && python3 -m http.server 4399   # 页面是 ESM，不能 file://
# 截图 http://127.0.0.1:4399/index.html ，再加 ?scheme=dark 截暗色
```

证据图：`docs/evidence/chart-adapter-light.png`、`docs/evidence/chart-adapter-dark.png`
（五类图 + sparkline + 四态一次全出，console 零 warn）。第一次跑这个页面就抓出四个只在运行时
才暴露的问题，都已修：`light-dark()/oklch()` 令牌引擎读不懂（现在经 DOM 探针 + canvas 转成
`#rrggbb`）、主题对象按 option 形状写（根级 `axisLabel/splitLine` 被引擎忽略，现在落到
`categoryAxis/valueAxis` 块并走 `registerTheme`）、`--fc-color-info` 与 `--primary` 同值导致
系列同色（现在调色板去重）、`--fc-skeleton-highlight` 从未定义导致所有 loading 骨架透明
（已在 `facet-tokens` 补齐并过 design-tokens 闸门）。

## 5. 主题只有一条路

`theme-bridge/index.mjs` 把 `--fc-*` 翻成 echarts / xyflow / shiki / xterm 的主题对象。
业务代码里出现颜色字面量会被 `lintThemeHardcoding` 记为 `THEME_HARDCODED`。

图表的外观链路是单向的：`--fc-*` → `resolveTokens`（颜色落成引擎能读的字面量）→
`registerTheme("facet", …)` → `echarts.init(el, "facet")`。**主题绝不并进 option**：
并进 option 会覆盖 `legend.show`、`tooltip.trigger` 这些业务键，图例和 tooltip 直接消失。
颜色方案切换（`prefers-color-scheme`）会重读令牌并重新注册主题。

## 6. 体积怎么算

- 预算：entry 180 / dashboard 260 / workbench 320 / chat 300 KB gzip（`registry/surface-budgets.json`）；
- 测量对象是构建产物（vite manifest 入口 chunk 及其 import），没有产物报 `NO_BUILD`，**不拿源码体积冒充**；
- 大件名单（echarts / xyflow / codemirror / xterm / assistant-ui / monaco）出现在同步依赖图即记录，`--strict` 下失败。

## 7. 对话面

决策见 `docs/tide/decisions/ai-surface.md`：主选 `chat-kit` + `src/chat/contract.mjs`，备选 `assistant-ui`，
`fd-conversation-kit` 标记 deprecated。契约（tool call 成组、approval 单次终态、超时 expired）是纯逻辑，
渲染层换谁都得遵守。

## 8. 已知历史债（默认跑是警告，`--strict` 会红）

| 项 | 位置 | 迁移到 |
|---|---|---|
| `prismjs` 静态使用 | `facet/web/src/WorkspaceCodeEditor.tsx` | `highlight-shiki` |
| `@xyflow/react` 静态引入 | `web/src/components/fleet/FleetCanvas.tsx`、`web/src/components/knowledge/KnowledgeGraphView.tsx` | 改为 `import()` 或走 `adapters/graph` |
| `@xterm/xterm` 静态引入 | `facet/web/src/WorkspaceTerminal.tsx` | 走 `adapters/terminal` |
| 壹座自研 `EChart.tsx` | `web/src/components/EChart.tsx` | 换成 `adapters/echarts` 的 `<Chart>` |
| `gzipKB` 未实测的条目 | registry 里 `gzipKB: null` | 发布前补测（否则 `UNMEASURED` 警告） |

## 9. 新增一个能力的流程

1. 在 `supply.json` 登记（含 license、wrapper 路径、owner、`replacesGroup`）；
2. 在 `kernel-boundary.json` 登记可选 peer（仅当它是适配器）；
3. 先写 wrapper，再写页面；
4. `node scripts/check-component-registry.mjs` 与 `check-surface-budget.mjs` 必须绿；
5. 换库时只改 wrapper：页面改动数应为 0。
