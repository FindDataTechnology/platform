# harness-busy-fallback Specification

## Purpose
TBD - created by archiving change tide-harness-busy-fallback. Update Purpose after archive.

## Requirements

### Requirement: Harness selection adapts to busy periods and the ledger write path survives contention

派发 SHALL 按 harness 近期结算读数（timeoutRate/openingRate，窗口 30min、最少
n≥5）偏置 harness 优先序——忙时把快 harness 提到首选；数据不足 MUST NOT 偏置。
burn 型 turn_timeout 的卡 MUST 在下一次重派直接切 harness（`task.harness_escalated`，
`TIDE_ESCALATE_ON_TIMEOUT=0` 回滚二连语义）。台账写路径 MUST 统一 busy_timeout
并带有限重试（占锁超时抛具名错误，不静默）。

#### Scenario: busy doubao falls behind claude

- **GIVEN** doubao 近 30min 结算 n=8、timeoutRate 45%（阈值 40%）
- **WHEN** 新一轮派发求 harness 顺序
- **THEN** claude 为首选；n=3 或空数据时保持原序（不瞎猜）

#### Scenario: one burn timeout flips the card's harness

- **GIVEN** 一张卡 turn_timeout 且零进度（burn 判定）
- **WHEN** 该卡下一次被重派
- **THEN** 台账出现 task.harness_escalated（from=doubao）；TIDE_ESCALATE_ON_TIMEOUT=0 时不出现

#### Scenario: concurrent ledger writes never throw lock errors

- **GIVEN** 两个进程并发 UPDATE 台账 100 次
- **WHEN** 写路径按统一 busy_timeout + 重试执行
- **THEN** 零 SqliteError；人为占锁超时则抛具名错误（不静默吞）
