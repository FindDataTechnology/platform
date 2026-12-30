# child-resource-isolation Specification

## ADDED Requirements

### Requirement: Windows 原生 Job Object 进程树边界

win32 平台启用隔离策略时 `normalizeChildIsolation` MUST 解析为 `job-object` 后端：每个 child 由独立 Job Object 宿主通过 `CreateJobObjectW` / `SetInformationJobObject`（`KILL_ON_JOB_CLOSE`、`JOB_MEMORY`、`PROCESS_MEMORY` 与 CPU 硬上限）/ `AssignProcessToJobObject` 约束，关闭句柄 MUST 终止整棵进程树。宿主缺失、启动失败或 arm 拒绝 MUST 降级 portable 并标 `degraded:true` 与原因，不得假装已隔离。

#### Scenario: A1 win32 原生 Job Object 配置、降级原因与进程树终止

- **GIVEN** win32 平台启用隔离策略（或注入 fake/真实 Job Object 宿主）
- **WHEN** 创建子进程边界，子进程再派生孙进程；以及模拟 arm 拒绝/宿主缺失
- **THEN** 走 `job-object` 后端，`child_isolation` 事件记录 `isolation:"job-object"`、`native:true`、`kill_on_job_close`、`job_assigned`、`job_id`、`limit_flags`、`cpu_rate_control`、`memory_mb`、`cpu_percent`、`pid`；关闭 Job 后 child 与 grandchild 均死亡；Job 通知 `memory_limit` 记 `child_resource_exceeded`（`resource:"memory"`、`action:"terminated_by_job"`、`kernel_enforced:true`、`job_object:true`、`notification`、`limit_mb`）并 `TerminateJobObject`；arm 拒绝或宿主缺失时事件标 `isolation:"portable"`、`degraded:true`、`requested_isolation:"job-object"` 与具体 `reason`

### Requirement: Linux cgroup v2 内核整树终止与真机证据

Linux 后端 MUST 为每个 child 建独立 cgroup v2（`memory.max`、`cpu.max`、`memory.oom.group=1`、`cgroup.procs`），`child_isolation` 事件 MUST 标注 `kernel_enforced:true` 与 `oom_group:true`；超限时内核 MUST 整树终止该 cgroup 内全部进程且同 runner 兄弟 child MUST 继续服务；cgroup 不可用时 MUST 降级 portable 并标 `degraded:true`、`requested_isolation:"cgroup-v2"`、`reason`。

#### Scenario: A2 Linux cgroup v2 child+孙进程整树终止且兄弟 child 继续服务

- **GIVEN** 启用 cgroup v2 并委派 memory/cpu 控制器的 Linux 主机；同一 runner 的 runaway child（派生 grandchild 并持续分配内存）与 healthy sibling child
- **WHEN** runaway 进程树超过 128MB cgroup 内存上限
- **THEN** 内核整树终止 runaway 与 grandchild（`oom_kill>=1`、`oom_group_kill>=1`），`child_resource_exceeded` 事件记录 `isolation:"cgroup-v2"`、`action:"terminated_by_kernel"`、`kernel_enforced:true`、`oom_kill`、`oom_group_kill`、`limit_mb`、`cgroup` 与被处置 `pid`；healthy child 仍在原 cgroup 存活且 `turn` 继续成功；无 cgroup 委派时降级 portable 并标 `degraded:true`、`requested_isolation:"cgroup-v2"`、`reason`；真机实测输出留证
