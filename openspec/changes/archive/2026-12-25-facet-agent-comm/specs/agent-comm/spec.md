# agent-comm delta

## Purpose

Facet 的 agent 通讯机制：用**一份信封 + 一组地址 + 多种形式 + 明确义务**，让任意 Facet agent 能把消息发给另一个 agent / 岗位 / 团队 / 人，并让收件方有办法认领、答复、闭环；它是机制（有状态、有期限、有去处），不是又一个无人读的台账。

## ADDED Requirements

### Requirement: 所有消息共用一份信封与一张表

每条 agent 消息 MUST 是 `facet-agent-message/v0` 信封：`id`、`threadId`、`replyTo`、`from`、`to`、`form`、`title`、`body`、`refs[]`、`dedupeKey`、`priority`、`state`、`createdAt`、`updatedAt`、`dueAt`、`occurrences`、`lastSeenAt` 与状态时间戳（`ackedAt/answeredAt/resolvedAt/expiredAt` 及操作者）。所有形式 MUST 共用同一张 `agent_messages` 表（PG `facet` 库优先，未设 PG 目标时回退本地 SQLite），MUST NOT 为某一种形式另建一张表或另一种信封。

#### Scenario: 一道信封装下四种形式

- **WHEN** 分别创建 `notice`、`request`、`ask`、`delegate` 四条消息
- **THEN** 四条的字段集合一致，只有 `form`/`obligation`/默认期限/默认优先级不同；落库后同表可查

#### Scenario: 缺字段被拒

- **WHEN** `createEnvelope` 收到缺 `title` 或未知 `form` 或非法地址
- **THEN** 抛 `AgentMessageError`（带 code），不产生消息、不静默丢弃

### Requirement: 地址按身份寻址，不写短命 session/task id

地址 MUST 形如 `<kind>:<id>`，`kind ∈ {user, agent, role, team, topic}`；`id` 非空、无空白、≤120 字符。任务/change/sha/路径 MUST 放进 `refs[]`，MUST NOT 作为地址。无法解析的地址 MUST 被拒绝并给出错误，MUST NOT 静默丢弃或改投。

#### Scenario: 岗位与主题地址合法

- **WHEN** 解析 `role:tide-steward`、`user:owner`、`topic:tide.blockers`
- **THEN** 均得到 `{kind, id}`，`formatAddress` 往返一致

#### Scenario: 非法地址被拒

- **WHEN** 地址是 `session:abc`（未知 kind）或 `role:`（空 id）或 `role:has space`
- **THEN** `parseAddress` 抛 `AgentMessageError`，code 为 `invalid_address_kind` 或 `invalid_address_id`

### Requirement: 七种形式各有 obligation 与默认期限

`MESSAGE_FORMS` MUST 定义：`notice`（none）、`topic`（none）、`alert`（ack，30m，high）、`request`（ack，24h）、`ask`（reply，1h）、`handoff`（ack，4h）、`delegate`（result，4h）。每条消息的 `dueAt` 缺省为 `createdAt + form.defaultDueMs`（none 形式为 null）；`obligationOf(msg, now)` MUST 返回 `{owed, kind, dueAt, overdue, overdueMs}` 且终态（resolved/expired）不 owed。

#### Scenario: request 默认 24 小时到期

- **WHEN** 在 `now=1000` 创建一条 `form=request` 的消息且未给 `dueAt`
- **THEN** `dueAt = 1000 + 86400000`；`obligationOf(msg, 1000)` 的 `owed=true, overdue=false`；`obligationOf(msg, dueAt+1)` 的 `overdue=true`

#### Scenario: notice 不欠任何义务

- **WHEN** 创建 `form=notice` 的消息（即使 now 很晚）
- **THEN** `obligationOf` 返回 `owed=false, overdue=false`，`dueAt=null`

#### Scenario: ask 被 reply 后不再 owed

- **WHEN** 一条 `ask` 经 `transition(msg, "answered")` 后求 `obligationOf`
- **THEN** `owed=false`

### Requirement: 状态机只允许合法转移

状态 MUST 为 `open | acked | answered | resolved | expired` 之一；合法转移仅：`open→acked|answered|resolved|expired`、`acked→resolved|expired`、`answered→resolved`、`resolved|expired→open`（reopen，`reopenCount` 加一）。非法转移 MUST 抛 `AgentMessageError(code=illegal_transition)` 且不改存储。

#### Scenario: 重复 resolve 被拒

- **WHEN** 对已 `resolved` 的消息再 `transition(..., "resolved")`
- **THEN** 抛 `illegal_transition`

#### Scenario: 终态 reopen

- **WHEN** 对 `resolved` 的消息 `transition(..., "open")`
- **THEN** `state="open"`、`reopenCount` 加一、`resolvedAt=null`

### Requirement: 去重聚合不刷屏

带 `dedupeKey` 的消息 MUST 在存在**未 resolved** 同键行时只累加：`occurrences += 1`、`lastSeenAt/updatedAt = now`，返回 `{created:false, merged:true, message}`，MUST NOT 新增第二行；`dedupeFingerprint(text)` MUST 对大小写、sha、数字、空白不敏感。已 `resolved` 的同键行不占唯一键，同一问题再现 MUST 新开一行。

#### Scenario: 同一卡点报 3 次只有 1 行

- **WHEN** 用同一个 `dedupeKey` 连续 `insert` 三次
- **THEN** 表里 1 行、`occurrences=3`；前两次返回 `merged:true`，第一次 `created:true`

#### Scenario: resolved 后再现新开行

