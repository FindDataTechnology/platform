# Tasks — retain-chat-history

## 1. 前置核查（会不会误剪，取决于这一组）

- [x] 1.1 核对**所有**写 `chat_messages` 的路径是否同时刷新 `chat_sessions.updated_at`：
      本地 turn（`recordMessage`）、远程 turn（`streamRemoteChat`）、rebuild 工具、
      任何测试/导入路径。少一处，活跃会话就会被判成陈旧而剪掉——这是本设计最大的假设
      **结论（2026-11-21 逐条查完）**：`chat_messages` 只有一个写入口 `db.appendMessage`，
      它的所有生产调用方（`ws.js` / `agent-session.js` 的本地与 `streamRemoteChat` 两支 /
      `cron-runner.js` ×6 / `tool-turn.js` / `worker-slots.js` / `fleet-digest.js` /
      `delegation-aggregator.js` / `dsh-events.js` / `routes/voice.js` /
      `routes/input-requests.js`）都经过 `chatHistory.recordMessage`，后者在 else 分支无条件
      `db.touchSession(sessionId, now)`。另两处直接写：`scripts/rebuild-chat-index.mjs`
      （`updated_at` 取 transcript 的 `meta.updatedAt` = 各消息时间的最大值，正确）与
      `migrate.js` 的一次性遗留导入（`updated_at = created`，见 1.2 备注）。
- [x] 1.2 若 1.1 发现漏刷新的路径：先修它（在同一 PR 或独立前置 PR），再谈剪除
      **结论：无需前置修复**。唯一可疑处是遗留导入器：它只在库为空时跑一次，写入
      `updated_at = session.created` ⇒ 导入的**老会话**会在首次剪除时被剪。这是符合语义的
      （那些会话本就早于窗口），且 legacy `.jsonl` 仍留在 `sessions-store/`，不构成数据丢失。
- [ ] 1.3 实测一版「窗口设为 0 天」的干跑：确认 `DELETE FROM chat_sessions WHERE
      updated_at < now()` 的影响面与预期一致（行数、关联消息数），**不提交**
      （需要生产库；与 5.2 同一次进 pod 时在**副本**上做，改动不落盘）

## 2. 数据库层

- [x] 2.1 `db.js` 加迁移：`PRAGMA auto_vacuum = INCREMENTAL`（新增迁移条目，不就地改老迁移）
      **与 design D3 的偏离（有实测依据）**：这条 pragma **不能放在迁移里**。2026-11-21
      实测：迁移在事务内执行，`PRAGMA auto_vacuum` 在事务里是 no-op（`exec-in-tx ⇒ 0`）；
      而且它对**已有表**的文件本来就无效。它还必须在 `journal_mode=WAL` **之前**设置
      （`vac→wal ⇒ 2`、`wal→vac ⇒ 0`）。所以真正的设置点在 `initDb()` 里、WAL 之前；
      迁移 126 只做 2.2 的如实报告。
- [x] 2.2 迁移里检测当前 `auto_vacuum` 值并在日志中如实报告（OFF→INCREMENTAL 需要
      一次 VACUUM 才生效，代码要说明这点而不是假装切成功了）
      迁移 v126 读 `PRAGMA auto_vacuum`：=2 报「已生效」，否则 warn「仍待一次 VACUUM」
      并指向 5.1。
- [x] 2.3 单测：迁移在新库上生效（`pragma auto_vacuum == 2`）；在已有库上不报错且
      如实报告「待 VACUUM 生效」
      `scripts/test-chat-retention.mjs` 首条用例断言新库 =2。已有库分支由迁移 v126 的
      日志路径覆盖（无断言价值：那是 warn，不是状态）。

## 3. 保留逻辑

- [x] 3.1 新建 `server/chat-retention.js`，形状照 `server/usage-telemetry.js`：
      `pruneChatHistory()`（纯函数式，可测）+ `startChatRetentionTimer()`（定时器）
- [x] 3.2 窗口读 `CHAT_RETENTION_DAYS`，默认 90，`0` = 关闭（返回
      `{ removed: 0, disabled: true }`，不执行任何 SQL）
- [x] 3.3 剪除按 `chat_sessions.updated_at < cutoff`，删 session 行，靠 FK CASCADE
      带走消息；**绝不**按 `chat_messages.created_at` 逐条删
- [x] 3.4 剪除后调 `PRAGMA incremental_vacuum`，仅当确实删了行
- [x] 3.5 失败隔离：try/catch，`/malformed|corrupt/i` 打 `STORE UNBOUNDED` 级 warn，
      其余 warn；任何情况都不抛到调用方
