# Tasks: lease-durability

## 1. 实现（us-wxr-lease-durability）

- [x] 1.1 `agent-runner/execution-lease.mjs`：`createExecutionLeaseTable({ eventLogPath })` 事件 JSONL 追加落盘、新表从同一文件重建（半截尾行容错、seq 跨重启单调）、`replay` 原子重写事件文件
- [x] 1.2 `agent-runner/manager.js`：`ChildManager` 租约表接入 `config.executionLeaseLogPath`；`config.executionLeaseReclaimMs > 0` 时 arm 后台周期回收循环（unref、`stopAll()` 清理）
- [x] 1.3 `agent-runner/a2a.js`：`leaseOf(message, suppliedTaskId)` 从 A2A metadata 提取 `lease_id/attempt` 并在 message/send、message/stream 自动传入 `manager.turn` 租约路径
- [x] 1.4 `agent-runner/config.js`：新增 `executionLeaseLogPath` / `executionLeaseHeartbeatMs` / `executionLeaseReclaimMs`
- [x] 1.5 `agent-runner/test/lease-durability.test.mjs`（3 用例：A1、A2、manager 持久化重启接线）
- [x] 1.6 `scripts/test-wanxing-runtime-stories.mjs` 增 `us-wxr-lease-durability.A1` / `.A2` 场景入口；`acceptance.yaml` 登记两条 `command-succeeds`

## 2. 验证（2026-12-31 本 worktree 实测）

- [x] 2.1 `node --test agent-runner/test/lease-durability.test.mjs` → tests 3 / pass 3 / fail 0
- [x] 2.2 `node --test agent-runner/test/execution-lease.test.mjs agent-runner/test/lease-durability.test.mjs test/a2a-paused-honest.test.mjs agent-runner/test/listener.test.mjs agent-runner/test/mandate-verdict.test.mjs agent-runner/test/storage-pass-ops.test.mjs` → tests 24 / pass 24 / fail 0
- [x] 2.3 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-lease-durability --scenario A1` → `pass`
- [x] 2.4 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-lease-durability --scenario A2` → `pass`
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs lease-durability` → `2 scenario declaration(s) valid`
- [x] 2.6 `node --check` 改动 JS/MJS 文件 → syntax ok
