# 给 chat_messages 加保留期，让 app.db 不再只增不减

## Why

**2026-11-19 实测**：`chat_messages` 是全代码库**唯一**没有任何保留策略的增长表。
同库的 `pack_usage_events` 有 180 天窗口（`server/usage-telemetry.js`），隔壁
`trace.db` 的 `trace_events` 有 7 天窗口（`server/trace.js`）——两者都带
「DELETE + incremental_vacuum」，且都写明了为什么必须**循环**剪而不是开机剪一次
（2026-10-10 trace 库长到 8GB 的教训）。`chat_messages` 一条都没有。

实测规模（cheap-7 上最大的那个 cell）：

| 项 | 体量 | 性质 |
|---|---|---|
| `data/data/app.db` | **1.7 GiB** | 其中 `chat_messages` **1.31 GiB**（61,089 行） |
| 其中 assistant 行的 `blocks` | **1.30 GiB** | 单条最大 0.5 MiB（工具调用块） |
| `dsh/sessions`（transcripts） | 951 MiB | 7,149 个 `.jsonl.zstd`，2026-10-02 起 |

`chat_messages` 与 transcripts 的**比例是 1.31 GiB 对 951 MiB**——索引比它所索引的
原始数据还大，因为 `blocks` 存的是未压缩 JSON。同一个 cell 上另有两份同等规模的
副本（2.2 GiB / 1.3 GiB），全舰队同理增长。

直接后果：宿主节点 30 GiB 盘被推到 80%，而 `image-gc` 明确报
「image reclaim cannot save this node」。这不是镜像问题，是**数据库没有边界**。

**为什么现在做**：`chat-history` 的 spec 已经把 `chat_messages` 定义为
**可重建的投影**（transcripts 才是 store of record，且已有 rebuild 工具）。既然
投影能重建，就没有理由让它的保留期等于「永远」。

## What Changes

- `chat_messages` 与 `chat_sessions` SHALL 有**保留窗口**：超出窗口的会话从索引中剪除，
  原始对话仍完整留在 dsh transcripts 里，需要时可经既有 rebuild 工具重建索引。
- 剪除 SHALL 走**循环定时器**（不是开机一次），且 SHALL 把释放的页还给文件系统
  ——`app.db` 今天没有 `auto_vacuum`，纯 DELETE 只是把空间记进 freelist、文件不缩。
- 保留窗口 SHALL 可配置且**默认保守**（默认 90 天；可设 0 关闭以保留全部）。
- 剪除 SHALL NOT 触碰 transcripts、workspace、`pack_usage_events` 或任何其它表。
- 状态面 SHALL 暴露「索引里有多少会话/消息、剪掉了多少、下一次何时跑」，让规则可见，
  而不是让数据在某天悄悄消失。
- 剪除 SHALL 失败隔离：失败只记一行 warn，绝不阻断聊天回合（照 `trace.js` 纪律）。

## Capabilities

### New Capabilities

（无——这是对既有 `chat-history` 能力的约束收紧，不是新能力。）

### Modified Capabilities

- `chat-history`: 现有「Chat sessions are mirrored to the project database」要求
  「SQLite mirror 与运行时同步」，但没有说这份镜像的**保留期**。本次为该能力**新增**
  一条要求（保留窗口 + 可重建语义 + 可见性），不改动既有镜像与投影语义。

## Impact

- 代码：`db.js`（迁移加 `auto_vacuum`）、新建 `server/chat-retention.js`（照
  `server/usage-telemetry.js` 的形状）、`server.js` 启动处挂定时器、
  `GET /api/config` 或状态面加读数。
- 数据：`app.db` 会在首次剪除 + vacuum 后缩小（实测该 cell 上限约 1.0 GiB 可回收，
  取决于窗口大小）。
- **不可逆性**：索引里被剪的会话行不再出现在 `/api/chat-history/sessions` 列表；
  transcripts 仍在，rebuild 工具能重建。这是本设计刻意选择的语义——**剪索引不是
  删对话**。
- 不改变：transcripts、workspace、RAG 文档、pack 用量、trace、任何工具面契约。
- 与 `budget-cell-disk-usage` 的关系：那个 change 只量 `workspace` + `dsh/sessions`，
  **完全没覆盖 `data/data/app.db`**——而后者才是今天最大的单项。两个 change 互补，
  不重复。
