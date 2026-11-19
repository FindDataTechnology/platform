# Tasks — retain-chat-history

## 1. 前置核查（会不会误剪，取决于这一组）

- [ ] 1.1 核对**所有**写 `chat_messages` 的路径是否同时刷新 `chat_sessions.updated_at`：
      本地 turn（`recordMessage`）、远程 turn（`streamRemoteChat`）、rebuild 工具、
      任何测试/导入路径。少一处，活跃会话就会被判成陈旧而剪掉——这是本设计最大的假设
- [ ] 1.2 若 1.1 发现漏刷新的路径：先修它（在同一 PR 或独立前置 PR），再谈剪除
- [ ] 1.3 实测一版「窗口设为 0 天」的干跑：确认 `DELETE FROM chat_sessions WHERE
      updated_at < now()` 的影响面与预期一致（行数、关联消息数），**不提交**

## 2. 数据库层

- [ ] 2.1 `db.js` 加迁移：`PRAGMA auto_vacuum = INCREMENTAL`（新增迁移条目，不就地改老迁移）
- [ ] 2.2 迁移里检测当前 `auto_vacuum` 值并在日志中如实报告（OFF→INCREMENTAL 需要
      一次 VACUUM 才生效，代码要说明这点而不是假装切成功了）
- [ ] 2.3 单测：迁移在新库上生效（`pragma auto_vacuum == 2`）；在已有库上不报错且
      如实报告「待 VACUUM 生效」

## 3. 保留逻辑

- [ ] 3.1 新建 `server/chat-retention.js`，形状照 `server/usage-telemetry.js`：
      `pruneChatHistory()`（纯函数式，可测）+ `startChatRetentionTimer()`（定时器）
- [ ] 3.2 窗口读 `CHAT_RETENTION_DAYS`，默认 90，`0` = 关闭（返回
      `{ removed: 0, disabled: true }`，不执行任何 SQL）
- [ ] 3.3 剪除按 `chat_sessions.updated_at < cutoff`，删 session 行，靠 FK CASCADE
      带走消息；**绝不**按 `chat_messages.created_at` 逐条删
- [ ] 3.4 剪除后调 `PRAGMA incremental_vacuum`，仅当确实删了行
- [ ] 3.5 失败隔离：try/catch，`/malformed|corrupt/i` 打 `STORE UNBOUNDED` 级 warn，
      其余 warn；任何情况都不抛到调用方
- [ ] 3.6 `server.js` 启动处挂 `startChatRetentionTimer()`（与
      `startUsagePruneTimer()` 并列）
- [ ] 3.7 单测：窗口内不删、窗口外删净（含级联消息）、`0` 关闭、库未就绪时安全返回、
      坏库时返回 0 且不抛、连续两次剪除幂等

## 4. 可观测性

- [ ] 4.1 状态面暴露读数：索引里会话数/消息数、最近一次剪除删了多少行、下次运行时间、
      当前窗口天数（挂在既有 `GET /api/gateway/status` 或 `/api/config`，选一个，
      不要新增第二个状态端点）
- [ ] 4.2 上线后核对一次真实读数：确认「窗口 90 天 ⇒ 当天删 0 行」成立（行为中性）

## 5. 落地与验证

- [ ] 5.1 **手动步骤**（不进代码）：确认目标节点余量 > 3× app.db 后执行一次
      `VACUUM` 让 `auto_vacuum` 生效；余量不足则跳过并记在交接里
- [ ] 5.2 在 cheap-7 的 `1da519d4c1c0bf89` 上做一次真机验证：记录剪前 `df`、
      临时把窗口调到 1 天跑一次、记录剪后 `df`，确认**文件真的变小**（不是 freelist 变大），
      然后还原窗口
- [ ] 5.3 文档：在 `docs/` 或 CLAUDE.md 的操作段写明「剪索引 ≠ 删对话，transcripts 仍在，
      rebuild 可恢复」以及 `CHAT_RETENTION_DAYS=0` 的逃生用法
- [ ] 5.4 与 `budget-cell-disk-usage` 对齐：把 `data/data/app.db` 纳入它的用量采集面
      （它今天只量 workspace + dsh/sessions），否则磁盘预算依然看不见这块最大增长
