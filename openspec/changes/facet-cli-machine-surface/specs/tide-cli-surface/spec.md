# Delta: tide-cli-surface

## ADDED Requirements

### Requirement: tide help 不是错误

`tide help`（及 `tide --help`、无参数）SHALL 打印用法并以退出码 0 结束。MUST NOT 把显式的帮助请求当作用法错误（非零退出）。

#### Scenario: help 退 0

- **WHEN** 跑 `tide help`
- **THEN** 打印用法，退出码 0

#### Scenario: 未知子命令仍报错

- **WHEN** 跑 `tide nonsense`
- **THEN** 报错并指向 `tide help`，退出码非零

### Requirement: 读命令有机器可读形态

tide 的只读命令（`status`、`list`、`show`、`events`）SHALL 支持 `--json`，输出结构化数据（波次、任务、事件原样），供 AI/CI 消费。不带 `--json` 时保留人读输出。

#### Scenario: status --json

- **WHEN** 跑 `tide status --json`
- **THEN** 输出每个波次的 id/fleetId/status/任务计数，为合法 JSON

### Requirement: 派发经 facet 的调用点可配置

`tide dispatch` 通过 facet 执行回合时，facet 的可执行入口 SHALL 可配置（如 `FACET_BIN` 环境变量，缺省 `facet`），且 `--harness`（缺省 acp）与 `--model` SHALL 可透传。MUST NOT 硬编码仓内相对路径 `facet/cli/facet.js` 作为唯一入口。`--runner facet|acp` 的既有语义 MUST 保留。

#### Scenario: 换机器能跑

- **WHEN** 在 facet 已全局安装的机器上跑 `tide dispatch --changes a --repo r --cwd w`
- **THEN** 走 `FACET_BIN`（或 PATH 上的 `facet`）执行，不依赖仓内相对路径

#### Scenario: harness/model 透传

- **WHEN** 跑 `tide dispatch … --harness claude --model <m>`
- **THEN** 这两个值出现在实际 `facet chat` 调用中

#### Scenario: --runner acp 不变

- **WHEN** 跑 `tide dispatch … --runner acp`
- **THEN** 走既有 ACP 适配器路径，不经过 facet