- **WHEN** 原行 `resolve` 后用同 `dedupeKey` 再 `insert`
- **THEN** 新建一行（`created:true`），旧行保持 `resolved`

### Requirement: CLI 与 `facet msg` 提供收发与闭环

系统 SHALL 提供 `facet msg send|inbox|list|ack|reply|resolve|scan`（`scripts/agent-msg.mjs` 导出 `msgMain`；`facet/cli/facet.js` 早期拦截 `rawArgs[0] === "msg"` 并在目录表登记 `msg`）。`send` MUST 校验信封并走 `store.insert`；`ack/reply/resolve` MUST 经状态机改状态并写 `by` 与时间；`reply` MUST 在同一 `threadId` 建 `replyTo=父 id` 的回复并把 `ask` 父消息置 `answered`；`scan` MUST 列出 `overdue` 条目。输出 MUST 是单行 JSON；用法错误 exit 2，执行失败 exit 1。

#### Scenario: send → inbox → ack → resolve 全链

- **WHEN** 依次执行 `send --form request --to role:tide-steward ...`、`inbox --to role:tide-steward`、`ack <id> --by role:tide-steward`、`resolve <id> --by role:tide-steward --note done`
- **THEN** 每步输出 `ok:true`；`inbox` 能看到该条；最终 `state="resolved"`、`resolvedBy="role:tide-steward"`

#### Scenario: ask 的 reply 闭环

- **WHEN** 对一条 `ask` 执行 `reply <id> --from role:tide-steward --body "..."`，随后 `inbox --to <原发件人>`
- **THEN** 新增一条 `replyTo=<id>` 且同 `threadId` 的回复消息；父消息 `state="answered"`；原发件人收件箱里能看到回复

#### Scenario: 地址非法 exit 2

- **WHEN** `send` 的 `--to` 是 `bogus:x`
- **THEN** 进程 exit 2，stderr 是带 code 的 JSON 错误

### Requirement: 回合边界投递不改无未读时的字节

`tide-run-backlog.mjs` 的 `promptForSpec` SHALL 在返回前为该卡岗位追加未读收件箱段（`renderRoleInboxPrompt(role)`）：无已配置 PG 目标、无未结消息、或 `TIDE_AGENT_INBOX=0` 时 MUST 返回空串（原 prompt 字节等价）；有未结消息时追加 `## 未读收件箱` 段（≤8 条，含 `[form/priority/state]`、id、from、title、refs），且 MUST 去掉换行/控制符、不把消息正文当指令。读取失败 MUST 静默跳过（不阻断派发）。

#### Scenario: 无消息时零变化

- **WHEN** 岗位 `role:tide-steward` 没有未结消息
- **THEN** `renderRoleInboxPrompt("tide-steward")` 返回 `""`，prompt 与旧版逐字节一致

#### Scenario: 有未结 request 时注入摘要

- **WHEN** `role:tide-steward` 有一条 `open` 的 `request`（标题含换行）
- **THEN** 返回段含 `## 未读收件箱`、`[request/normal/open]`、消息 id 与标题（换行被压成空格），且不含消息正文全文

### Requirement: 值守输入携带收件箱摘要

`scripts/steward-duty-run.mjs` 的 tide-watch 输入 SHALL 带 `agentInbox`：`{ok, backend?, role:"tide-steward", open, overdue, top[]}`，其中 `top` ≤6 条，含 `id/form/priority/state/title/occurrences/overdue`；无 PG 目标时为 `{ok:true, skipped:"no_pg_target"}`；读取失败为 `{ok:false, error}` 且不使值守失败。

#### Scenario: 有未结请求时摘要可见

- **WHEN** `collectStewardInbox` 读到一个 `open` 的 request 与其 overdue 状态
- **THEN** 返回 `open>=1`、`top[0].id` 为该消息 id、`top[0].overdue` 正确

### Requirement: Tide 空转最后发言的卡点进入 steward 收件箱

`lib/tide-blocker-extract.js::extractBlockers(text)` MUST 从 `task.settled` 最后发言里确定性地抽出带信号词的句子（≤6 条、每条 ≤200 字符、按 fingerprint 去重、标注 `category`∈`ledger|ci|verification|worktree|whitelist|env|general`），不得调用 LLM。`scripts/tide-blocker-scan.mjs` MUST 把候选项以 `form=request`、`from=role:tide-worker`、`to=role:tide-steward`、`dedupeKey=tide-blocker:<category>:<fingerprint>`、`refs=[task:…, change:…]` 写入存储；重复扫描同一 text MUST 只累加 `occurrences`；`--dry-run` MUST 不写库。

#### Scenario: 抽到 PG/sqlite 影子卡点

- **WHEN** text 含「按卡给的命令 `--db ~/.facet/tide.db` 跑结果是 ok:false……那是 12-19 的旧 sqlite 影子副本。真实台账在 PG……」
- **THEN** `extractBlockers` 至少返回一条 `category="ledger"` 的候选，fingerprint 稳定（同文本两次一致）

#### Scenario: 两次扫描去重聚合

- **WHEN** 以同一 fixture 连续跑两次 `tide-blocker-scan.mjs --from-json <fixture> --store <tmp.db> --json`
- **THEN** 第一次 `created>0, merged=0`，第二次 `created=0, merged=created`；存储里同一 `dedupeKey` 只有 1 行且 `occurrences=2`

#### Scenario: dry-run 不写库

- **WHEN** 跑 `tide-blocker-scan.mjs --dry-run --from-json <fixture>`
- **THEN** 输出 `created`/`merged` 均为 0（或有 `wouldCreate`），存储文件不被创建/不新增行