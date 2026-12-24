# tide-intra-change-parallel

## ADDED Requirements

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