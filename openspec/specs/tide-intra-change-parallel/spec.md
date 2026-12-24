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

### Requirement: 调度入口接线——同 change 不相交卡在真实入口并行

真实调度链 MUST 移除 change 级 in-flight 守卫：`scripts/tide-drive.mjs` 不再用
`runningChanges` / `inFlight(changeId)` 整条跳过 change，`scripts/tide-slot-worker.mjs`
经 `scripts/lib/pull-plan.mjs` 选卡 SHALL 按卡判断（无卡级信息的旧条目保留 change 级语义），
并保持 `batch.maxConcurrentCardsPerChange`（默认 3，含 change 级 override）与
`conflictPolicy=serialize`。

`scripts/tide-run-backlog.mjs` 对同一拍 admitted 的多张不相交卡 MUST 并发派发（重叠执行），
MUST NOT 用顺序 `await` 逐张阻塞；白名单相交或达并发上限的卡 SHALL 留在 offered 并在后续轮次再判。

#### Scenario: 同 change 两张不相交卡在真实派发入口重叠（正例）
- **WHEN** 同一 change 的两张卡 `needs` 已满足、白名单不相交且通过 `planIntraChangeAdmission`
- **THEN** 派发入口并发调用两张卡的 dispatchOne（重叠峰值 2）；旧顺序 `for ... await` 实现下该用例 MUST 红

#### Scenario: 槽位选卡按卡判断（正例）
- **WHEN** 同一 change 的一张卡正在运行，另一张白名单不相交的卡可领
- **THEN** 槽位选卡入口放行可领卡；旧整 change `isInFlight(changeId)` 守卫下 MUST 一张都不放（红对照）

#### Scenario: 白名单相交或达到上限（负例）
- **WHEN** 同 change 两张卡 `file_whitelist` 相交，或 admitted 卡数已达 `maxConcurrentCardsPerChange`（默认 3）
- **THEN** 被挡的卡不进 dispatchOne，保持 offered 且以 `change_conflict` / `change_concurrency_cap` 具名
