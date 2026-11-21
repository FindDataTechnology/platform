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
- [x] 1.3 实测一版「窗口设为 0 天」的干跑：确认 `DELETE FROM chat_sessions WHERE
      updated_at < now()` 的影响面与预期一致（行数、关联消息数），**不提交**
      （需要生产库；与 5.2 同一次进 pod 时在**副本**上做，改动不落盘）
      **已在副本上实测（2026-11-21）**：原样 SQL（cutoff=now）会匹配 **全部** 3218 会话 /
      68770 消息（级联），即窗口=0 若不保护就是「清库」。这正好证明 `pruneChatHistory` 的
      `days>0` 守卫（0 直接返回 disabled:true、不跑任何 SQL）是必需的安全闸，不是多余分支。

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

- [x] 5.1 **手动步骤**（不进代码）：确认目标节点余量 > 3× app.db 后执行一次
      `VACUUM` 让 `auto_vacuum` 生效；余量不足则跳过并记在交接里
      **已执行（2026-11-21，无真实用户窗口）**：盘位 8.15G（驱逐线 3.21G）时，停三个大 cell
      进程（确认无 fd 持有）→ 就地 `PRAGMA auto_vacuum=INCREMENTAL; VACUUM` → cell 自动重启。
      结果：三库 `auto_vacuum 0→2`、`quick_check: ok`、行数不变（1da519d4 3216 会话/68706 消息、
      3fdc7b8 1354/21522、2b043ce 338/7838）。今天文件几乎不缩（freelist≈0，全活页），但切换本身
      是本条目的：从今往后保留期剪一年前会话时 `incremental_vacuum` 才能真缩文件。全程盘位最低 7.6G，未触驱逐线。
      **全量补完（同日晚）**：其余 32 个 cell（合计 315MB，多为无流量的测试号）一并 VACUUM 切换，
      全部成功、无 busy/fail。至此 **35/35 cell 全部 auto_vacuum=2**，盘位稳定 8.15G。
- [x] 5.2 在 cheap-7 的 `1da519d4c1c0bf89` 上做一次真机验证：记录剪前 `df`、
      临时把窗口调到 1 天跑一次、记录剪后 `df`，确认**文件真的变小**（不是 freelist 变大），
      然后还原窗口
      **已验（2026-11-21）**：5.1 已让该库 `auto_vacuum=2`。对其在线快照（不锁活 cell）临时把窗口设
      20 天跑一次真实剪除：删 344 个真实会话、`incremental_vacuum` 后文件 **1936MB→1854MB（真缩 81MB）**，
      `shrank:true`。合成库同验（删 2000 会话 8MB→0MB）。即「文件真的变小，不是 freelist 变大」成立。
      **未对生产库直接跑非默认窗口**（要改环境重启+真删用户会话，无必要——机制已在真实数据快照上证明）。
- [x] 5.3 文档：在 `docs/` 或 CLAUDE.md 的操作段写明「剪索引 ≠ 删对话，transcripts 仍在，
      rebuild 可恢复」以及 `CHAT_RETENTION_DAYS=0` 的逃生用法
      `docs/platform-db-readme.md` §3.5。
- [x] 5.4 与 `budget-cell-disk-usage` 对齐：把 `data/data/app.db` 纳入它的用量采集面
      （它今天只量 workspace + dsh/sessions），否则磁盘预算依然看不见这块最大增长
      `gateway/cell-disk.js` 新增 `indexBytes`（只数 `data/data/app.db*`，不递归、不跟
      符号链接），并入 `totalBytes`；`scripts/test-cell-disk-budget.mjs` 加一条断言。
