# Tasks: tenant-weighted-shared

## 1. 实现（us-wxr-tenant-weighted-shared）

- [x] 1.1 `agent-runner/tenant-quota-ledger.mjs`：`scheduler` 表 DDL + `tryAdmitWaiter` 跨租户 SWRR 仲裁（仅队首/配额未满租户参与、全局事务锁、非胜者返回 `queued(scope=weighted)` 不推进、胜者持久化权重并准入、配额满租户不阻塞）
- [x] 1.2 `agent-runner/test/tenant-weighted-shared.test.mjs`（A1 权重 3:1 → 12 轮 9:3；A2 缺省 1 → 8 轮 4:4，更新权重 1:3 → 8 轮 2:6）
- [x] 1.3 `scripts/test-wanxing-runtime-stories.mjs` 增 A1/A2 探针入口

## 2. 验证（2026-12-31 实测）

- [x] 2.1 `node --test agent-runner/test/tenant-weighted-shared.test.mjs` → 2/2 pass（真跑本机 PostgreSQL 隔离 schema）
- [x] 2.2 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-weighted-shared --scenario A1` → `pass`
- [x] 2.3 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-weighted-shared --scenario A2` → `pass`
- [x] 2.4 既有共享账本回归：`node --test agent-runner/test/tenant-quota-shared.test.mjs agent-runner/test/tenant-slot-reclaim.test.mjs agent-runner/test/tenant-queue-wakeup.test.mjs agent-runner/test/tenant-fairness.test.mjs` → 22/22 pass；全量 `node --test --test-concurrency=1 agent-runner/test/*.test.mjs` → 262 tests / 260 pass / 0 fail / 2 skipped
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs tenant-weighted-shared` → `2 scenario declaration(s) valid`
- [x] 2.6 `openspec validate tenant-weighted-shared --strict` → valid

## 3. 备注

- 该包原在 Tide sprint `sprint-1798660286197`（pkt-006）因 ACP 账号额度耗尽被中断，由 Tide 侧直接实现并验证；
- 遗留：权重体现在竞争准入次序而非总并发上限；非胜者靠自身下一次轮询/唤醒发现胜出。
