---
lane: fix
stories:
  - us-wxr-tenant-slot-sweep
---

# Change: tenant-slot-sweep

## Why

`tenant-slot-reclaim` 的槽位过期回收只按需惰性触发（下一次准入/等待轮询/显式 `reclaimExpired`）。租户没有新流量时没人敲门，崩溃副本残留的槽位行会一直留在账本里，配额账本对空闲租户就是错的；v7 pkt-005 的 proposal 把这条列为「已知遗留」。本 change 补后台周期 sweep 与多进程 kill 演练，并把两条新场景绑到故事 `us-wxr-tenant-slot-sweep`（蓝图 v8）。

## What Changes

- `agent-runner/tenant-quota-ledger.mjs`：新增导出 `resolveSlotSweepInterval(slotTtlMs, sweepMs)`（TTL 不启用→`null`；显式正数优先；显式 0→`null` 禁用；默认 `max(1000, floor(ttl/2))`）；`recordReclaims` 由「只唤醒第一个租户」改为**按租户分组、每租户各发一条 NOTIFY**（全局 sweep 一次可能回收多个租户的槽位，接收侧已按租户过滤）。
- `agent-runner/config.js`：新增 `tenantSlotSweepMs`（`AGENT_RUNNER_TENANT_SLOT_SWEEP_MS`，未设/空→`null` 用默认，显式 0 禁用）。
- `agent-runner/index.js`：TTL 启用时按解析出的间隔注册 `setInterval(() => ledger.reclaimExpired({trigger:"sweep"}))` 并 `unref()`，回收时打印 `tenant slot sweep reclaimed N expired slot(s)`；SIGTERM/SIGINT 关闭路径先清 sweep 定时器再关账本与池。
- `scripts/tenant-slot-kill-drill.mjs`（新增）：父进程建隔离 schema、起 3 个 `--child` 子进程各持 1 槽（`slotTtlMs=1200`、sweep `600ms`），父进程持独立 LISTEN 见证连接排队第 4 个请求，`SIGKILL` 一个子进程后断言 5 条检查（sweep 而非 release 回收、TTL 边界获准、跨进程 NOTIFY 唤醒而非轮询、通知按租户作用域、sweep 单独也能把死副本槽位清空）。
- `agent-runner/test/tenant-slot-sweep-and-scope.test.mjs`：A0 纯函数语义、A1 全局 sweep 跨两租户 + 每租户一条 NOTIFY。

## 判据口径（2026-12-31 实测）

- `node --test agent-runner/test/tenant-slot-sweep-and-scope.test.mjs` → 6/6 pass（含 A0/A1/A2/A3/A4/A5）
- `node scripts/tenant-slot-kill-drill.mjs --json` → `ok:true`、5 项 checks 全 true、timeline 含 `child_sigkilled` 与 `drained(active=1)`
- `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-slot-sweep --scenario A1` → `pass`
- `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-slot-sweep --scenario A2` → `pass`
- 全量 agent-runner 回归：`node --test --test-concurrency=1 agent-runner/test/*.test.mjs` → 266 tests / 0 fail
