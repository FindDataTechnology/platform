# task-conversation delta（task-conversation-surface）

## MODIFIED Requirements

### Requirement: AI 回合复用 worker 会话，缺会话时诚实降级

收到带 `reply` 的消息时，系统 SHALL 优先用该任务的记录会话（task.session 事件）
与运行目录发起一次 `facet chat --json` 回合，把回复文本追加为 `kind:ai` 行，
`meta` 携带 harness 与 sessionId。运行目录在本机不可达时，系统 SHALL 改用
进程内 hosted 会话运行时以任务上下文（卡字段 + 最近事件）开一个新会话完成回合，
回复同样落 `kind:ai`。任务没有记录会话时 MUST NOT spawn 回合、MUST NOT 猜测目录，
而是追加一条 `kind:system` 行，`code` 为 `no_worker_session`。两条执行路径都
不可用时追加 `kind:system` 行，`code` 为 `work_missing` 并在 reason 中点名
两个不可用原因。

#### Scenario: 有会话的任务得到 AI 回复

- **WHEN** 对一张有 task.session 记录的卡发带 reply 的消息，且运行目录存在
- **THEN** 回合跑完后线程出现 `kind:ai` 行，其 `meta.sessionId` 与记录的会话一致

#### Scenario: 运行目录不可达时走 hosted 回退

- **WHEN** 卡有 task.session 记录但运行目录在本机不存在，且 hosted 会话可用
- **THEN** 线程出现 `kind:ai` 行（不是 `work_missing` 系统行），`meta.path` 为 `hosted`

#### Scenario: 两条路径都不可用

- **WHEN** 运行目录不存在且没有可用 provider
- **THEN** 线程追加 `kind:system` 行，`code` 为 `work_missing`，reason 同时说明目录缺失与 provider 缺失

#### Scenario: 无会话的任务不被猜测

- **WHEN** 对一张没有会话记录的卡发带 reply 的消息
- **THEN** 不发起任何回合，线程追加 `kind:system, code:no_worker_session` 行

#### Scenario: 回合失败在对话里可见

- **WHEN** 回合超时或输出不是合法 JSON，或 hosted 运行时返回错误
- **THEN** 线程追加 `kind:system` 行，`code` 为 `turn_timeout` / `bad_output` / `session_failed`，`kind:ai` 行不出现
