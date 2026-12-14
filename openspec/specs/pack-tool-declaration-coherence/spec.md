# pack-tool-declaration-coherence Specification

## Purpose
约束「包声明的工具面」与「它交付的技能文本」之间的一致性：技能点名的工具必须能被该包授予，
且必须在服务真实存在的工具面内。它管的是声明与文本的对账，不是工具本身的行为。

## Requirements

### Requirement: 技能点名的工具必须在包的授予面内

包的每一个技能文本中被点名的工具 SHALL 属于该包对同一 server 的授予面（该 server 的
`allowTools` ∪ 任一角色 `resources.mcpTools` 中列出的 leaf）。技能引用一个包根本未携带的
server SHALL 同样视为不一致。发布 SHALL 在上述任一情形失败并点名 `skill` / `server` / `tool`，
MUST NOT 以警告代替。

「点名」的判据 SHALL 覆盖两种写法：显式 `mcp__<server>__<leaf>`，以及紧随其后的
`/ <leaf>` 串联（技能文本的既有简写 `mcp__srv__a / b / c` 中，`b` 与 `c` 属于同一 server）。
出现在代码围栏内的命中 SHALL 只记为警告，不判失败。

#### Scenario: 缺声明的工具让发布失败

- **WHEN** 一个包声明某 server 的 `allowTools` 为 16 项，而它的技能文本点名了其中没有的 `stop_strategy`
- **THEN** 发布被拒绝
- **AND** 错误点名该技能、该 server 与该工具名

#### Scenario: 补齐后发布通过

- **WHEN** 同一包把被点名的工具补进 `allowTools`
- **THEN** 发布通过
- **AND** 自测对「补前/补后」两份样本分别给出失败与通过，证明判据会响

#### Scenario: 引用未携带的服务也失败

- **WHEN** 包的一个技能文本引用了 `mcp__some-other-server__tool`，而该包的 `mcpServers` 不含该 registry 名
- **THEN** 发布被拒绝并点名该 server

#### Scenario: 代码块里的同形字符串只警告

- **WHEN** 技能文本在一个围栏代码块里出现了 `mcp__srv__leaf` 形态的字符串
- **THEN** 发布不被拒绝
- **AND** 输出一条警告，说明该处未被计入授面对账

### Requirement: 人格文本点名的工具同样必须在包的授予面内

包的每一个 agent 人格文本（`agents[].persona`）中被点名的工具 SHALL 属于该包对同一 server 的授予面
（`allowTools` ∪ 任一角色 `resources.mcpTools` 中的 leaf），写法判据与技能文本一致：显式
`mcp__<server>__<leaf>` 与 `/ <leaf>` 串联。人格引用包未携带的 server SHALL 同样视为不一致。

代码围栏内的命中 SHALL 只记 `persona_names_in_fence` 警告，不判失败。发布失败时 MUST 点名
`agent[<id>]` / `server` / `tool`：未授予工具用 `persona_names_ungranted_tool`，未携带服务用
`persona_names_absent_server`（与 `skill_names_*` 同族、可区分）。

#### Scenario: 人格要求未授予的工具让发布失败

- **WHEN** 一个包的 `agents[].persona` 文本要求调用 `mcp__srv__other`，而该包对 `srv` 的 `allowTools` 不含 `other`
- **THEN** 发布被拒绝
- **AND** 错误码为 `persona_names_ungranted_tool`，错误点名该 agent、该 server 与该工具（如 `agent[arch] → srv__other`）

#### Scenario: 人格引用未携带的服务也失败

- **WHEN** 一个人格文本引用了 `mcp__some-other-server__tool`，而该包的 `mcpServers` 不含该 registry 名
- **THEN** 发布被拒绝并点名该 agent 与该 server，错误码为 `persona_names_absent_server`

#### Scenario: 人格的围栏命中只警告

- **WHEN** 人格文本在一个围栏代码块里出现了 `mcp__srv__leaf` 形态的字符串
- **THEN** 发布不被拒绝
- **AND** 输出一条 `persona_names_in_fence` 警告，说明该处未被计入授面对账

#### Scenario: 人格与技能同时命中同一工具

- **WHEN** 同一个未授予工具同时出现在技能正文与人格正文
- **THEN** 两条错误同时报出，分别为 `skill_names_ungranted_tool` 与 `persona_names_ungranted_tool`

#### Scenario: 补齐授予后发布通过

- **WHEN** 同一包把被人格点名的工具补进对应 server 的 `allowTools`
- **THEN** 发布通过，persona 臂不再报错

### Requirement: 被规格禁止授予的工具只给「改文本」一条修法

当技能或人格点名的工具属于 `fleet-meta-line`「元线写面不含发布与实例化」禁止授予的清单
（至少 `fleet_apply`、`fleet_apply_all`、`facet_market_pack_publish`、`facet_market_pack_visibility`）时，
发布错误的修法提示 SHALL 只指向修改文本：把「调用该工具」改写为「交提案、批准后由既有执行通道落地」。
MUST NOT 建议补 `allowTools`——补授予既违反 `fleet-meta-line`，也会让 `scripts/test-builder-face-gate.mjs`
的 forbidden 断言判红。对其余未授予工具，错误提示 SHALL 同时给出「补 allowTools」与「不再点名文本」两条路。

#### Scenario: 构造类 pack 的人格要求 fleet_apply

- **WHEN** 一个构造类 pack 的人格文本要求调用 `fleet_apply`，而 `allowTools` 不含之
- **THEN** 发布被拒绝
- **AND** 错误信息说明该工具被规格禁止授予、只应改人格文案，且不出现「补 allowTools」的建议

#### Scenario: 普通未授予工具给两条修法

- **WHEN** 人格点名一个不在禁止授予清单内的未授予工具
- **THEN** 错误信息同时给出「补 allowTools」与「改文本不再点名」两条路
