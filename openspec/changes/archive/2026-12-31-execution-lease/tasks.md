# Tasks: execution-lease

## 1. 实现（us-wxr-lease-semantics）

- [x] 1.1 `agent-runner/execution-lease.mjs`（新增）：`EXECUTION_LEASE_STATUSES`/`EXECUTION_LEASE_MODES`/`EXECUTION_LEASE_EVENT_TYPES` 词表；纯 reducer `applyLeaseEvent`；`acquire`/`heartbeat`/`checkpoint`/`settle`/`reclaim`/`deliver`；`rebuildLeaseTable(events)` 与在线表共用 reducer（单调 seq、幂等重建）
- [x] 1.2 `agent-runner/manager.js`：`ChildManager` 创建或注入执行租约表（runnerId/超时来自 config），租约交付走 `deliver` 幂等路径（重复 `lease_id+attempt` 去重并结算租约）
- [x] 1.3 `agent-runner/test/execution-lease.test.mjs`（10 用例：词表、A1×2、A2×4、rerun vs resume、A3 重建、manager 接线）
- [x] 1.4 `scripts/test-wanxing-runtime-stories.mjs` 增 `us-wxr-lease-semantics.A1` / `.A2` 场景入口；`acceptance.yaml` 登记两条 `command-succeeds`

## 2. 验证（2026-12-31 本 worktree 实测）

- [x] 2.1 `node --test agent-runner/test/execution-lease.test.mjs` → tests 10 / pass 10 / fail 0
- [x] 2.2 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-lease-semantics --scenario A1` → `pass us-wxr-lease-semantics.A1`
- [x] 2.3 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-lease-semantics --scenario A2` → `pass us-wxr-lease-semantics.A2`
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs execution-lease` → `2 scenario declaration(s) valid`
- [x] 2.5 `openspec validate execution-lease --strict` → valid

## 3. 备注

- [x] 3.1 实现来自 Tide sprint-1798605728980 pkt-017（提交 `403004c1b8`，rel-003 落地 `4740c9dd`）；本 change 补 openspec 文档与场景入口并归档
- 3.2 遗留（后续单独立项，未纳入本 change）：租约事件日志仅驻留进程内存；a2a 投递面未自动携带 leaseId/attempt；reclaim 需外部周期调用
