# component-registry Specification

## Purpose

把组件库放进 2026 年主流的 shadcn 分发面：registry item JSON、主题 preset、agent 发现入口，使任何内部系统一条命令接入或升级。

## ADDED Requirements

### Requirement: shadcn 兼容的 registry item

组件库 SHALL 生成符合 shadcn registry item schema 的 JSON（每条含 `name`、`type`、`files`、`dependencies`、`cssVars` 等字段），并 SHALL 提供可静态托管的目录，使任意内部系统可在 `components.json` 的 `registries` 里指向它并用 shadcn CLI 安装。

#### Scenario: 无依赖系统一条命令装组件

- **WHEN** 一个未安装 facet-components 的 React 系统按文档配置 registry 后运行 `npx shadcn@latest add <registry-item-url>`
- **THEN** 命令退出 0，组件源码与依赖落盘，哨兵页可渲染

#### Scenario: 负例：registry item 缺 files

- **WHEN** 生成器产出的某条 registry item 没有 `files` 或 `name`
- **THEN** `node scripts/check-registry.mjs` 非零退出并点名该 item

### Requirement: 主题 preset 可还原

主题 SHALL 能以 shadcn preset（短码或 JSON：颜色、字体、圆角、图标）表达；`shadcn init --preset <code>`（或内部等价命令）SHALL 生成与 `web/src/styles/globals.css` 同名的语义 token 并通过对比度机检。

#### Scenario: preset 初始化空项目

- **WHEN** 对空目录运行 preset 初始化
- **THEN** 生成含 `--background` / `--foreground` / `--primary` 等语义变量的 CSS，且 `node scripts/test-design-tokens.mjs` 退出 0

#### Scenario: 负例：preset 短码不存在

- **WHEN** 传入不存在的 preset 短码
- **THEN** 命令非零退出并列出可用 preset

### Requirement: agent 发现入口

registry SHALL 通过 `llms.txt`（或 `capability-index.json` 的 registry 字段）暴露：组件名、registry URL、版本、安装命令；编码智能体 MUST 能只读该入口完成安装与版本判断。

#### Scenario: 智能体读入口拿到安装命令

- **WHEN** 智能体读取 `packages/facet-components/llms.txt`
- **THEN** 每个组件都有安装 URL 与版本号，且与 `capability-index.json` 一致