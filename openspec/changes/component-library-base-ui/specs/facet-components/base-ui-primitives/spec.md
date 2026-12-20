# facet-components/base-ui-primitives Specification

## Purpose

facet-components 的交互原语从手写改为 Base UI（`@base-ui/react`）提供，无障碍行为有自动化用例，依赖面保持最小且可机检。

## ADDED Requirements

### Requirement: 交互原语由 Base UI 提供

facet-components 的弹层、菜单、选择/组合框、提示等交互原语 SHALL 由 `@base-ui/react` 实现；源码 MUST NOT 包含自研 focus-trap / 弹层定位实现；`@base-ui/react` SHALL 是唯一被允许的运行时依赖。

#### Scenario: 依赖与源码核验

- **WHEN** 运行 `npm --prefix packages/facet-components run verify-zero-deps`
- **THEN** 退出 0，白名单恰为 react peer + `@base-ui/react`

#### Scenario: 负例：引入白名单外依赖

- **WHEN** 在源码中 import `lodash` 并重跑 verify-zero-deps
- **THEN** 命令非零退出并点名 `lodash`

### Requirement: 键盘与焦点行为有自动化用例

FormDialog、ActionMenu、FilterBar（Select/Combobox）等 SHALL 有自动化键盘用例：Tab 圈定、Esc 关闭并归还焦点、方向键移动选项、ARIA 角色正确；axe 扫描 MUST 0 条 serious 违规。

#### Scenario: Esc 关闭并归还焦点

- **WHEN** 打开 FormDialog 后按 Esc
- **THEN** 对话框关闭且 `document.activeElement` 回到触发按钮

#### Scenario: axe 扫描通过

- **WHEN** 运行 `npm --prefix packages/facet-components run test:dom`
- **THEN** 退出 0 且输出 0 serious violations