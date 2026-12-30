---
lane: fix
stories:
  - us-wxr-child-isolation
---

# Change: child-resource-isolation

## Why

`product-blueprints/wanxing-runtime.yaml` 的 `us-wxr-child-isolation`（每个子进程有资源边界，故障不连坐）
此前 `links.changes` 指向不存在的 `child-resource-isolation`：`agent-runner/child.js` 没有 per-child 的
内存/CPU 上限。一个失控 child 只能等温区 60 秒采样后的旧 `childMemLimitMb` 粗粒度守卫或外部整 pod OOM
处置，同 runner 的其他 child 有被连坐的风险。

## What Changes

1. `agent-runner/compose.js` 新增 `resolveChildIsolationPolicy(config)`：runner 级策略，默认
   `{ enabled: false, isolation: "off" }`；启用时给出 `memoryMb` / `cpuPercent` / `pollMs` / `backend` /
   `cgroupRoot`（纯函数，不修改 spawn spec/env/args）。
2. `agent-runner/config.js` 增加 opt-in 环境变量（默认关）：
   `AGENT_RUNNER_CHILD_ISOLATION`、`AGENT_RUNNER_CHILD_ISOLATION_MEMORY_MB`（默认 1024）、
   `AGENT_RUNNER_CHILD_ISOLATION_CPU_PERCENT`（默认 100）、`AGENT_RUNNER_CHILD_ISOLATION_POLL_MS`（默认 500）、
   `AGENT_RUNNER_CHILD_ISOLATION_BACKEND`（auto|cgroup-v2|portable）、`AGENT_RUNNER_CHILD_ISOLATION_CGROUP_ROOT`
   （默认 `/sys/fs/cgroup`）。
3. `agent-runner/child.js` 为每个 child 建独立的资源边界与处置路径：
   - Linux cgroup v2 后端：每个 child 专属 `<cgroupRoot>/agent-runner/<child>-<pid>`，写 `memory.max` /
     `cpu.max` / `cgroup.procs`；监看 `memory.events` 的 `oom_kill`/`oom_group_kill` 增量并记事件
     （内存超限由内核只杀该 cgroup 内进程；CPU 由 `cpu.max` 节流）。cgroup 不可写时降级到 portable 并在事件里标注。
   - portable 后端（macOS / Windows / cgroup 不可用）：per-child RSS 与累计 CPU 采样；内存超限立即、
     CPU 连续 3 次采样超过上限时，仅向该 child pid 发 `SIGKILL` 并触发 adapter cleanup。
   - `stop()` / `restart()` / 自然退出时解除 guard 并清理 cgroup，不产生误报事件。
4. `agent-runner/manager.js` 把同一 runner 策略传给三种 child 构造点（solo dsh / ACP / pod），
   通过 fleet 事件 sink 记录 `child_isolation`（默认关时 payload `isolation: "off"`、`enabled: false`；
   启用时含 backend / armed / memory_mb / cpu_percent / pid，降级时含 degraded / reason）与
   `child_resource_exceeded`（resource / action / 限额与实测值）；处置后只移除被终止的 child。
5. 新增 `agent-runner/test/child-isolation.test.mjs` 与 `scripts/test-wanxing-runtime-stories.mjs` 的
   `us-wxr-child-isolation.A1/A2` 场景探针，作为 `acceptance.yaml` 的可复跑证据。

## 边界（本轮不做）

- Windows 原生 Job Object 后端未接线：win32 `auto` 走 portable 采样监控（同样只杀超限 child），
  已记入架构规格的未决问题，后续单独立项。
- 不改变既有 `childMemLimitMb` 温区内存守卫；不改 `product-blueprints/` 或历史台账。

## 判据口径（2026-12-30 本 worktree 实测）

- A1：`node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-child-isolation --scenario A1` →
  `pass us-wxr-child-isolation.A1`（底层 `node --test --test-name-pattern "^A1" --test-reporter=tap
  agent-runner/test/child-isolation.test.mjs` → pass 1 / fail 0）。真跑 ChildManager + 两个真实 child
  进程（真实 RSS 采样 + 真实 SIGKILL）。
- A2：`node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-child-isolation --scenario A2` →
  `pass us-wxr-child-isolation.A2`（底层 `... "^A2" ...` → pass 1 / fail 0）。默认配置无 guard/timer，
  spawn spec 键集/字节不变，事件 payload `{child, isolation:"off", enabled:false}`。
- 全量隔离用例：`node --test agent-runner/test/child-isolation.test.mjs` → tests 7 / pass 7 / fail 0
  （含 cgroup-v2 夹具、降级 portable、CPU 超限真实 busy 进程、采样器解析）。