# Tasks

## 1. 实现（us-wxr-child-isolation-enforced）

- [x] 1.1 `agent-runner/win-job-object.ps1`：PowerShell + C# P/Invoke 原生 Job Object 宿主（`CreateJobObjectW`、`SetInformationJobObject`：`KILL_ON_JOB_CLOSE|JOB_MEMORY|PROCESS_MEMORY` + CPU rate hard cap、`AssignProcessToJobObject`、`TerminateJobObject`、`CloseHandle`；完成端口事件 JSON 行协议）
- [x] 1.2 `agent-runner/win-job-object.js`：`WinJobObjectHost` 行 JSON 客户端 + `WinJobObjectGuard`（`memory_limit` → breach + terminate；`active_process_zero` → 清理；`dispose` → close/KILL_ON_JOB_CLOSE）
- [x] 1.3 `agent-runner/child.js`：`normalizeChildIsolation` 支持 `job-object` 与平台 `auto`（linux→cgroup-v2、win32→job-object）；`#armIsolation` async 并接入 `#armJobObject`（成功/失败降级事件字段完整）；cgroup v2 写 `memory.oom.group=1`、逐级启用控制器、`kernel_enforced` / `oom_group` 事件、`removeCgroupTree`
- [x] 1.4 `agent-runner/compose.js`（backend 白名单加 `job-object`）与 `agent-runner/config.js` 注释同步

## 2. 测试与场景探针

- [x] 2.1 新增 `agent-runner/test/fixtures/fake-win-job-host.mjs`（行 JSON 协议 fake 宿主，支持 arm 拒绝/内存通知/active_process_zero/操作日志）
- [x] 2.2 新增 `agent-runner/test/child-isolation-enforced.test.mjs`：A1（平台映射、原生 API 源码锚、fake 宿主 arm/breach/close、arm 拒绝/宿主缺失降级原因、win32 真机进程树终止+内存通知）；A2（缺 cgroup/缺控制器降级原因、Linux 可写 cgroup v2 真机 child+孙进程整树内核 OOM + 兄弟 child 继续服务）
- [x] 2.3 更新 `agent-runner/test/child-isolation.test.mjs`：win32 `auto`→`job-object`、`memory.oom.group`、`kernel_enforced`、`oom_group` 与 policy backend 白名单断言
- [x] 2.4 `scripts/test-wanxing-runtime-stories.mjs` 注册 `us-wxr-child-isolation-enforced.A1` / `.A2` 探针
- [x] 2.5 `openspec/changes/child-isolation-enforced/acceptance.yaml` 登记 A1/A2 两条 `command-succeeds` 场景
- [x] 2.6 `docs/adr/0037-child-isolation-enforced.md` 记录内核级后端决策、边界与真机证据；证据输出写入 `docs/tide/sprints/sprint-1798655533243/pkt-015-change-summary/real-host-evidence.md`

## 3. 验证（2026-12-31 实测）

