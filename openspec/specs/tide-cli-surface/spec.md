# tide-cli-surface Specification

## Purpose
TBD - created by archiving change facet-cli-machine-surface. Update Purpose after archive.

## Requirements

### Requirement: tide help 不是错误（含 help 子命令与未知子命令）

无参 `tide` SHALL 打印用法并以退出码 0 结束（现状已如此，保持）。`tide help` 与 `tide --help` SHALL 同样打印用法并退出码 0——MUST NOT 把显式的帮助请求当作用法错误（非零退出）。未知子命令 MUST 报错、指向 `tide help`、退出码非零。

#### Scenario: help 子命令退 0

- **WHEN** 跑 `tide help` 或 `tide --help`
- **THEN** 打印用法，退出码 0

#### Scenario: 无参退 0（保持）

- **WHEN** 跑裸 `tide`
- **THEN** 打印用法，退出码 0（不回退为错误）

#### Scenario: 未知子命令仍报错

- **WHEN** 跑 `tide nonsense`
- **THEN** 报错并指向 `tide help`，退出码非零

### Requirement: 读命令有机器可读形态

tide 的只读命令（`status`、`list`、`show`、`events`）SHALL 支持 `--json`，输出结构化数据（波次、任务、事件原样），供 AI/CI 消费。不带 `--json` 时保留既有的人读输出。

#### Scenario: status --json

- **WHEN** 跑 `tide status --json`
- **THEN** 输出每个波次的 id/fleetId/status/任务计数，为合法 JSON

#### Scenario: events --json

- **WHEN** 跑 `tide events <taskId> --json`
- **THEN** 输出事件数组，为合法 JSON

### Requirement: 派发经 facet 的调用点可配置

tide 经 facet 执行回合的两处调用（`tide.mjs` 的 `ask` 续跑、`tide-run-backlog.mjs` 的派发 worker）SHALL 使用可配置的 facet 入口（`FACET_BIN` 环境变量，缺省 `facet`），MUST NOT 硬编码仓内相对路径 `facet/cli/facet.js` 作为唯一入口。`--harness`（缺省 acp）与 `--model` SHALL 可透传给 `facet chat`。`--runner facet|acp` 的既有语义 MUST 保留。

#### Scenario: 换机器能跑

- **WHEN** 在 facet 已全局安装的机器上跑 `tide dispatch --changes a --repo r --cwd w`
- **THEN** 走 `FACET_BIN`（或 PATH 上的 `facet`）执行，不依赖仓内相对路径

#### Scenario: harness/model 透传

- **WHEN** 跑 `tide dispatch … --harness claude --model <m>`
- **THEN** 这两个值出现在实际 `facet chat` 调用中

#### Scenario: --runner acp 不变

- **WHEN** 跑 `tide dispatch … --runner acp`
- **THEN** 走既有 ACP 适配器路径，不经过 facet
