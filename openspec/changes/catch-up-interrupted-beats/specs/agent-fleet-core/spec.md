## ADDED Requirements

### Requirement: 被打断的低频回合 SHALL 获得一次补跑机会

`state="interrupted"`（cell 重启打断了执行）且未暂停的记录，若其排期为**低频**
（相邻节拍间隔 ≥ 6 小时），且该轮仍落在既有的补跑容差窗口内，SHALL 在开机调度 pass 中
进一次补跑队列；补跑 SHALL 走既有补跑通道（`catchUpPending` 标记 + 【补跑】前缀 + 串行链），
因而与停机漏轮享受同一套预算软停、证据与可分辨性，SHALL NOT 另建一条投递路径。

理由：打断与停机是同一类事件，差别只在「轮次开始了」还是「没开始」。`countMissedOccurrences`
从 `lastRun` 往后数网格点 ⇒ 被打断那一轮被算作已执行，于是「补一条回合行」修好了可见性，
而「丢一整天」仍然存在（2026-11-15 实测：日频岗一次重启丢一天）。

小时级与分钟级记录 SHALL NOT 补跑——下一格很快就到，补跑只会连成串并占满串行槽位。

同一轮 SHALL 至多补跑一次（独立的「已补跑」标记），补跑本身再被打断不得再次入队。

补跑 SHALL 默认关闭，由 `PLATFORM_CRON_INTERRUPT_CATCHUP=1` 打开：它会触发真实回合
（预算、报告、送达），而「过时结论能否冒充当前」是产品判断，不是平台默认值。

#### Scenario: 日频岗被打断后补跑一次

- **WHEN** 一条 `30 9 * * 1-5` 的岗位在载入时 `state="interrupted"`、未暂停，且该轮距现在仍在容差窗口内
- **THEN** 开机后 SHALL 恰好入队一次补跑，该轮的回合与报告 SHALL 带【补跑】标记，且 SHALL NOT 被读作「09:00 那轮正常跑过」

#### Scenario: 小时级任务不被补跑

- **WHEN** 一条 `*/15 * * * *` 或 `17 * * * *` 的记录被打断
- **THEN** 它 SHALL NOT 进补跑队列（下一格由既有排期覆盖）

#### Scenario: 超出容差窗口的历史打断不补

- **WHEN** 一条被打断的记录其轮次已早于补跑容差窗口（例如几天前）
- **THEN** 它 SHALL NOT 进补跑队列；`missed` 计数与告警按既有口径处理

#### Scenario: 同一轮不重复补跑

- **WHEN** 一次补跑本身又被重启打断
- **THEN** 该轮 SHALL NOT 再次入队（已补跑标记在场），避免补跑套娃

#### Scenario: 开关关闭时行为不变

- **WHEN** `PLATFORM_CRON_INTERRUPT_CATCHUP` 未设置或为 `0`
- **THEN** 开机调度 SHALL 与变更前完全一致（只有回合行补记，没有补跑）
