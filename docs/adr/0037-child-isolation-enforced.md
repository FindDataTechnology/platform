# ADR-0037：子进程资源边界落到内核级（Windows Job Object / Linux cgroup v2 整树）

- 状态：Accepted（2026-12-31，us-wxr-child-isolation-enforced / pkt-015）
- 相关：`agent-runner/win-job-object.ps1`、`agent-runner/win-job-object.js`、`agent-runner/child.js`、`agent-runner/compose.js`、`agent-runner/config.js`
- 前置：ADR-0036（child-resource-isolation）
- 规格：`openspec/changes/child-isolation-enforced/specs/child-resource-isolation/spec.md`

## 背景

ADR-0036 落地的隔离只在 Linux cgroup v2（单 cgroup、`memory.max`/`cpu.max`，未写 `memory.oom.group`）有
内核边界；Windows 走 portable 采样 watchdog（轮询 RSS/CPU 后 `SIGKILL` 单 pid），无法覆盖孙进程，也不是
内核强制。故事 `us-wxr-child-isolation-enforced` 要求：Windows 用原生 Job Object 覆盖进程树，Linux cgroup v2
在真机端到端实测（超限 child+孙进程只杀该树、兄弟 child 继续服务、事件带内核级标记；无委派降级 portable
标 degraded）。

## 决策

1. **Windows：PowerShell FFI 宿主持有一个 Win32 Job Object / child。**
   `win-job-object.ps1` 内嵌 C# P/Invoke：`CreateJobObjectW` → `SetInformationJobObject` 写
   `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_JOB_MEMORY | JOB_OBJECT_LIMIT_PROCESS_MEMORY`
   + `JobObjectCpuRateControlInformation`（`ENABLE|HARD_CAP`，`CpuRate=cpuPercent*100`）→
   `AssignProcessToJobObject` 把 child pid 加入 Job；完成端口把 `JOB_OBJECT_MSG_JOB_MEMORY_LIMIT` /
   `PROCESS_MEMORY_LIMIT` / `ACTIVE_PROCESS_ZERO` 等事件以行 JSON 推回 Node。关闭唯一 Job 句柄
   （`close`/`dispose`/宿主退出）走内核 `KILL_ON_JOB_CLOSE`，整棵进程树（含孙进程）随同终止。
   不引入原生 Node addon 编译链；PowerShell 进程只做 FFI 宿主，边界语义完全在 kernel32 Job Object。
2. **`child.js` 按平台选后端，降级必须显式。** `normalizeChildIsolation` 的 `auto` 映射：
   linux→`cgroup-v2`、win32→`job-object`、其它→`portable`，也支持显式 `job-object`。`#armIsolation`
   改为 async；Job Object arm 成功事件记录 `native:true`、`kill_on_job_close:true`、`job_assigned:true`、
   `job_id`、`limit_flags`、`cpu_rate_control`；宿主缺失（`ENOENT`）、启动失败、`{ok:false, reason}` 拒绝
   时退回 portable watchdog 并标注 `degraded:true`、`requested_isolation:"job-object"`、`reason`。
   `WinJobObjectGuard` 收到 `memory_limit` 后发 `child_resource_exceeded`（`resource:"memory"`、
   `action:"terminated_by_job"`、`kernel_enforced:true`、`job_object:true`、`notification`、`notified_pid`）
   并调用 `TerminateJobObject`；`dispose()` 调 `close` 走 KILL_ON_JOB_CLOSE。
3. **Linux cgroup v2：整树 OOM + 逐级控制器委派 + 真实内核标记。** 创建叶 cgroup 前按
   `cgroupRoot → agent-runner → leaf` 顺序写 `cgroup.subtree_control` 启用 `memory`/`cpu`（避免先建叶
   目录导致接口文件不出现）；叶 cgroup 写 `memory.max`、`memory.oom.group=1`、`cpu.max`、`cgroup.procs`。
   `child_isolation` 事件加 `kernel_enforced:true`、`oom_group:true`；`memory.events` 的 `oom_kill` 或
   `oom_group_kill` 增量触发 `terminated_by_kernel` 事件并携带 `kernel_enforced:true`、`oom_kill`、
   `oom_group_kill`、`cgroup`。cgroupfs 虚拟文件不可 unlink，目录清理用 `removeCgroupTree`（递归后
   `rmdir` 兜底）；降级事件照旧标注 `degraded:true`、`requested_isolation:"cgroup-v2"`、`reason`。
4. **测试分层：协议/降级跨平台跑，内核路径真机跑。** `fake-win-job-host.mjs` 跨平台验证行 JSON 协议、
   arm/breach/close 与降级原因；真实 Windows 分支在 win32 上跑真实 Job Object（进程树终止 + 内存上限
   通知）；真实 cgroup v2 分支在可写委派 Linux 上跑真实内核 OOM 与兄弟 child 继续服务；无委派环境走
   降级断言。探针注册在 `scripts/test-wanxing-runtime-stories.mjs` 的
   `us-wxr-child-isolation-enforced.A1/.A2`。

## 边界（不拥有）

- 不是安全沙箱：只约束资源用量（内存/CPU/进程树随 Job 边界），不做文件系统/网络/权限隔离。
- 不负责调度、容量规划、跨 host 迁移；不改变默认关闭语义与 spawn spec 字节兼容。
- macOS 仍用 portable watchdog，不实现原生沙箱；不改 `product-blueprints/` 或历史归档。

## 后果与代价

- 每个 Windows child 多一个 PowerShell FFI 宿主进程（启动需 Add-Type 编译和一次 ready 握手，约数百 ms）；
  Job Object 的 `JOB_MEMORY`/`PROCESS_MEMORY` 限额按 commit 内存计，Node 分配触顶可能先收到内核通知再被
  TerminateJobObject 终止；拒绝或缺失时仍可降级 portable 且原因可断言。
- Linux cgroup v2 在无委派权限的主机上仍降级 portable；`memory.oom.group=1` 依赖内核支持
  `memory.oom.group_kill` 计数（6.1 实测存在，事件同时用 `oom_kill` 兜底）。
- Node 侧仍通过轮询 `memory.events` 观察 Linux OOM 结果（poll 默认 500ms）；内核终止本身是强制的，轮询只
  负责把既成事实记成事件并清理目录。

## 验证（2026-12-31）

- 本地：`node --test agent-runner/test/child-isolation-enforced.test.mjs` → tests 2 / pass 2 / fail 0；
  `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-child-isolation-enforced --scenario A1|A2` → pass。
- 真实 Windows 11 / Node v24.15.0（ssh win）：A1 探针 `pass 1 / fail 0`，真机诊断记录 Job Object 关闭后
  child+grandchild 均死亡（`KILL_ON_JOB_CLOSE+JOB_MEMORY+PROCESS_MEMORY`）与 `PROCESS_MEMORY_LIMIT`
  内核通知（`kernel_enforced=true`、`action=terminated_by_job`、`limit_mb=64`）。
- 真实 Linux 6.1 / Node v22.23.5（cheap9，可写委派 cgroup v2）：A2 探针 `pass 1 / fail 0`，真机诊断
  `oom_kill=3`、`oom_group_kill=1`、`terminated_by_kernel`、`kernel_enforced=true`，runaway+grandchild
  死亡且 healthy 继续 turn；无遗留 cgroup 目录。
- 真实 Linux 无委派（cheap9 以 uid 65534 运行）：降级 portable，事件 `degraded:true`、
  `requested_isolation:"cgroup-v2"`、`reason:"EACCES"`。
- 完整输出见 `docs/tide/sprints/sprint-1798655533243/pkt-015-change-summary/real-host-evidence.md`。
