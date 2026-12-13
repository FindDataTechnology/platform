# tide-cli-surface Specification

## Purpose
TBD - created by archiving change facet-cli-machine-surface. Update Purpose after archive.

## Requirements

### Requirement: tide help 不是错误（含 help 子命令与未知子命令）

无参 `tide` SHALL 打印用法并以退出码 0 结束。`tide help` 与 `tide --help` SHALL 同样打印用法并退出码 0——MUST NOT 把显式的帮助请求当作用法错误。未知子命令 MUST 报错、指向 `tide help`、退出码非零。**上述三条 SHALL 各有自动化测试（node --test），CI 必跑；帮助面被 wrapper/bundle 破坏时测试必红。**

#### Scenario: help 子命令退 0

- **WHEN** 跑 `tide help` 或 `tide --help`
- **THEN** 打印用法，退出码 0

#### Scenario: 无参退 0（保持）

- **WHEN** 跑裸 `tide`
- **THEN** 打印用法，退出码 0

#### Scenario: 未知子命令仍报错

- **WHEN** 跑 `tide nonsense`
- **THEN** 报错并指向 `tide help`，退出码非零

#### Scenario: 帮助面有回归测试

- **WHEN** CI 跑 `node scripts/tide.test.mjs`（或等价测试入口）
- **THEN** 三个帮助用例逐一断言退出码与输出特征；broken wrapper 导致任一条失败

### Requirement: 读命令有机器可读形态

tide 的只读命令（`status`、`list`、`show`、`events`）SHALL 支持 `--json`，输出结构化数据（波次、任务、事件原样），供 AI/CI 消费。不带 `--json` 时输出**人读形态**：一眼可辨「这是什么任务、到哪了、能不能合、下一步敲什么」，MUST NOT 只输出内部主键或裸 JSON。

#### Scenario: status --json

- **WHEN** 跑 `tide status --json`
- **THEN** 输出每个波次的 id/fleetId/status/任务计数，另含 `changes[]`（该波任务的 changeId + card.title 归并），为合法 JSON

#### Scenario: events --json

- **WHEN** 跑 `tide events <taskId> --json`
- **THEN** 输出事件数组，为合法 JSON

#### Scenario: status 人读行带任务身份

- **WHEN** 跑 `tide status`，台账中有波次 `backlog-1796902416147` 绑定 change `facet-components`
- **THEN** 该行包含 `facet-components` 字样，内部波次 id 退到行尾括号；人无需查台账即可识别是哪个任务

#### Scenario: list 人读行以 change 名开头

- **WHEN** 跑 `tide list --wave <id>`，任务 `bl-facet-components` 的 changeId 为 `facet-components`
- **THEN** 该任务行以 `facet-components` 开头，taskId 退到行尾括号，含 status 与 gate verdict 的人读表达

#### Scenario: show 人读不是裸 JSON

- **WHEN** 跑 `tide show bl-facet-components`（不带 --json）
- **THEN** 先输出摘要头：任务名、状态、gate 结论的人话、下一步动作、runCwd；随后才是折叠的事件列表；裸 JSON 仅在 `--json` 下出现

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

### Requirement: 波次列表默认限量

`tide status` 与 `tide list` 的人读输出 SHALL 默认只显示最近 10 个波次，MUST NOT 默认吐出全部历史波次；`--all` SHALL 显示全部。`--json` 形态不受限量影响（脚本/AI 消费全量）。

#### Scenario: 默认只显示最近十个波次

- **WHEN** 台账有 32 个波次，跑 `tide status`（不带 --all）
- **THEN** 输出不超过 10 行波次，每行带 change 名称

#### Scenario: --all 显示全部

- **WHEN** 跑 `tide status --all`
- **THEN** 输出全部 32 个波次

#### Scenario: --json 不受限量影响

- **WHEN** 跑 `tide status --json`
- **THEN** 输出全部波次的结构化数据，与 `--all` 一致
