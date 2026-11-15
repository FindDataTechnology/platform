## ADDED Requirements

### Requirement: 重启打断的执行 SHALL 落在回合表里（不只是任务记录）

载入时被改写为 `interrupted` 的执行（`running` 遗留 + `error="cell restarted during execution"`）SHALL 在引擎载入之后补落一条舰队回合结果事件，`status=interrupted`、`errorKind=cell_restart`，携带该记录的归属（`sourceTag → origin.fleet` 既有解析）、起止时刻与 `sessionId`。事件的 `startedAt` SHALL 取该轮真正开始过的时刻（记录的 `lastRun`，取不到退检测时刻）；`endedAt` 对本次载入改写的记录取检测时刻，对历史遗留记录（见下）SHALL 取其 `startedAt`（零时长——结束时刻不可考，而回合表 `ended_at` 列 NOT NULL，库内既有 interrupted 行即此惯例）。

理由：所有以回合表为数据源的读面（驾驶舱、健康聚合、presence 派生）都只看见过「跑完的回合」。打断路径不写行时，一次 cell 滚动 × 日频岗位 = **丢一整天，且事后无从查证**（`lastRun` 只保留最新一次）。2026-11-15 实测：877 个作业里 103 个处于该状态，其中 102 个未暂停。

同一条记录 SHALL 只落一次（落盘标记），此后重启不得重复追加。

无舰队归属的普通定时任务 SHALL NOT 产出事件（沿用非舰队回合不产事件的既有规则）。

事件写入失败 SHALL NOT 阻断启动，亦 SHALL NOT 打上「已记录」标记——下一次重启 SHALL 重试。

#### Scenario: 重启把在跑的记录改成 interrupted

- **WHEN** 存储里存在一条 `state="running"` 的任务记录，且本次载入把它改写为 `interrupted`
- **THEN** 载入完成后，回合表里 SHALL 出现且仅出现一条该岗位的 `status=interrupted`、`errorKind=cell_restart` 事件，其 `startedAt` 不晚于 `endedAt`，且带该记录的 `sessionId`（若记录里有）

#### Scenario: 同一条记录不会被重复记账

- **WHEN** 同一进程再次执行开机 sweep，或进程重启后再次载入同一批记录
- **THEN** 回合表 SHALL NOT 新增事件（该记录已带「已记录」标记）

#### Scenario: 无舰队归属的定时任务不产出回合

- **WHEN** 被打断的记录只有 `preset`、没有 `sourceTag`/`origin.fleet`
- **THEN** 回合表 SHALL NOT 新增事件，且该记录 SHALL 不因此被判失败

#### Scenario: 历史遗留的 interrupted 记录在首个能看见它们的启动被补记

- **WHEN** 存储里存在一条早已持久化为 `state="interrupted"`、但没有任何 `interruptedAt` 戳的记录（它出自本修复上线之前的重启，载入改写不会对它触发）
- **THEN** 开机 sweep SHALL 对它照常补记一行 `status=interrupted` 事件，`startedAt` 取该轮 `lastRun`（日聚合按 `started_at` 分桶 ⇒ 落回真实丢失的那一天，不堆到今天），并补盖检测戳与「已记录」标记，此后重启不得重复补记

#### Scenario: 同一轮已被其他打断路径记过的记录不双记

- **WHEN** 该轮在回合表里已存在一条该成员的 `status=interrupted` 行（例如槽位认领路径对同一轮写过的行，`started_at` 落在 `startedAt` 容差窗内）
- **THEN** sweep SHALL NOT 再追加事件，但 SHALL 照常打上「已记录」标记（否则每次重启都重查一遍），并以独立计数点名「对账跳过」——不与「落行成功」混计

#### Scenario: 写事件失败不阻断启动且会重试

- **WHEN** 补记事件时存储写入抛错
- **THEN** 启动 SHALL 继续（只告警），该记录 SHALL NOT 被打上「已记录」标记，下一次重启 SHALL 再次尝试
