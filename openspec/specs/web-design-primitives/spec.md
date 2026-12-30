# web-design-primitives Specification

## Purpose
TBD - created by archiving change facet-components. Update Purpose after archive.

## Requirements

### Requirement: 原语引用不 fork

家族各面 SHALL 引用同一份设计原语实现（Card、StatusPill、Tabs、Select、Tooltip、Toast、ConfirmDialog、PageShell、StatesKit 等，**以及 facet-components 的全部范式零件：DataTable、MasterDetail、FormDialog、FilterBar、KPIRow、DashboardGrid、ActionMenu、EmptyState、LoadingState、ErrorState、ConfirmDialog**），MUST NOT 在宿主内复制或改写原语源码。宿主确需差异时 SHALL 通过 props 或主题变量表达，MUST NOT 修改原语本体。

#### Scenario: 新增 facet-components 零件不被 fork

- **WHEN** 新面使用 DataTable、MasterDetail 等范式零件
- **THEN** 直接引用 `@finddatatechnology/facet-components`，不在宿主内复制实现

#### Scenario: facet-components 零件外观差异仅通过 CSS 变量

- **WHEN** 宿主希望 DataTable 表头背景色不同
- **THEN** 仅设置 `--fc-table-header-bg`，不修改组件源码
