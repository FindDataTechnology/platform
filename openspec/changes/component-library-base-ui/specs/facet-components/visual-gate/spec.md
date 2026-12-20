# facet-components/visual-gate Specification

## Purpose

组件示例与外观稳定性门：6 范式组件 + 6 状态原语有截图基线与无障碍扫描，升级 Base UI 或改 token 不悄悄破坏外观。

## ADDED Requirements

### Requirement: 组件示例页截图基线

6 范式组件（DataTable、MasterDetail、FormDialog、FilterBar、DashboardGrid、KPIRow）与 6 状态原语（EmptyState、ErrorState、LoadingState、ConfirmDialog、ActionMenu、BulkActionBar）的示例页 SHALL 有 Playwright 截图基线；CI 运行 MUST 无 console error 且截图比对通过。

#### Scenario: 截图回归通过

- **WHEN** 运行 `npm --prefix packages/facet-components run test:visual`
- **THEN** 退出 0，12 类组件均有基线截图

#### Scenario: 负例：外观回退

- **WHEN** 改动某组件内边距超过截图阈值并重跑 `test:visual`
- **THEN** 失败并点名该组件名