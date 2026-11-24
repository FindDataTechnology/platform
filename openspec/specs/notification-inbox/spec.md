# notification-inbox Specification

## Purpose
收件人侧的消息收件箱：人与 agent 共用同一种通知形状，让「人看到一条可点开的通知」与「agent 拿到一份可直接执行的工具调用」成为同一行数据的两种消费方式，而不是两套系统。

## Requirements

### Requirement: 人与 agent 共用一种通知形状

通知 SHALL 以单一结构存储，收件人以 `recipient_kind`（`user` | `agent`）与 `recipient_id` 区分。通知 MUST NOT 因为收件人是 agent 就另建一张表或另一种格式。

每条通知 SHALL 携带：来源（广播 / 转人工 / 任务 / 系统）、标题、正文、以及结构化指针 `ref`。

#### Scenario: 同一形状服务两类收件人

- **WHEN** 一条广播同时命中一个人和一个 agent
- **THEN** 产生两条通知，字段结构一致，仅 `recipient_kind` / `recipient_id` 不同

#### Scenario: 收件人只读自己的通知

- **WHEN** 某收件人读取收件箱
- **THEN** 只返回发给他的通知，他人的通知既不出现也不影响未读计数

### Requirement: 通知携带指向真实对象的结构化指针

每条通知 SHALL 携带 `ref`，以结构化的 `{kind, id}` 指向它所言及的真实对象，MUST NOT 以自然语言复述对象内容作为唯一依据。

`ref` 指向的对象 SHALL 可被读面解析；对象已不存在时，通知 SHALL 如实标注其失效，MUST NOT 伪装成仍然有效。

#### Scenario: 指针可展开

- **WHEN** 收件人读取一条通知
- **THEN** 其 `ref` 给出对象类型与标识，可据此取得该对象的当前状态

#### Scenario: 指针失效如实标注

- **WHEN** 通知指向的对象已被删除
- **THEN** 通知标注该指针已失效，不呈现为可执行

### Requirement: agent 可从通知直接执行，无需再理解自然语言

通知 MAY 携带 `action`，其形状为「工具名 + 参数」，使 agent 能从通知直接发起处理而不必先做语义理解。

`action` SHALL 指向一个真实存在的工具；执行 SHALL 走该工具既有的权限与校验，MUST NOT 因为来自通知就绕过任何准入。

执行结果 SHALL 回写到该通知的状态，使「已处理」可被后来者看见。

#### Scenario: agent 从通知直接执行

- **WHEN** 一条通知携带 `action: {tool, args}`，agent 选择执行
- **THEN** 调用该工具并以其原有权限校验，成功后通知状态变为已处理

#### Scenario: 执行不绕过权限

- **WHEN** 通知的 `action` 指向一个调用方本无权限的工具
- **THEN** 执行被拒绝，与直接调用该工具的结果一致

#### Scenario: 动作不可用时通知仍可读

- **WHEN** 通知没有 `action`，或其指向的工具当前不可用
- **THEN** 通知仍然可读，只是不可从通知直接执行

### Requirement: 未读语义与既有约定同源

通知的未读状态 SHALL 与平台既有的未读约定同源，MUST NOT 另立一套「已读」记账。

收件人查看后该通知 SHALL 转为已读；已读状态 SHALL 在收件人跨设备、跨重启后保持一致。

#### Scenario: 重启后未读仍在

- **WHEN** 收件人关闭并重新打开客户端而未查看某条通知
- **THEN** 该通知仍为未读

#### Scenario: 查看即已读

- **WHEN** 收件人打开并查看了某条通知
- **THEN** 该通知转为已读，且其他设备上也不再显示为未读

### Requirement: agent 通过工具面消费收件箱

agent SHALL 通过工具面读取与处理收件箱，MUST NOT 经由浏览器专用路径。

工具面 SHALL 至少提供：列出未处理通知（可按来源筛选）、以及执行某条通知的 action。

工具面 SHALL 受该 agent 的既有工具可见性约束：未挂载该工具面的 agent 看不到这些工具，行为与其不存在时一致。

#### Scenario: 列出未处理通知

- **WHEN** agent 调用列出工具且其收件箱有 3 条未处理通知
- **THEN** 返回这 3 条，各带 `ref`、可选 `action` 与来源

#### Scenario: 未挂载工具面的 agent 不受影响

- **WHEN** 一个 agent 的工具面不含收件箱工具
- **THEN** 它看不到这些工具，其回合行为与本能力引入前一致

### Requirement: 同一条通知在多个读面时未读只有一个真源

当同一条通知既出现在聚合收件箱、又出现在其他读面（IM 面）时，未读计数 SHALL 只有一个真源。

聚合收件箱的未读计数 SHALL 是唯一权威；其他读面的未读数 MUST NOT 参与任何角标计数，也 MUST NOT 与权威来源相加减。

各读面的已读状态 SHALL 保持一致：收件人在任一读面把一条通知标为已读，其他读面上的同一条通知 SHALL 随之转为已读，MUST NOT 需要收件人在每个读面各操作一次。

该同步 SHALL NOT 阻断收件人的读取动作：收件人在任一读面标记已读 SHALL 立即成功；同步到其他读面失败时，该失败 MUST NOT 使请求失败，也 MUST NOT 使已完成的标记回退。

#### Scenario: 两处读数不叠加

- **WHEN** 一名用户有 1 条未读广播，同时出现在聚合收件箱与 IM 面
- **THEN** 角标显示 1，而不是 2

#### Scenario: 一处处理不使另一处消失

- **WHEN** 用户在 IM 面处理了该广播
- **THEN** 聚合收件箱中它的状态同样更新，反之亦然

#### Scenario: 同步失败不回退已完成的标记

- **WHEN** 用户在 IM 面标记一条广播已读，而同步到聚合收件箱失败
- **THEN** 该标记在 IM 面仍然成立，收件人不需要重做；聚合收件箱中的同一条仍可在下次读到（表现为未读，再读一次即可）
