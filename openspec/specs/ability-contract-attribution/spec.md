# ability-contract-attribution Specification

## Purpose
Ability 契约事件的逐条目版本归因：写入/读取 `abilityEntries`（`[{ id, version, digest }]`）、按版本过滤事件、健康报告逐版本契约统计与无版本归因计数，以及 HTTP、CLI、客户端与 `#/abilities` 可见面。

## Requirements

### Requirement: 契约事件逐条目持久化版本归因并兼容旧库

`ability_contract_events` SHALL 通过 `ability_entries` 持久化 `[{ id, version, digest }]`，`recordContractEvent` 返回的 `abilityEntries` 与写入一致；旧表在 `initSchema` 时自动补列，旧事件读取为 `version: null` 不伪造版本。`listContractEvents({ abilityId, version })` SHALL 仅在**同一条目**同时匹配 id 与 version 时命中。

#### Scenario: 按版本过滤契约事件

- **WHEN** 同一 ability 存在 `1.0.0` 成功事件、`1.1.0` 阻断事件、多能力事件（`1.1.0` + 其他 ability `9.9.9`）以及无版本历史事件
- **THEN** `listContractEvents({ abilityId, version: "1.1.0" })` 只返回 `1.1.0` 归属的两条事件，`{ abilityId, version: "9.9.9" }` 不命中该 ability，旧事件 `abilityEntries` 为 `{ id, version: null, digest: null }`

### Requirement: 健康报告按版本拆分契约统计

`getAbilityHealth` SHALL 在 `versions[].contract` 输出该版本归因的契约桶（`events/window/ok/blocked/violations/byCode/okRate/blockedRate/lastAt`），并在顶层 `contract.unattributed` 统计无版本归因事件；逐版本事件数之和 + unattributed SHALL 等于顶层 `contract.events`。

#### Scenario: 版本契约与未归因汇总

- **WHEN** 事件分别归属 `1.0.0`、`1.1.0` 和无版本历史事件
- **THEN** 两个版本的 `contract.events/ok/blocked` 分别统计各自事件，顶层 `contract.unattributed` 为历史事件数，顶层事件数等于版本之和加 unattributed

### Requirement: HTTP、CLI 与 `#/abilities` 暴露版本归因

`GET /api/abilities/contract-events?version=` SHALL 透传版本过滤；`facet ability events <id> [--version] [--ok] [--code] [--limit]` SHALL 输出单行 JSON；`#/abilities` 健康面板 SHALL 逐版本显示契约通过数并提示无版本归因事件，五语言 locale 覆盖。

#### Scenario: CLI 与面板展示版本契约

- **WHEN** 执行 `facet ability events legal-research --version 1.0.0 --ok false` 或展开 `#/abilities` 健康面板
- **THEN** CLI 返回带 `abilityEntries` 的过滤事件 JSON，面板版本行显示 `ok/events` 且存在历史事件时显示未归因提示