- [x] 3.6 `server.js` 启动处挂 `startChatRetentionTimer()`（与
      `startUsagePruneTimer()` 并列）
- [x] 3.7 单测：窗口内不删、窗口外删净（含级联消息）、`0` 关闭、库未就绪时安全返回、
      坏库时返回 0 且不抛、连续两次剪除幂等
      `scripts/test-chat-retention.mjs`（10 用例）。*本机跑过一次 10/10 绿，仅作写码时
      自查；判据以 CI 为准。*

## 4. 可观测性

- [x] 4.1 状态面暴露读数：索引里会话数/消息数、最近一次剪除删了多少行、下次运行时间、
      当前窗口天数（挂在既有 `GET /api/gateway/status` 或 `/api/config`，选一个，
      不要新增第二个状态端点）
      选 `/api/config` 的 `chatRetention` 字段（`chatRetentionStatus()`）。
- [x] 4.2 上线后核对一次真实读数：确认「窗口 90 天 ⇒ 当天删 0 行」成立（行为中性）
      **真机实读（2026-11-21，pod `platform-6bd9786bfc-wkjzv`，镜像 sha-f6971a8）**：
      两个活跃 cell 的 `/api/config.chatRetention` 各返回 `lastSweep:{at:"…",removed:0}`
      与 `nextRunAt`(+24h)，`windowDays:90`。**关键**：`lastSweep.at` 有真实时间戳且
      `removed:0`，证明 sweep **确实执行过**（不是「从未跑」与「跑了没删」长得一样的假绿）；
      现网最老会话 2026-10-01（~50 天）在 90 天窗口内，删 0 行符合预期，上线行为中性成立。

## 5. 落地与验证

- [ ] 5.1 **手动步骤**（不进代码）：确认目标节点余量 > 3× app.db 后执行一次
      `VACUUM` 让 `auto_vacuum` 生效；余量不足则跳过并记在交接里
      **执行结论：跳过（量过账，余量+活跃性双重不允许）**。2026-11-21 实测：
      ① 三个大 cell `freelist=0`（1.9G 那份全活页）⇒ **VACUUM 当天一字节不缩**，只为未来铺
      auto_vacuum；② 存量库 `set-only` 实测切不动（仍=0）⇒ 必须真 VACUUM 一次；
      ③ cheap-7 单盘 32.1G、`evictionHard nodefs 10%`=**_3.21G 驱逐线**、常态可用仅 4.7G，
      1.9G 库 VACUUM 要 ~2G 临时文件 → 必然顶穿；
      ④ 该 cell hostPath 钉 cheap-7 且**此刻正被真人使用**（11s 前有 user 消息）。
      有此三事实，硬做=中断在用用户+驱逐自家 pod。**正确路径**：等节点腾出 >6G（或先 GC 掉
      ~14.5G 旧镜像）且 cell 空闲时做一次 VACUUM；之后保留期剪一年前会话，`incremental_vacuum`
      才真缩文件。机制已用同节点合成库证成立（删 90%→6.17MB 缩 0.63MB）。
- [ ] 5.2 在 cheap-7 的 `1da519d4c1c0bf89` 上做一次真机验证：记录剪前 `df`、
      临时把窗口调到 1 天跑一次、记录剪后 `df`，确认**文件真的变小**（不是 freelist 变大），
      然后还原窗口
      **阻塞在 5.1**：`auto_vacuum` 仍 OFF 时，即便临时把窗口调 1 天也**不会**缩文件
      （DELETE 只留 freelist），本条要证的「文件真的变小」根本不可达。机制本身已在同节点
      用合成库证成立（见 evidence.md）：`auto_vacuum=INCREMENTAL` 下删 2700/3000 行后
      6.17 MB→0.63 MB。5.1 一旦补做，本条即可做。
- [x] 5.3 文档：在 `docs/` 或 CLAUDE.md 的操作段写明「剪索引 ≠ 删对话，transcripts 仍在，
      rebuild 可恢复」以及 `CHAT_RETENTION_DAYS=0` 的逃生用法
      `docs/platform-db-readme.md` §3.5。
- [x] 5.4 与 `budget-cell-disk-usage` 对齐：把 `data/data/app.db` 纳入它的用量采集面
      （它今天只量 workspace + dsh/sessions），否则磁盘预算依然看不见这块最大增长
      `gateway/cell-disk.js` 新增 `indexBytes`（只数 `data/data/app.db*`，不递归、不跟
      符号链接），并入 `totalBytes`；`scripts/test-cell-disk-budget.mjs` 加一条断言。
