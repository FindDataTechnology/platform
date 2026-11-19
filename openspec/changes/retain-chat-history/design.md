# Design — retain-chat-history

## Context

现状与约束（动机见 proposal.md）：

- `db.js` 的 `openProjectDb` 只设 `journal_mode=WAL` 与 `foreign_keys=ON`，
  **没有 `auto_vacuum`**（实测 `PRAGMA auto_vacuum` 得 0 = OFF）。这意味着纯 DELETE
  只把页记进 freelist，`app.db` 文件永不缩小。
- 同一文件里已有 `pack_usage_events` 的保留实现（`server/usage-telemetry.js`）：
  180 天窗口、24h 循环定时器、`unref()`、失败只 warn。隔壁 `trace.db`
  （`server/trace.js`）是更细的版本：`auto_vacuum=INCREMENTAL` +
  `incremental_vacuum` + 损坏时自报 `STORE CORRUPT`。
- `chat_messages.session_id` 有 `REFERENCES chat_sessions(id) ON DELETE CASCADE`，
  且 `foreign_keys=ON` 已开 —— 删 session 行会自动带走其消息，不需要手工删两张表。
- `chat-history` spec 已把索引定义为**可重建投影**，并已有 rebuild 工具
  （transcripts → index，upsert by session id，幂等，默认 dry-run）。
- cell 进程是长期驻留的（`CELL_IDLE_REAP_SECS` 默认 0 = 不回收），所以
  「开机剪一次」在这里等于「永不剪」——与 2026-10-10 trace 库长到 8GB 一模一样的
  失效模式。

## Goals / Non-Goals

**Goals：**

- 索引有界，且**剪掉的字节真的回到文件系统**（验证方式是 `app.db` 文件变小，
  不是 freelist 变大）。
- 规则对运维可见：剪了多少、下次何时、窗口多大。
- 剪除失败绝不影响聊天。

**Non-Goals：**

- 不删除、不压缩 dsh transcripts（用户对话的 store of record）。
- 不实现「按用户配额/分租户差异化窗口」——一个 cell 一个进程，一个窗口足够。
- 不做在线归档到别处（RustFS 等）；rebuild 工具已经从 transcripts 恢复索引，
  额外再存一份索引归档是重复。
- 不改 `budget-cell-disk-usage` 的采集面。

## Decisions

### D1：剪索引，不碰 transcripts

**选择**：保留窗口作用于 `chat_sessions`（级联带走 `chat_messages`），
transcripts 完全不碰。

**理由**：spec 已把 transcripts 定为 store of record，索引是可重建投影。
剪索引因此是**可逆**的（rebuild 工具能重建），而删 transcripts 是不可逆的。
这让「有界」这件事的风险从「删用户数据」降到「下次重建多花几分钟」。

**备选**：把 transcripts 一起按窗口删 —— 拒绝。那才是真删对话，
且没有任何恢复路径；对「工作台」这类产品是不可接受的。

### D2：窗口按 session 的 `updated_at` 算，不按单条消息时间

**选择**：`DELETE FROM chat_sessions WHERE updated_at < cutoff`，靠 FK CASCADE
带走消息。

**理由**：用户可能翻出一年前的会话继续聊——那条会话的 `updated_at` 会被刷新，
它就该留下。按消息时间删会把「老会话的新回复」剪掉，留下半截对话，比不剪更糟。

**备选**：按 `chat_messages.created_at` 逐条删 —— 拒绝，会切断会话内部连续性。

### D3：`auto_vacuum=INCREMENTAL` + 剪后 `incremental_vacuum`

**选择**：在迁移里把 `app.db` 切到 `auto_vacuum=INCREMENTAL`
（`PRAGMA auto_vacuum` 写 + 一次 `VACUUM` 才生效），剪除后调
`incremental_vacuum`。

**理由**：这是 `trace.js` 用血换来的配方，注释里写得很清楚：
「with auto_vacuum=OFF the file only ever grew, which is how the 8GB store
happened」。`INCREMENTAL` 而不是 `FULL`，是因为 `FULL` 每次提交都搬页，
对写路径有持续成本；`INCREMENTAL` 让回收点由我们控制。

