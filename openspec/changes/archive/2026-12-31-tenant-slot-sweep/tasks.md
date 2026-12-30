# Tasks: tenant-slot-sweep

## 1. 实现（us-wxr-tenant-slot-sweep）

- [x] 1.1 `agent-runner/tenant-quota-ledger.mjs`：`resolveSlotSweepInterval` + `recordReclaims` 按租户分组发 NOTIFY
- [x] 1.2 `agent-runner/config.js` / `agent-runner/index.js`：`AGENT_RUNNER_TENANT_SLOT_SWEEP_MS` 与 sweep 定时器生命周期
- [x] 1.3 `scripts/tenant-slot-kill-drill.mjs`：3 子进程 SIGKILL 演练（`--json` 可机读）
- [x] 1.4 `agent-runner/test/tenant-slot-sweep-and-scope.test.mjs` A0/A1 + `scripts/test-wanxing-runtime-stories.mjs` A1/A2 探针

## 2. 验证（2026-12-31 实测）

- [x] 2.1 `node --test agent-runner/test/tenant-slot-sweep-and-scope.test.mjs` → 6/6 pass（含 A0/A1/A2/A3/A4/A5）
- [x] 2.2 `node scripts/tenant-slot-kill-drill.mjs --json` → `ok:true`、5 项 checks 全 true、timeline 含 `child_sigkilled` 与 `drained(active=1)`
- [x] 2.3 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-slot-sweep --scenario A1` → `pass`
- [x] 2.4 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-slot-sweep --scenario A2` → `pass`
- [x] 2.5 全量 agent-runner 回归：`node --test --test-concurrency=1 agent-runner/test/*.test.mjs` → 266 tests / 0 fail
