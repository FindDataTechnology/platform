# Tasks: tenant-wakeup-scope

## 1. 实现（us-wxr-tenant-wakeup-scope）

- [x] 1.1 `tenant-quota-ledger.mjs`：`wakeResolvers` 按租户分组 + 每租户通知 epoch + `wakeupsSkippedOtherTenant`
- [x] 1.2 `config.js` / `index.js`：`AGENT_RUNNER_TENANT_QUEUE_MAX_POLL_MS` 透传 `maxPollIntervalMs`
- [x] 1.3 `agent-runner/test/tenant-slot-sweep-and-scope.test.mjs` A2/A5 + stories 探针 A1/A2

## 2. 验证（2026-12-31 实测）

- [x] 2.1 `node --test agent-runner/test/tenant-slot-sweep-and-scope.test.mjs` → 6/6 pass
- [x] 2.2 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-wakeup-scope --scenario A1` → `pass`
- [x] 2.3 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-wakeup-scope --scenario A2` → `pass`
- [x] 2.4 `node --test agent-runner/test/tenant-queue-wakeup.test.mjs` → pass（旧 A1/A2 语义未回退）
