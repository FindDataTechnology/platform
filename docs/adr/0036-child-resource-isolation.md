# ADR-0036：子进程资源边界按 child 隔离，超限只处置该 child

- 状态：Accepted（2026-12-30，us-wxr-child-isolation / pkt-012）
- 相关：`agent-runner/compose.js`、`agent-runner/child.js`、`agent-runner/manager.js`、`agent-runner/config.js`
- 规格：`openspec/changes/child-resource-isolation/specs/child-resource-isolation/spec.md`

## 背景

agent-runner 的每个 child 是独立子进程，但此前没有 per-child 的内存/CPU 上限：失控 child 只能等
温区 60 秒采样后的旧 `childMemLimitMb` 守卫或容器级 OOM 处置，可能连坐同 runner 的其他 agent。
故事 `us-wxr-child-isolation` 要求每个 child 有独立资源边界，超限只终止该 child 并记事件；默认配置
必须保持启用前行为逐字节一致（事件标注 `isolation=off`）。

## 决策

1. **Runner 级 opt-in 策略，默认关闭。** `resolveChildIsolationPolicy(config)` 在未启用时返回冻结的
   `{ enabled: false, isolation: "off" }`；启用时读取 `AGENT_RUNNER_CHILD_ISOLATION=1` 与
   `..._MEMORY_MB`（默认 1024）/`..._CPU_PERCENT`（默认 100，按单核百分比）/`..._POLL_MS`（默认 500）/
   `..._BACKEND`（auto|cgroup-v2|portable）/`..._CGROUP_ROOT`。限额不从包描述符读取，避免部署方抬高宿主上限。
2. **每个 child 独立 guard 与 kill 路径。** `AgentChild` 在 `start()` 后为该 child 建 guard；guard 只持有
   本 child 的 pid 与状态，`stop()`/`restart()`/自然退出会先解除 guard；超限只对本 child 的 pid
   `SIGKILL` 并调用本 adapter 的 cleanup，再由 manager 移除该 child 条目。兄弟 child 无共享状态、不受影响。
3. **Linux 优先 cgroup v2。** 为每个 child 创建 `<cgroupRoot>/agent-runner/<safe-key>-<pid>`，写
   `memory.max`、`cpu.max`（quota/period=100ms）与 `cgroup.procs`；内存超限由内核在该 cgroup 内 OOM
   kill，guard 轮询 `memory.events` 的 `oom_kill`/`oom_group_kill` 增量并记 `terminated_by_kernel` 事件；
   CPU 超限由 `cpu.max` 节流（不杀进程）。cgroup 缺控制器或写失败时降级到 portable，并在
   `child_isolation` 事件中标注 `degraded:true` + `requested_isolation` + `reason`。
4. **portable 逐 child watchdog。** macOS/Windows/cgroup 不可用时，每个 guard 独立采样本 child 的
   RSS 与累计 CPU 时间（Linux `/proc`、macOS/BSD `ps`、Windows PowerShell）：内存超限立即终止；
   CPU 连续 3 次采样超过上限后终止。事件 `child_resource_exceeded` 携带 `resource`/`action`/限额/实测值。
5. **事件语义。** 每次 child spawn 发 `child_isolation`：关闭时 `{child, isolation:"off", enabled:false}`；
   启用时含 `isolation`（`cgroup-v2`/`portable`）、`armed`、`memory_mb`、`cpu_percent`、`pid`（cgroup 还带
   `cgroup`）；降级带 `degraded`/`requested_isolation`/`reason`。超限发 `child_resource_exceeded`。

## 边界（不拥有）

- 不是安全沙箱：只约束资源用量，不提供文件系统/网络/权限隔离。
- 不负责调度、容量规划、跨 host 迁移或重启策略（属 manager/调度器）。
- 不修改既有 `childMemLimitMb` 温区内存守卫；两者可同时生效，互不覆盖。
- 不改变包描述符 schema；限额是 runner 运维配置。

## 后果与代价

- 默认 off：不创建 timer/cgroup/额外 env 或 spawn 参数；旧行为与旧测试不变，仅新增隔离遥测事件。
- 开启后每个 child 多一个采样定时器（默认 500ms）或一个 cgroup 目录；portable 采样会起短命 `ps`/
  PowerShell 子进程，适合 runner 级开关，不建议在极高 child 密度下用极短 poll。
- Windows 原生 Job Object 后端**尚未接线**：win32 `auto` 走 portable watchdog（行为等价：只杀超限 child），
  列为本 ADR 的后续事项。
- cgroup v2 需要宿主/容器允许写 `cgroup.subtree_control` 与创建子 cgroup；无权限时诚实降级为 portable，
  通过事件 `degraded:true` 可观测。

## 验证（2026-12-30）

- `node --test agent-runner/test/child-isolation.test.mjs` → 7/7 pass（A1 真跑双 child 单杀 + 兄弟继续
  服务、A2 默认 off 逐字节兼容、cgroup-v2 夹具、降级 portable、CPU 超限真实 busy 进程）。
- `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-child-isolation --scenario A1|A2` → pass。
- `node scripts/test-agent-runner.mjs` → 77/77 pass；`workspace.test.mjs` 28/28；`acp-public-facing` 11/11。