**备选 A**：剪后直接 `VACUUM`（全量重建）。这会重写整个 1.7 GiB 文件，
期间持锁、盘上还要一份临时副本——在只剩 6 GiB 的节点上等于自找 DiskPressure。
拒绝。

**备选 B**：不动 `auto_vacuum`，靠 `VACUUM` 定期整库压缩。同上，且不能按需增量回收。

**代价**：`auto_vacuum` 只对**新建或立即 VACUUM 的**库生效，所以这是一次性的
VACUUM（迁移时跑一次，1.7 GiB 文件约需几十秒 + 临时盘空间）。上线时机要避开高峰，
且要先确认节点余量。

### D4：循环定时器，间隔 24h，`unref()`

**选择**：照 `usage-telemetry.js`：`setInterval(24h)` + `timer.unref?.()`。

**理由**：`unref` 让定时器不阻止进程退出（否则测试与关停会挂住）。
24h 与既有两条保留线一致，便于运维建立单一心智模型。

**备选**：每小时跑 —— 收益仅是「早一天腾地方」，成本是每天 24 次可能的大事务。
拒绝。

### D5：用 `CHAT_RETENTION_DAYS`，默认 90，`0` = 关闭

**选择**：默认 90 天。

**理由**：实测该 cell 的会话跨 2026-10-01 → 今天（约 50 天），90 天窗口今天
**一行都不会剪**——这意味着上线本身是行为中性的，不会有人突然发现历史消失。
真正开始生效要等到窗口滑过去。同时 `0` 提供「保留全部」的逃生口，给不接受的
租户用。

**备选**：默认 30 天 —— 太激进，会在上线当天就剪掉 10 月的一半会话。

### D6：失败隔离与「坏库自报」

**选择**：剪除包在 try/catch，`/malformed|corrupt/i` 时打 `STORE UNBOUNDED`
级别的 warn（照 `trace.js` 的 `STORE CORRUPT` 形状），普通错误只 warn。

**理由**：trace 那次事故的核心教训是「库坏了 8 天，只有一行被埋的 warn」。
区分「剪不动因为库坏了」与「剪不动因为别的」，让可观测性失效这件事自己浮出来。

## Risks / Trade-offs

- **[上线时 VACUUM 1.7 GiB 文件可能压垮只剩 6 GiB 的节点]** → 迁移分两步：
  先加 `auto_vacuum` 的 pragma（不 VACUUM），把整库 VACUUM 作为**独立的手动步骤**
  并先查余量；没余量就跳过，`auto_vacuum` 在下次自然 vacuum 时生效。
- **[剪除后用户在历史列表里找不到老会话]** → spec 已定「可重建」；状态面显示
  「索引里 N 个会话，窗口 90 天」，并且 rebuild 工具已存在。文档需明说这一点。
- **[`updated_at` 在某些写入路径没被刷新，导致活跃会话被误判为陈旧]** → 落地前
  必须先核对所有写 `chat_messages` 的路径是否同时更新 `chat_sessions.updated_at`；
  这是本设计最大的假设，列为任务里的前置核查项。
- **[auto_vacuum 切换在已有 WAL 上失败]** → 迁移要幂等且可回滚；失败则保持 OFF、
  只做 DELETE（有界但不缩文件），并在状态面标注「未回收」。

## Migration Plan

1. 迁移加 `PRAGMA auto_vacuum = INCREMENTAL`（对已存在库无效，需配合 VACUUM）。
2. 独立手动步骤：确认节点余量 > 3× db 大小后执行一次 `VACUUM`。
3. 启用定时器（默认窗口 90 天 ⇒ 当天不剪任何行，行为中性）。
4. 回滚：`CHAT_RETENTION_DAYS=0` 立即停止剪除；索引已剪的行可经 rebuild 工具恢复。

## Open Questions

- 剪除是否需要一条「干跑」日志（报告将剪多少）在正式剪之前？倾向于**不要**——
  多一个开关就多一条没人看的路径；状态面的计数已足够。
