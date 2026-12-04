# Proposal

## Why

保留策略清扫（`server/chat-retention.js` 的 `pruneByPolicy`）只删索引行：
`applyPrune` 删掉 `chat_sessions`（消息随 FK 级联），并返回了本次该删的 cron
transcripts（`server/custody-retention.js:180`），但 `pruneByPolicy` 拿到
`result.transcripts` 后**没有删除任何转录目录**（`chat-retention.js:43-53`），
只有手动 `POST /api/custody/retention/apply` 带 `includeTranscripts:true` 才删
（`server/routes/custody.js` 的 apply 分支）。

后果两条都成立：

1. **磁盘不降**：被策略判死的会话，其 `dsh/sessions/<scope>/<id>/session.jsonl.zstd`
   原样留在盘上（实测 transcript 目录是 cell 上最大的可回收项之一）。
2. **可重建复活**：transcripts 是 store of record，索引是投影；
   `scripts/rebuild-chat-index.mjs` 会把这些会话原样建回索引——策略等于没执行。

## What Changes

- 策略清扫在 `applyPrune` 之后调用 `removeTranscriptDirs(result.transcripts)`，
  删除与本次被剪会话对应的转录目录（仍是既有策略已声明的 cron 范围）。
- 删除逻辑集中到 `server/custody-retention.js` 的 `removeTranscriptDirs`，
  手动 apply 与定时清扫共用同一实现（不再两份拷贝）。
- 删除失败（单个目录 EBUSY 等）不阻断其余目录，也不让清扫抛错；返回删除数供观测。

## Impact

- 能力：`customer-data-custody` 的 P2 保留策略执行面；`chat-history` 的转录生命周期。
- 文件：`server/chat-retention.js`（清扫调用）、`server/custody-retention.js`
  （共享删除函数）、`server/routes/custody.js`（复用之）。
- 风险：中——会真正删除磁盘文件。但这是**策略已授权的删除**（策略窗口 + 审计），
  手动 apply 一直如此；本改动只是让定时执行与手动执行一致。数据库行本就已删。
- 负例：会话在窗口内 → 行与转录都不动；转录目录缺失 → 计数为 0、不抛错。

## Evidence (before)

红树证据来自代码而不是猜测：`pruneByPolicy` 的返回是
`{ removed: result.sessions, transcripts: result.transcripts }`，全文件没有任何
`rm`/`unlink`；而 `apply` 路由显式提供 `includeTranscripts` 才删。新增单测
「policy sweep removes the pruned cron transcripts, not the surviving ones」
在改动前会看到旧会话转录目录仍在。
