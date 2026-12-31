# add-component-registry Specification

## Purpose

给交互面的可视能力建立唯一准入真相与体积上限：一份登记表、一道单运行时闸门、四个表面预算。
不新增组件实现，只为后续适配器提供可登记的落点与可执行的约束。

## ADDED Requirements

### Requirement: 组件登记表

`packages/facet-components/registry/components.json` SHALL 覆盖 L0 tokens、L1 原语、L2 pattern 与 L3 适配器；
每条 MUST 含 `id` / `layer` / `source{package,version}` / `license` / `gzipKB` / `measuredAt` / `wrapper` /
`owner` / `replaces`。

#### Scenario: 登记表完整

- **WHEN** 运行 `node scripts/check-component-registry.mjs`
- **THEN** exit 0，输出各层条目数与版本一致项数

#### Scenario: 字段缺失或超期未复测

- **WHEN** 某条缺少 `measuredAt`，或 `measuredAt` 早于 180 天前
- **THEN** exit 非零，错误码 `MISSING_REGISTRY_FIELD`，消息含条目 id 与缺失/过期字段

### Requirement: 单运行时闸门

闸门 MUST 拒绝未登记依赖、同职责双运行时与同包双版本。

#### Scenario: 未登记依赖

- **WHEN** 任一前端源文件 import 了一个不在登记表且不在内置 allowlist 的包
- **THEN** exit 非零，`UNREGISTERED_DEPENDENCY`，给出文件与行号，以及"登记或改用已登记替代"的建议

#### Scenario: 双运行时

- **WHEN** `shiki` 与 `prismjs` 同处一个 `replaces` 组且都被引用，或 `tailwind-merge` 解析出两个版本
- **THEN** exit 非零，`DUPLICATE_RUNTIME`，列出两个包名、引用位置与建议保留项

### Requirement: 表面体积预算

`scripts/check-surface-budget.mjs` SHALL 按表面聚合 gzip 并卡预算：entry 180 / dashboard 260 /
workbench 320 / chat 300 KB；大件 MUST 动态 import。

#### Scenario: 预算内

- **WHEN** 运行 `node scripts/check-surface-budget.mjs --json`
- **THEN** exit 0，JSON 含每个表面的实测 gzip 与预算余量

#### Scenario: 超预算

- **WHEN** 把 echarts 全量同步引入 entry
- **THEN** exit 非零，`BUDGET_EXCEEDED`，给出超出字节数与 top-5 贡献模块

#### Scenario: 大件同步引入

- **WHEN** echarts / @xyflow/react / codemirror / xterm / assistant-ui 出现在同步入口的依赖图里
- **THEN** exit 非零，`HEAVY_DEP_SYNC_IMPORT`，要求改为动态 import 并按表面懒加载
