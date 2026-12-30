---
lane: deep
stories:
  - us-chart-adapter
  - us-theme-bridge
  - us-ai-surface-kit
---

# Change: add-domain-adapters

## Why

登记表与预算（`add-component-registry`）只解决"谁准进"，不解决"缺口怎么补"。当前四个真缺口：

1. **图表**：`facet-components` 没有任何图表依赖，只有手写 `dashboard-grid/sparkline.ts`；`echarts` 只在壹座
   且是整包依赖（全量约 373.6 KB gzip）。FACET 想看趋势图就得再装一份，同一张图两套主题。
2. **主题**：`echarts / @xyflow/react / shiki / xterm / base-ui` 各自配主题，tokens 改了不跟着变，
   于是"风格一致"只能靠人记。
3. **AI 面**：壹座同时有 `@finddatatechnology/chat-kit@0.1.3` 与 `fd-conversation-kit@0.1.1`，
   再引入第三方就会出现第三套对话实现；tool call 与 human approval 的渲染没有统一契约。
4. **图形与编辑器**：`@xyflow/react` 只在一侧，编辑器只有 FACET 的 `@xterm/xterm`，CodeMirror 类需求空缺。

本 change 只做适配器与桥接，全部以 wrapper 形式落在 `facet-components`，**不 fork 上游**。

## Stories

`us-chart-adapter`、`us-theme-bridge`、`us-ai-surface-kit`

## What changes

### 1. 图表适配器 `src/chart/`

`Chart`（line / bar / pie / scatter / heatmap）+ `Sparkline`，全部从 `echarts/core` 引，注册放在
`src/chart/register.ts`，**只注册用到的 chart / component 与单一 renderer（Canvas）**。
对外 props 自有：`type / data / series / xAxis / yAxis / legend / height / states / onPointClick`。
未注册图型 → `MISSING_CHART_REGISTRATION` 失败态，禁止回退整包。`Sparkline` 替换现有四处手写实现。

### 2. 主题桥 `theme-bridge/`

`facet-tokens` 的 CSS 变量 → 各上游主题对象：`echartsTheme(mode)`、`xyflowTheme(mode)`、`shikiTheme(mode)`、
`xtermTheme(mode)`。业务代码禁止出现上游主题字段名（`THEME_HARDCODED`）。

### 3. AI 面 `src/chat/`

先出能力矩阵（流式 / tool call 渲染 / reasoning 折叠 / approval / 附件 / 可主题 / 许可证 / gzip），
在 `docs/tide/decisions/ai-surface.md` 落定一套主选 + 一套备选；只把主选包成 `<ChatSurface>`，
页面不直接 import 上游包。tool call 成组展示、approval 卡可交互、主题随 tokens。

### 4. 图形与编辑器

`GraphCanvas`（`@xyflow/react` 懒加载 + 主题桥）、`CodeEditor`（CodeMirror 6 懒加载，按语言注册）。
两者都只暴露自有 props，换库只改 wrapper。

## Impact

- 新增：`src/chart/*`、`theme-bridge/*`、`src/chat/*`、`src/graph/*`、`src/editor/*`，登记表新增对应四条。
- 依赖前一批：`add-component-registry` 的登记表与预算闸门必须先落地（否则适配器无法登记、体积无上限）。
- 不修改：`DashboardGrid` / `DataTable` 的 props；`facet-tokens` 的变量名。
- 验收：`node scripts/check-chart-bundle.mjs`、主题快照、`ChatSurface` 的 tool call/approval 单测、预算闸门仍绿。
