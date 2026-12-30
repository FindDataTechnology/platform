# Tasks: tenant-policy-conflict

## 1. 实现（us-wxr-tenant-policy-conflict）

- [x] 1.1 `agent-runner/tenant-quota-ledger.mjs`：`TENANT_POLICY_CONFLICT` 常量、`policyConflicts`/`scheduler` 表 DDL、`declarePolicy` 冲突检测（相同幂等 / 不同拒绝并记账 / `force:true` 覆盖）、`listPolicyConflicts`、`snapshot().policyConflicts`
- [x] 1.2 `agent-runner/scheduler.js`：`declare()` 传 `runnerId`，`POLICY_CONFLICT` 发 `tenant_policy_conflict` 事件
- [x] 1.3 `agent-runner/test/tenant-policy-conflict.test.mjs`（A1/A2，真实 PG 隔离 schema）+ `scripts/test-wanxing-runtime-stories.mjs` 增 A1/A2 入口

## 2. 验证（2026-12-31 实测）

- [x] 2.1 `node --test agent-runner/test/tenant-policy-conflict.test.mjs` → 2/2 pass（真跑本机 PostgreSQL 隔离 schema）
- [x] 2.2 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-policy-conflict --scenario A1` → `pass`
- [x] 2.3 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-policy-conflict --scenario A2` → `pass`
- [x] 2.4 全量回归 `node --test --test-concurrency=1 agent-runner/test/*.test.mjs` → tests 262 / pass 260 / fail 0 / skipped 2（仅真机 Windows/Linux 专属用例在 macOS skip）
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs tenant-policy-conflict` → `2 scenario declaration(s) valid`
- [x] 2.6 `openspec validate tenant-policy-conflict --strict` → valid

## 3. 备注

- 该包原在 Tide sprint `sprint-1798660286197`（pkt-003）因 ACP 账号额度耗尽被中断，由 Tide 侧直接实现并验证；
- 遗留：冲突运维查询面与 force 管理入口待后续迭代。
