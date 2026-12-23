# tide-intra-change-parallel Specification

## Purpose
TBD - created by archiving change tide-intra-change-parallel. Update Purpose after archive.

## Requirements

### Requirement: 同 change 白名单不相交的卡可并行占多槽

槽位选卡 SHALL 按卡而不是按 change 判断：同 change 内 `needs` 已满足、与同 change 当前
running/leased 卡的 `file_whitelist` 不相交的卡 MUST 可被多个槽同时领取，并发上限取
`lib/tide-policy.js` 的 `batch.maxConcurrentCardsPerChange`（默认 3，含 change 级 override）。
旧行为（change 有 running 卡即整 change 跳过）MUST 被移除。

#### Scenario: 不相交卡并行（正例）
- **WHEN** 同一 change 的两张卡 `needs` 已满足且 `file_whitelist` 不相交，空槽 ≥ 2
- **THEN** 两卡同时被不同槽领取，同 change 并发 > 1；达到策略上限后不再领取新卡

#### Scenario: 白名单相交串行（负例）
- **WHEN** 同一 change 的两张卡 `file_whitelist` 相交且 `batch.conflictPolicy=serialize`
- **THEN** 第二张卡保持 queued/offered 直到第一张卡 done，两卡不并行写同一文件

### Requirement: 卡 done 即小步合入 drive/<change>

同 change 任一卡 done 后，其交付 SHALL 小步 rebase/merge 进 `drive/<change>` 集成分支并写
具名事件；冲突时该卡 MUST 标 blocked 并留痕，MUST NOT 等其余卡全部 done 才第一次合。

#### Scenario: 首张卡 done 即合入（正例）
- **WHEN** 同 change 第一张卡 done（其余卡仍在跑）
- **THEN** 交付进入 `drive/<change>`，台账出现合入事件；冲突时卡标 blocked
