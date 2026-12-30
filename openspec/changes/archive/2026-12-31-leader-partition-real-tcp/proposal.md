---
lane: fix
stories:
  - us-wxr-leader-partition-real-tcp
---

# Change: leader-partition-real-tcp

## Why

`leader-partition-failover` 的分区自降只在内存 PG 替身上验证过；真实连接语义（TCP ESTABLISHED 但数据不转发、
PG 侧旧会话仍持 advisory lock）下的自降与接管时序缺少可复现证据。Tide sprint `sprint-1798660286197`
pkt-002 新增真实 PostgreSQL + 可冻结本地 TCP 代理探针，本 change 补齐 openspec 规格与场景声明并归档。

## What Changes

- `test/fleet-leader-partition-real-tcp.test.mjs`（新增）：
  - 本地可冻结 TCP 代理转发到真实 PostgreSQL（127.0.0.1 临时端口）：`freeze()` 保持双端 ESTABLISHED 但双向丢弃字节（黑洞，无 error/FIN/RST，PG 旧会话作为 zombie 继续持有会话级 advisory lock），`unfreeze()` 销毁 zombie upstream 释放旧会话；
  - A1：真实 PG 临时库 + 两副本 elections（leader 经代理、standby 直连）+ `runFleetController` leadership 门控，800ms 自检超时/100ms 心跳/40ms 控制器轮询：冻结 → 自检超时内自降 standby（`losses=1`、`lastError` 为 `leader heartbeat timeout after 800ms`）且停止 list/drive goal；冻结期 standby 无法抢到锁（0 leader，采样 `maxConcurrentLeaders=1`）；解冻销毁旧会话后 standby 接管；旧 leader 重连只做 standby；输出逐事件时序 JSON；
  - A2：无可用 PG 时 A1 以 skip 原因显式跳过并打印原因；另用不可达 PG（127.0.0.1:1）子进程验证 exit 0、TAP 含 SKIP 原因、无伪造通过。
- `scripts/test-wanxing-runtime-stories.mjs` 增 `us-wxr-leader-partition-real-tcp.A1/.A2`。

## 判据口径（2026-12-31 实测）

- A1：`node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-leader-partition-real-tcp --scenario A1` → `pass`：本机真实 PostgreSQL 临时库，timeline `leader_acquired(47ms)` → `proxy_frozen(50ms)` → `leader_self_demoted(881ms,elapsedMs=831)` → `standby_blocked_while_frozen(1149ms,blockedPolls=3,leaderCount=0)` → `proxy_unfrozen(frozenForMs=1099)` → `standby_took_over(afterUnfreezeMs=1)` → `old_leader_rejoined(standby,losses=1)` → `leader_released(lockHolders=0)`，`maxConcurrentLeaders=1`。
- A2：`... --scenario A2` → `pass`：无 PG 环境 A1 显式 skip 并打印原因，skip 自检子进程验证不伪造通过。

## 已知遗留

- 冻结语义为「保持 TCP 连接但丢弃字节」，旧会话释放由解冻销毁 zombie upstream 确定性模拟 PG 清理；不测 PG 服务端 keepalive 触发清理的精确时长。
- 时序断言使用测试参数（800ms/100ms/40ms），高负载机器 elapsedMs 可能接近上限。

## Non-goals

- 不改 `lib/fleet-leader-election.js` 实现；不改蓝图。
