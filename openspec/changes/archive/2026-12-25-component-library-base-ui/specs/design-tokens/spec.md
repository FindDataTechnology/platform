# design-tokens Specification

## Purpose

家族双包（`@finddatatechnology/facet-components`、`@finddatatechnology/chat-kit`）共享的 design token 契约：一份 token 源、语义命名对齐 shadcn、明暗两套对比度有机器门、宿主只覆写语义值即可换肤。

## ADDED Requirements

### Requirement: 单一 token 源

facet-components 与 chat-kit 的颜色、圆角、字阶 token SHALL 来自同一份共享源（`packages/facet-tokens/tokens.css` 或等价共享包）；两包组件样式 MUST 只通过 `var(...)` 引用 token，MUST NOT 写死字面色值；机检脚本 MUST 在出现未登记 token 名或字面色值时非零退出。

#### Scenario: 两包 token 名全部命中共享表

- **WHEN** 运行 token 契约机检（`node scripts/check-design-tokens.mjs`）
- **THEN** 退出 0，并输出 facet-components 与 chat-kit 的 token 覆盖率 100%

#### Scenario: 负例：组件样式出现字面色值

- **WHEN** 在 `packages/facet-components/src/styles.css` 写入 `color: #123456;` 并重跑机检
- **THEN** 机检非零退出并点名该文件与行号

### Requirement: shadcn 兼容的语义 token 命名与别名

共享 token SHALL 采用 shadcn/ui 语义名（`--background`、`--foreground`、`--card`、`--primary`、`--border`、`--ring` 等）与 `light-dark()` 成对声明；既有 `--fc-*` 与 `--fd-chat-*` 变量 SHALL 作为别名映射到共享语义 token，既有消费方不改代码也能随宿主覆盖换色。

#### Scenario: 宿主只覆写语义 token，两包同步换色

- **WHEN** 在 paas/web 的 `globals.css` 只覆写语义 token（如 `--primary`）并打开 `/sentinel/facet-components`
- **THEN** facet-components 与 chat-kit 的组件同步换色，且 `node scripts/design-lint.mjs` 报告 0 新增违例

#### Scenario: 既有别名仍生效

- **WHEN** 宿主设置 `--fc-color-primary: #7c3aed`
- **THEN** facet-components 组件的主色变为该值，MUST NOT 需要改组件源码

### Requirement: 明暗对比度机器门

共享 token 的每一组前景/背景配对 SHALL 在 light 与 dark 两态都满足 WCAG AA 对比度（正文 ≥4.5:1，大字号/控件 ≥3:1）；机检失败 MUST 非零退出并列出不达标的 token 对。

#### Scenario: 对比度机检通过

- **WHEN** 运行 `node scripts/test-design-tokens.mjs`
- **THEN** 退出 0 且输出两态全部配对的 pass/fail 计数

#### Scenario: 负例：调低对比度

- **WHEN** 把 `--muted-foreground` 改到与 `--background` 对比度 2.1:1 并重跑
- **THEN** 机检非零退出并点名 `--muted-foreground` / `--background`