- [x] 3.1 本地 `node --test agent-runner/test/child-isolation-enforced.test.mjs` → tests 2 / pass 2 / fail 0（非 win32 跳过 Windows 真机内核分支、非 Linux 跳过 cgroup 真机内核分支，协议与降级断言全跑）
- [x] 3.2 本地 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-child-isolation-enforced --scenario A1` → `pass us-wxr-child-isolation-enforced.A1`
- [x] 3.3 本地 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-child-isolation-enforced --scenario A2` → `pass us-wxr-child-isolation-enforced.A2`
- [x] 3.4 本地 `node --test --test-name-pattern "config/env knobs|cgroup-v2 backend|A2: 默认" agent-runner/test/child-isolation.test.mjs` → tests 3 / pass 3 / fail 0
- [x] 3.5 真实 Windows 主机（Windows 11 / Node v24.15.0，ssh win）：`node --test --test-name-pattern "^A1" --test-reporter=tap agent-runner/test/child-isolation-enforced.test.mjs` → pass 1 / fail 0；真机诊断：child_pid/grandchild_pid 随 Job 关闭死亡、`PROCESS_MEMORY_LIMIT` 通知（`kernel_enforced=true`、`action=terminated_by_job`、`limit_mb=64`）
- [x] 3.6 真实 Linux 主机（cheap9 / kernel 6.1 / Node v22.23.5，root 可写 cgroup v2）：`node --test --test-name-pattern "^A2" --test-reporter=tap agent-runner/test/child-isolation-enforced.test.mjs` → pass 1 / fail 0；真机诊断：`oom_kill=3`、`oom_group_kill=1`、`action=terminated_by_kernel`、`kernel_enforced=true`，runaway+grandchild 死亡而 healthy 继续服务；退出后 `/sys/fs/cgroup` 无遗留 `agent-runner*` 目录
- [x] 3.7 真实 Linux 无委派降级（cheap9 以 uid 65534 `nobody` 运行，无法在 `/sys/fs/cgroup` 创建子 cgroup）：`REAL_LINUX_DEGRADE_RESULT ... "backend":"portable","requested_isolation":"cgroup-v2","degraded":true,"reason":"EACCES","ok":true`
- [x] 3.8 `node scripts/check-story-acceptance-decl.mjs child-isolation-enforced` → `child-isolation-enforced: 2 scenario declaration(s) valid`
- [x] 3.9 对象实例校验 `validateObjectDocument`：`pkt-015-change-summary` 与 `pkt-015-architecture-impact` 均 `status=present`、`errors=[]`、`warnings=[]`
- [x] 3.10 `git diff --check` → exit 0；`git status` 仅本工作包预期文件

## Workflow follow-up

- 不手改 `product-blueprints/wanxing-runtime.yaml` 的故事 `status`；由 Tide gate/verdict 按上述证据结算。
- 归档时把 `specs/child-resource-isolation/spec.md` delta 合入 `openspec/specs/child-resource-isolation/spec.md`；本轮不移动归档目录。

## 4. 真机实测补证（2026-12-31，非 macOS 替身路径）

- [x] 4.1 真实 Linux 主机（cheap9，Debian 12，node v22.23.5，cgroup v2 已委派 cpu/memory）：上传 `agent-runner/ lib/ scripts/lib/ packages/ package.json` 到 `/tmp/child-iso-src` 运行 `node --test agent-runner/test/child-isolation-enforced.test.mjs` → `tests 2 / pass 2 / fail 0`；A2 内核路径真跑输出 `root=/sys/fs/cgroup/agent-runner-e2e-2607996-... runaway_pid=2608141 grandchild_pid=2608181 healthy_pid=2608170 oom_kill=3 oom_group_kill=1 hasOomGroupCounter=true action=terminated_by_kernel kernel_enforced=true`（runaway 与孙进程被内核整树终止，healthy child 存活继续服务）。
- [x] 4.2 真实 Windows 主机（win-admin，Windows 10 19044，node v24.20.0）：上传同包到 `C:\facet\child-iso-src` 运行同一测试 → `tests 2 / pass 2 / fail 0`；A1 真机输出 `real Windows Job Object tree kill: child_pid=2692 grandchild_pid=4644 job_id=1 limit_flags=KILL_ON_JOB_CLOSE+JOB_MEMORY+PROCESS_MEMORY kill_on_job_close=true`，以及 `real Windows Job Object memory limit: pid=22608 notification=PROCESS_MEMORY_LIMIT kernel_enforced=true action=terminated_by_job limit_mb=64`（关闭 Job 句柄终止整棵进程树；Job 内存上限通知经内核触发并 TerminateJobObject）。
- [x] 4.3 判定：A1（win32 Job Object）与 A2（Linux cgroup v2）在真机内核路径通过，macOS 上跑的 fake-host/降级路径仅为协议回归。
