# child-resource-isolation Specification

## Purpose

锁定 `wanxing-runtime` 故事 `us-wxr-child-isolation` 的 per-child 资源边界契约：每个 child 独立持有
内存与 CPU 上限，超限只处置该 child 并落事件；默认配置关闭隔离且保持既有 spawn 行为，事件标注
`isolation=off`。

## ADDED Requirements

### Requirement: 同 runner 的 per-child 资源边界与有限处置

`AgentChild` SHALL 在隔离启用时为本 child 单独建立内存/CPU 边界（Linux cgroup v2 或 portable 逐 child
采样 watchdog），超限时 MUST 只终止该 child 的进程并使 runner 移除该 child 条目，同 runner 其他 child
MUST 保持存活并继续服务；事件 `child_resource_exceeded` MUST 记录被处置 child 的 resource/action/限额与实测值。

#### Scenario: A1 一个 child 持续超内存只终止该 child

- **GIVEN** 同一 runner 两个 child（ChildManager 管理两个真实子进程），隔离启用且内存上限 128MB
- **WHEN** 其中一个 child 持续分配内存超过上限
- **THEN** 只有超限 child 被终止并从 `manager.children` 移除，产生一条 `child_resource_exceeded` 事件
  （`resource=memory`、`action=terminated`、`limit_mb=128`、`rss_mb>=129`）；兄弟 child 进程仍存活、
  实例不变且 `manager.turn` 仍成功返回。

### Requirement: 默认关闭隔离的逐字节兼容

默认配置（未设置 `AGENT_RUNNER_CHILD_ISOLATION` 或显式关闭）下 `resolveChildIsolationPolicy` MUST 返回
`{enabled:false, isolation:"off"}`；`AgentChild` MUST NOT 创建定时器/guard/cgroup，spawn spec/env/args
MUST 与启用前一致；每个 child spawn 的 `child_isolation` 事件 payload MUST 含 `isolation:"off"` 与
`enabled:false`。

#### Scenario: A2 默认配置不启用隔离

- **GIVEN** 默认环境（`loadConfig({})`）与默认 runner config
- **WHEN** child spawn 并执行 turn
- **THEN** `child.isolationGuard === null`、`child.isolationBackend === "off"`、spawnSpec JSON 字节不变且
  无 `AGENT_RUNNER_CHILD_ISOLATION*` 注入 env；child 正常服务，事件恰有一条
  `{kind:"child_isolation", payload:{child, isolation:"off", enabled:false}}`。

### Requirement: 隔离后端与降级可观测

启用时 `cgroup-v2` 后端 MUST 为每个 child 写独立 cgroup 的 `memory.max`/`cpu.max`/`cgroup.procs` 并
以 `memory.events` 的 `oom_kill` 增量记 `terminated_by_kernel` 事件；cgroup 挂载/控制器不可用时 MUST
降级到 portable 逐 child watchdog 并在 `child_isolation` 事件标注 `degraded:true`、`requested_isolation`
与 `reason`，不得假装已按 cgroup 隔离。

#### Scenario: cgroup 不可用降级后仍只处置超限 child

- **GIVEN** 指定 `backend=cgroup-v2` 但 `cgroupRoot` 无 `cgroup.controllers`
- **WHEN** child 超内存
- **THEN** `child_isolation` 事件 `isolation=portable, degraded=true, requested_isolation=cgroup-v2`；
  portable watchdog 终止该 child 且产生 `child_resource_exceeded` 事件。