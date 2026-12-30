---
lane: fix
stories:
  - us-wxr-child-isolation-enforced
---

# Change: child-isolation-enforced

## Why

`product-blueprints/wanxing-runtime.yaml` 的 `us-wxr-child-isolation-enforced`（子进程资源边界落到内核级
并端到端实测）在 `child-resource-isolation` 之后仍缺两块：win32 只有 portable 采样 watchdog，没有原生
Job Object 进程树边界；Linux cgroup v2 只建了单 cgroup 与 `memory.max`，没有 `memory.oom.group=1`
整树终止与真机内核 OOM 端到端证据（包括「超限 child+孙进程只杀该树、兄弟 child 继续服务、事件带内核级
标记」与「无委派降级 portable 标 degraded」）。

## What Changes

1. 新增 Windows 原生 Job Object 宿主与客户端：
   - `agent-runner/win-job-object.ps1`：PowerShell + 内嵌 C# P/Invoke（`CreateJobObjectW`、
     `SetInformationJobObject(JobObjectExtendedLimitInformation / JobObjectCpuRateControlInformation /
     JobObjectAssociateCompletionPortInformation)`、`AssignProcessToJobObject`、`TerminateJobObject`、
     `CloseHandle`）。限制标志 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_JOB_MEMORY |
     JOB_OBJECT_LIMIT_PROCESS_MEMORY`，CPU 用硬上限 `CpuRate=cpuPercent*100`；完成端口把
     `JOB_OBJECT_MSG_JOB_MEMORY_LIMIT` / `PROCESS_MEMORY_LIMIT` / `ACTIVE_PROCESS_ZERO` 等事件以行 JSON
     回传；关闭唯一 Job 句柄触发内核 `KILL_ON_JOB_CLOSE` 终止整棵进程树（含孙进程）。
   - `agent-runner/win-job-object.js`：`WinJobObjectHost`（行 JSON 协议、ready/arm/query/terminate/close/
     dispose、超时与错误归一）、`WinJobObjectGuard`（`memory_limit` → 记录 breach 并 `TerminateJobObject`；
     `active_process_zero` → 清理；`dispose()` 走 close → KILL_ON_JOB_CLOSE）。
2. `agent-runner/child.js`：
   - `normalizeChildIsolation` 支持 `job-object` 后端；平台 `auto` 映射 linux→`cgroup-v2`、win32→
     `job-object`、其它→`portable`；透传测试可注入的 `jobHostCommand/jobHostArgs/jobHostEnv/jobHostTimeoutMs`。
   - `#armIsolation` 改为 async：`job-object` 分支启动宿主 → ready → arm；成功事件含 `isolation:"job-object"`、
     `native:true`、`kill_on_job_close:true`、`job_assigned:true`、`job_id`、`limit_flags`、`cpu_rate_control`、
     `memory_mb`、`cpu_percent`、`pid`；宿主缺失/启动失败/arm 拒绝时降级 portable 并标注
     `degraded:true`、`requested_isolation:"job-object"`、`reason`（如 `access_denied_test` / `ENOENT`）。
   - cgroup v2：创建叶 cgroup 前按 parent→child 逐级启用 `memory`/`cpu` 控制器（`cgroup.subtree_control`），
     写 `memory.oom.group=1`；`child_isolation` 事件加 `kernel_enforced:true`、`oom_group:true`；
     `child_resource_exceeded` 事件加 `kernel_enforced:true`、`oom_kill`/`oom_group_kill`、`cgroup`、
     `action:"terminated_by_kernel"`；移除 cgroup 目录用 `removeCgroupTree`（cgroupfs 虚拟文件不能 unlink，
     递归后 `rmdir`）。
3. `agent-runner/compose.js`：`resolveChildIsolationPolicy` backend 白名单加入 `job-object`；
   `agent-runner/config.js` 注释同步（`AGENT_RUNNER_CHILD_ISOLATION_BACKEND` 可填 `job-object`，默认 `auto`）。
4. 新增测试与探针：
   - `agent-runner/test/fixtures/fake-win-job-host.mjs`（行 JSON 协议 fake 宿主，支持 arm 拒绝/内存通知/
     active_process_zero/操作日志）。
   - `agent-runner/test/child-isolation-enforced.test.mjs`：A1 覆盖平台映射、原生 API 源码锚、fake 宿主
     arm/breach/stop close、arm 拒绝与宿主缺失降级原因，win32 上追加真实 Windows Job Object 进程树
     终止与内存上限通知真跑；A2 覆盖缺 cgroup / 缺控制器降级原因、Linux 可写委派 cgroup 上真跑
     child+孙进程整树内核 OOM 且兄弟 child 继续服务。
   - `agent-runner/test/child-isolation.test.mjs`：更新 win32 `auto` 映射断言为 `job-object`，补
     `memory.oom.group`、`kernel_enforced`、`oom_group` 断言与 policy backend 白名单断言。
   - `scripts/test-wanxing-runtime-stories.mjs` 注册 `us-wxr-child-isolation-enforced.A1` / `.A2` 探针。
5. 新增 `acceptance.yaml`、spec delta、ADR-0037 与真机实测证据文档。

## 边界（本轮不做）

- 不修改 `product-blueprints/*.yaml`（故事 status 由 Tide gate/verdict 依证据结算），不修改历史归档 change、
  `openspec/specs/` 主规格与既有发布台账。
- 不改变默认关闭语义：未启用隔离时事件仍为 `{isolation:"off", enabled:false}`、spawn spec 逐字节不变。
- 不实现 macOS 原生沙箱（macOS 仍走 portable watchdog）；不变更网络/文件系统/权限安全隔离边界。
- Windows 的 Job Object 由 PowerShell 进程做 FFI 宿主，不引入原生 Node addon 编译链。

## 判据口径（2026-12-31 本 worktree 实测）

- A1：`node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-child-isolation-enforced --scenario A1`
  → `pass us-wxr-child-isolation-enforced.A1`（底层 `node --test --test-name-pattern "^A1" --test-reporter=tap
  agent-runner/test/child-isolation-enforced.test.mjs` → pass 1 / fail 0）。在真实 Windows 11 + Node
  v24.15.0 主机实测：Job Object arm（`KILL_ON_JOB_CLOSE+JOB_MEMORY+PROCESS_MEMORY` + CPU 硬上限）后
  child+grandchild 进程树随 Job 关闭全部死亡；超限触发内核 `PROCESS_MEMORY_LIMIT` 通知并记录
  `kernel_enforced:true`、`action:terminated_by_job`。
- A2：`node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-child-isolation-enforced --scenario A2`
  → `pass us-wxr-child-isolation-enforced.A2`（底层 `... "^A2" ...` → pass 1 / fail 0）。在真实 Linux
  6.1（cheap9，root 可写 cgroup v2）实测：`memory.oom.group=1` 下 runaway child+grandchild 被内核整树
  终止（`oom_kill=3`、`oom_group_kill=1`、`terminated_by_kernel`、`kernel_enforced:true`），同 runner
  兄弟 child 未受影响并继续服务；非 root（uid 65534，无 cgroup 委派权限）实测降级 portable，
  事件 `degraded:true`、`requested_isolation:"cgroup-v2"`、`reason:"EACCES"`。证据见
  `docs/tide/sprints/sprint-1798655533243/pkt-015-change-summary/real-host-evidence.md`。
