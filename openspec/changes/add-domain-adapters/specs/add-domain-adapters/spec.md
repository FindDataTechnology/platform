# add-domain-adapters Specification

## Purpose

补齐交互面的领域能力缺口（图表 / 图形 / 编辑器 / 对话面），并把所有上游主题统一从 tokens 派生；
全部以 wrapper 形式提供，上游不 fork、不外泄 props。

## ADDED Requirements

### Requirement: 图表适配器按需注册

`packages/facet-components/src/chart/` SHALL 提供 `Chart`（line/bar/pie/scatter/heatmap）与 `Sparkline`；
`echarts` MUST 只从 `echarts/core` 引入，注册 MUST 限定在用到的 chart/component 与单一 renderer。

#### Scenario: 产物不含整包

- **WHEN** 构建并运行 `node scripts/check-chart-bundle.mjs`
- **THEN** exit 0；产物中无 `echarts` 整包入口，图表 chunk 独立且被动态加载，图表 chunk gzip 显著低于 373.6 KB

#### Scenario: 未注册图型

- **WHEN** widget 声明 `heatmap3d` 这类未注册图型
- **THEN** 渲染 unsupported 失败态并报 `MISSING_CHART_REGISTRATION`，不静默回退整包

#### Scenario: Sparkline 等价替换

- **WHEN** 把现有手写 sparkline 四处调用换成 `<Sparkline>`
- **THEN** 截图对比视觉等价，`DashboardGrid` props 与调用方无需改动

### Requirement: 主题只从 tokens 派生

`theme-bridge/` SHALL 提供 echarts / xyflow / shiki / xterm 四类主题生成函数，输入为 tokens 模式（light/dark）。

#### Scenario: 切换主题全站同步

- **WHEN** 切换 tokens 亮/暗模式并截图
- **THEN** 图表网格/坐标轴/系列色、画布节点、代码高亮、终端配色同步变化，无残留上游默认色

#### Scenario: 主题字段硬编码被拒

- **WHEN** 业务代码写入上游主题字段（如 `axisLine.color` 字面量）
- **THEN** 主题闸门 exit 非零，`THEME_HARDCODED`，指出应改用 `theme-bridge` 的桥接函数

### Requirement: 对话与工具轨迹面收敛为一套

`<ChatSurface>` SHALL 是页面唯一可用的对话面入口；选型决策 MUST 先落盘能力矩阵与主选/备选。

#### Scenario: 决策记录存在且唯一

- **WHEN** 运行 `node scripts/check-ai-surface-decision.mjs`
- **THEN** exit 0；`docs/tide/decisions/ai-surface.md` 含三方矩阵、一个主选、一个备选，其余标注 deprecated

#### Scenario: tool call 与 approval 可交互

- **WHEN** 渲染一个含连续 tool call 与一次 human approval 的会话
- **THEN** tool call 成组折叠展示、approval 卡可确认与拒绝、主题随 tokens；页面未直接 import 上游包
