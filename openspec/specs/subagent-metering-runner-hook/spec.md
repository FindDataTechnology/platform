# subagent-metering-runner-hook Specification

## Purpose
把 runner A2A 路径的子会话回合纳入与 cell 路径同一套子会话计量：runner 上抛子回合事件与归属键，平台复用既有 recorder / 归因写同一张 `subagent_usage_events` 表，父行不并子 token，落账失败隔离，并以双读数真机对账作为交付判据。

## Requirements

### Requirement: runner 路径子会话回合上抛归属键与用量

`agent-runner` SHALL 在子会话回合收尾时，把子回合标识、父会话 / 父回合归属键、prompt/completion/total tokens、model 与 outcome 打包上抛到平台计量通道。runner 自身 SHALL NOT 持久化子会话历史账本；登记的 dispatch 链接 SHALL 在派发子代理时确定性写入，供归因 dispatch 分支取用。

#### Scenario: 子回合事件带父反链上抛

- **WHEN** 一个经 runner A2A 派发的子代理完成一个回合
- **THEN** 上抛包携带 child 会话标识、父会话 / 父回合反链（或登记为空键）与本回合 token 用量，runner 登记表不写入持久化子会话行

#### Scenario: 无 upstream descriptor 时取 dispatch 链接

- **WHEN** 子回合事件未带 upstream 父身份，但派发时登记了 dispatch 父链接
- **THEN** 归属解析取 dispatch 链接作为父反链，而不是落到 none

### Requirement: 复用既有 recorder 与归因口径落同一计量表

平台接收通道 SHALL 复用 `recordSubagentUsage()` 与 `resolveParentIdentity()`，写入 v154 `subagent_usage_events`；归因三路径（upstream descriptor → dispatch 链接 → none）在 runner 路径同样生效。none 路径 SHALL 落行但父反链键为空并 warn 点名，MUST NOT 丢行。

#### Scenario: 三路径归因在 runner 路径生效

- **WHEN** 分别构造带 upstream 父身份、仅带 dispatch 链接、两路皆无的 runner 子回合事件
- **THEN** 三条分别按 upstream / dispatch / none 落账；none 行父反链为空、source 为 none 且产生 warn

### Requirement: 父行不合并子会话 token

runner 路径父回合用量行 SHALL 只计父会话自身；子会话 token SHALL 只出现在独立子行，MUST NOT 并入父行，也 MUST NOT 双算。子行 `total_tokens = prompt_tokens + completion_tokens`。

#### Scenario: 父子 token 独立成行

- **WHEN** 一个父回合派发若干子代理并各自完成回合
- **THEN** 每个子会话落一条独立子行；父行 token 不含子会话部分；子行 total 等于其 prompt 与 completion 之和

### Requirement: 上报与落账失败隔离

上报通道与 recorder SHALL 内部隔离失败：网络或 DB 写入失败 MUST NOT 抛进父回合或子代理执行；落账缺口 SHALL 在日志 / warn 点名子会话标识，子回合事件 MUST NOT 被静默吞掉。

#### Scenario: 落账失败不中断回合

- **WHEN** 注入 recorder 写入失败或上报通道不可用
- **THEN** 父回合与子代理执行继续完成，不抛落账异常；缺口被点名记录

### Requirement: 双读数真机对账交付

交付判据为一次真实 fan-out 的双读数对账：同一父回合派发 3 个子代理后，台账 SHALL 有 3 行子行，`parent_session_id` 与 `parent_turn_id` 非 null、`agent_id` 为真实 agent（非 local/none）、`outcome=ok`；父行与同 `turn_id` 的 usage_telemetry / provider 侧 Σtoken 对账一致。仅"存在行"不算对账成功。

#### Scenario: 3 子代理 fan-out 双读数对平

- **WHEN** 在非主用户 cell 经 runner 路径真跑一次父回合派发 3 个子代理并各自完成
- **THEN** 3 行子行带非 null 父反链、真实 agent_id、outcome=ok；Σ(子行 total_tokens) + 父行 total_tokens 与 provider / telemetry 真数一致，三行子行与一行父行的数值与核对过程落 change notes

#### Scenario: cron / 平台自有子会话不得充数

- **WHEN** 台账中存在 parent 反链为 null、`agent_id=local`、`attribution_source=none` 的 cron 子会话行
- **THEN** 该行不计入 fan-out 对账证据；对账只取带真实父反链的子行
