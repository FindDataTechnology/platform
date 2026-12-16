# task-conversation Specification

## Purpose
每张 tide 任务卡有一条人机对话线程：人能留言、能让 AI 回复、能接管归属，
线程消息落 facet 自有库；tide 台账仍是任务状态的唯一真源，对话不写台账。

## Requirements

### Requirement: 线程以任务卡为锚，消息落 facet 自有库

系统 SHALL 为每个 tide 任务 id 维护一条消息线程，消息（`human`/`ai`/`system`）
存入 facet 数据根下的 `threads.db`。线程 MUST NOT 向 tide 台账写入任何行
（台账是只读投影，生产上是周期性快照覆盖的单向面）。

#### Scenario: 发一条消息落一行且可读回

- **WHEN** 人对某任务发出一条消息
- **THEN** 线程多一条 `kind:human` 行，`GET …/thread` 立即读回该行，tide.db 零变更

#### Scenario: 客户端重放不重复落行

- **WHEN** 同一 `clientMsgId` 被提交两次
- **THEN** 第二次不落新行，返回既有行并标 `duplicate:true`

### Requirement: 写动作对 local 操作者或部署管理员开放

线程的写动作（发消息、claim/release、已读推进）SHALL 仅在两种身份下执行：
进程为 local 姿态（回环绑定且未配置登录），或请求身份属于部署管理员组
（`ADMIN_GROUPS`，与既有托管会话端点同级、更窄——托管会话对任意登录用户开放）。
其余身份 MUST 返回 403 `write_face_hosted` 且零落行。读面 SHALL 在两姿态都
挂载，匿名 401。

#### Scenario: hosted 非管理员发消息被拒

- **WHEN** hosted 部署的非管理员已登录用户 `POST …/thread`
- **THEN** 返回 403 `write_face_hosted`，threads.db 零新行

#### Scenario: hosted 管理员可对话

- **WHEN** hosted 部署的管理员（组属于 ADMIN_GROUPS）`POST …/thread`
- **THEN** 202 且消息落行（生产操作者这一条车道必须真能用，否则本能力在生产不存在）

#### Scenario: hosted 可读历史

- **WHEN** hosted 部署的已登录用户 `GET …/thread`
- **THEN** 返回消息列表（只读）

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

### Requirement: 归属与已读

线程 SHALL 记录归属（`owner_kind ∈ human/ai/unassigned`，`owner_ref`）与已读
游标。claim/release SHALL 翻转归属并由读面如实回显；已读游标只允许前进。
同一任务同时最多一个 AI 回合，重复触发返回 409 `turn_in_flight`。

#### Scenario: claim 后读面显示人接管

- **WHEN** 调用 `POST …/thread/claim`
- **THEN** 后续 `GET …/thread` 的 state 显示 `ownerKind:"human"`，release 后回到 `ai`

#### Scenario: 游标不倒退

- **WHEN** 已读游标已经前移到 N 后提交 M<N
- **THEN** 游标保持 N

#### Scenario: 并发回合被拒

- **WHEN** 同一任务已有一个 AI 回合在跑时再次触发
- **THEN** 返回 409 `turn_in_flight`，不启动第二个进程
