# memory-share-package Specification

## Purpose

让一段结论能被主动交到具体的人手里：分享的是一个带来源、带范围、带期限的不可变快照，
对方收到了有回执，过期或被撤回立刻失效，整条链路只有一份可回放记录。分享消费永忆既有
的分区与 grant、智语既有的在场与访客链接，不新造第二套存储或第二套身份。

## ADDED Requirements

### Requirement: 分享包是不可变快照

每次分享 MUST 产出一个可寻址的 `share_<id>` 包，包内 MUST 含原页正文、来源、生成时间、
分享者身份四项，缺任一项 MUST 拒绝创建。包体 MUST 为创建时冻结的快照：原页后续更新
MUST NOT 改变已发出的包；再次读取时 MUST 同时给出「发出时版本」正文与「现行版本」指针
两栏，且两栏 MUST NOT 互相覆盖。引用不存在的页 id 时 MUST 抛错并点名该 id，MUST NOT 产出空包。

#### Scenario: 包在页更新后仍是原样

- **WHEN** 一个分享包发出后原页被更新为更正版，接收者重新打开该包
- **THEN** 包呈现发出时版本正文为现行展示内容，另有一栏指向现行版本并注明已更正；旧内容不被冒充为现行

#### Scenario: 未知来源页拒绝成包

- **WHEN** 用不存在的页 id 创建分享包
- **THEN** 创建失败，错误信息点名该 id

### Requirement: 回执诚实，未读不伪装

包 MUST 记录首次查看时间与接收者标识。发送方读取状态时，从未被打开过的包 MUST 返回
`sent`，MUST NOT 返回 `viewed` 或「已读」。重复打开 MUST NOT 改写首次查看时间。

#### Scenario: 未打开时状态是 sent

- **WHEN** 发送方查询一个从未被接收者打开的包的状态
- **THEN** 状态为 `sent`，并明确标识「未查看」

#### Scenario: 首次打开产生回执

- **WHEN** 接收者首次打开该包
- **THEN** 产生一条带时间与接收者标识的查看回执，发送方可读到

### Requirement: 期限与撤回立即生效

包 MUST 支持 `expires_at`（可空，空=不过期）与 `revoked_at`。访问 MUST 先判撤回再判过期；
任一命中 MUST 返回 410 且响应体 MUST NOT 含包正文。撤回 MUST NOT 删除此前的查看记录，
撤回动作本身 MUST 可审计。智语访客令牌（`zy_widget_tokens`）MUST 支持同一期限语义。

#### Scenario: 过期后读不到内容

- **WHEN** 一个设了期限的包在期限后被访问
- **THEN** 返回 410，明确说明已过期，响应体内不含任何包正文

#### Scenario: 撤回后立即失效且留痕

- **WHEN** 责任人在期限前撤回一个包
- **THEN** 该包立即 410，此前的查看记录仍在，撤回事件可审计

### Requirement: 对外分享只收已标记可外发的结论

包 MUST 带 `audience: internal|external`。`external` 包 MUST 只收录具备 `external_ok` 标记的页；
收录未标记页时 MUST 拒绝并点名缺哪个标记。`internal` 包 MUST NOT 受此限制。
已发出的 external 包所引页的标记被撤销后，再次打开 MUST 按撤销后状态处理并写审计事件，
MUST NOT 静默继续供外部阅读。

#### Scenario: 未标记页不能外发

- **WHEN** 把一段未标记 `external_ok` 的结论放进对外分享包
- **THEN** 拒绝创建并指出缺 `external_ok` 标记；同一段放进内部分享包则正常创建

#### Scenario: 撤标记后对外包停止供读

- **WHEN** 一段已标记可外发的结论后来被撤销标记，且已发出的对外包再次被打开
- **THEN** 拒绝返回正文，并留下一条标记撤销相关的审计记录

### Requirement: 分享全链只有一份只增不改的记录

创建、送达、查看、过期、撤回五类事件 MUST 落在同一份只追加的记录里，
MUST NOT 存在 UPDATE 或 DELETE 路径。全链 MUST 能按时间回放。审计记录缺失时，
任何「该分享已完成」的声明 MUST 判红。

#### Scenario: 全链可回放

- **WHEN** 一个包经历了创建、查看、撤回
- **THEN** 三类事件按时间排列且互不覆盖，记录只增不改

#### Scenario: 无记录即未发生

- **WHEN** 审计记录缺失
- **THEN** 声称某次分享已完成必须判红
