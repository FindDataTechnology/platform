## ADDED Requirements

### Requirement: 重启打断的执行 SHALL 落在回合表里（不只是任务记录）

载入时被改写为 `interrupted` 的执行（`running` 遗留 + `error="cell restarted during execution"`）SHALL 在引擎载入之后补落一条舰队回合结果事件，`status=interrupted`、`errorKind=cell_restart`，携带该记录的归属（`sourceTag → origin.fleet` 既有解析）、起止时刻与 `sessionId`。事件的 `startedAt` SHALL 取该轮真正开始过的时刻（记录的 `lastRun`，取不到退检测时刻），`endedAt` 取检测时刻。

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

#### Scenario: 写事件失败不阻断启动且会重试

- **WHEN** 补记事件时存储写入抛错
- **THEN** 启动 SHALL 继续（只告警），该记录 SHALL NOT 被打上「已记录」标记，下一次重启 SHALL 再次尝试
