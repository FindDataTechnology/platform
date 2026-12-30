# Delta for execution-lease

## Purpose

锁定 `wanxing-runtime` 故事 `us-wxr-lease-semantics` 的执行租约契约：每次执行有显式 `lease_id` 与 `attempt`，心跳超时可由 runner 范围回收为 `expired` 且 `attempt+1`，同一 `lease_id+attempt` 重复投递不二次执行并返回既有终态，租约表可由追加事件流幂等重建。

## ADDED Requirements

### Requirement: 心跳超时的 serving 租约被回收为 expired 且 attempt 递增，其他租约不受影响

`reclaimExecutionLeases` SHALL 只回收 `status=serving` 且心跳严格超过 `timeoutMs` 的租约：置 `status=expired`、`attempt=旧值+1`；指定 `runnerId` 时 MUST NOT 触碰同 runner 的其他租约或其他 runner 的租约；回收幂等（不重复递增）。超时前有新的 heartbeat MUST 保持 `serving`。

#### Scenario: A1 心跳停超时回收且不连坐其他租约
- **GIVEN** 一个 serving 租约的心跳停止超过 timeoutMs，以及同/异 runner 的其它活跃租约
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-lease-semantics --scenario A1`
- **THEN** 退出 0：仅超时租约变为 `expired` 且 `attempt+1`，其它租约保持原状；心跳在超时前到达的租约保持 `serving`

#### Scenario: A2 同 lease_id+attempt 重复投递不二次执行并返回既有终态
- **GIVEN** 同一 `lease_id+attempt` 的交付请求（顺序重复、并发重复、失败终态后重投、过期 attempt 重投）
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-lease-semantics --scenario A2`
- **THEN** 退出 0：只执行一次，重复投递返回既有终态（`completed`/`failed`/`cancelled`，或 `expired`），不静默重试

### Requirement: 事件源租约表可幂等重建，rerun 与 resume 可区分

`rebuildLeaseTable(events)` SHALL 与在线表共用同一纯 reducer `applyLeaseEvent`，同一事件流重建结果 MUST 与在线表一致且幂等（重复/乱序事件按单调 seq 规整）；回收后的新 attempt 在上一次有 checkpoint 时 SHALL 为 `resume`（投递 `resumeFrom`），否则为 `rerun`。

#### Scenario: A3 重建与在线表一致，rerun/resume 可区分
- **WHEN** 运行 `node --test agent-runner/test/execution-lease.test.mjs`
- **THEN** 10/10 通过（含 A3 重建与 rerun vs resume 用例）
