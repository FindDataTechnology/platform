# pkt-015 真机实测证据（us-wxr-child-isolation-enforced）

采集时间：2026-12-31（UTC+8）。测试包通过 tar 复制最小文件集到远端目录运行：
`agent-runner/child.js`、`agent-runner/win-job-object.js`、`agent-runner/win-job-object.ps1`、
`agent-runner/harness/{dsh,adapter}.js`、`packages/facet-kernel/src/harness.js`、
`lib/{dsh-tool-result,platform-credential-keys}.js`、`agent-runner/test/child-isolation-enforced.test.mjs`、
`agent-runner/test/fixtures/fake-win-job-host.mjs`。

## 1. Windows 原生 Job Object（A1）

主机：真实 Windows 11，Node v24.15.0，PowerShell 5.1（`ssh win`）。
远端目录：`C:/Users/chengsi/AppData/Local/Temp/pkt015/enforced`。

命令：

```text
node --test --test-name-pattern "^A1" --test-reporter=tap agent-runner/test/child-isolation-enforced.test.mjs
```

原始输出：

```text
TAP version 13
# Subtest: A1: Windows 原生 Job Object 后端——配置映射/内核 API/宿主协议/降级原因可断言，真机验证进程树随 Job 关闭终止与内存上限通知
ok 1 - A1: Windows 原生 Job Object 后端——配置映射/内核 API/宿主协议/降级原因可断言，真机验证进程树随 Job 关闭终止与内存上限通知
  ---
  duration_ms: 3681.3975
  type: 'test'
  ...
# real Windows Job Object tree kill: child_pid=2928 grandchild_pid=23264 job_id=1 limit_flags=KILL_ON_JOB_CLOSE+JOB_MEMORY+PROCESS_MEMORY kill_on_job_close=true
# real Windows Job Object memory limit: pid=22828 notification=PROCESS_MEMORY_LIMIT kernel_enforced=true action=terminated_by_job limit_mb=64
1..1
# tests 1
# suites 0
# pass 1
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 3876.9763
```

要点：
- Job Object arm 成功，`limit_flags=KILL_ON_JOB_CLOSE+JOB_MEMORY+PROCESS_MEMORY`、CPU 硬上限生效。
- 关闭 Job 句柄后 child（2928）与孙进程（23264）均终止（`KILL_ON_JOB_CLOSE` 内核路径）。
- 超 64MB 上限触发内核 `PROCESS_MEMORY_LIMIT` 通知，事件带 `kernel_enforced=true`、`action=terminated_by_job`。

## 2. Linux cgroup v2 内核整树终止（A2）

主机：cheap9，Linux 6.1.0-10-amd64，Node v22.23.5，root，`/sys/fs/cgroup` 为可写 cgroup2 且已委派
`cpuset cpu io memory hugetlb pids rdma misc` 控制器。
远端目录：`/tmp/pkt015-enforced`。

命令：

```text
node --test --test-name-pattern "^A2" --test-reporter=tap agent-runner/test/child-isolation-enforced.test.mjs
```

原始输出：

```text
TAP version 13
# Subtest: A2: Linux cgroup v2 内核级隔离——memory.oom.group 只杀超限 child+孙进程、兄弟 child 继续服务、事件带内核标记；无委派降级 portable 标 degraded
ok 1 - A2: Linux cgroup v2 内核级隔离——memory.oom.group 只杀超限 child+孙进程、兄弟 child 继续服务、事件带内核标记；无委派降级 portable 标 degraded
  ---
  duration_ms: 555.580622
  type: 'test'
  ...
# real cgroup v2 kernel run: root=/sys/fs/cgroup/agent-runner-e2e-2514658-1798656925297 runaway_pid=2514803 grandchild_pid=2514961 healthy_pid=2514859 oom_kill=3 oom_group_kill=1 hasOomGroupCounter=true action=terminated_by_kernel kernel_enforced=true
1..1
# tests 1
# suites 0
# pass 1
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 713.891628
```

清理核对：

```text
$ ssh cheap9 'ls /sys/fs/cgroup | grep -i agent-runner || echo NO_LEFTOVER_CGROUPS'
NO_LEFTOVER_CGROUPS
```

要点：
- 测试先断言每 child 独立 cgroup 写有 `memory.oom.group=1`、`memory.max=128MB`、`cpu.max`、`cgroup.procs`
  包含本 child pid；孙进程在 arm 后派生并落入 runaway 的 cgroup。
- 运行中 runaway 进程树（child 2514803 + grandchild 2514961）超过 128MB：内核 OOM 组杀，`oom_kill=3`、
  `oom_group_kill=1`，事件 `action=terminated_by_kernel`、`kernel_enforced=true`；两进程均死亡。
- 同 runner 兄弟 child（healthy 2514859）保持 cgroup 完整、进程存活，`turn` 在超限前后均正常返回。
- 测试退出后 `/sys/fs/cgroup` 无遗留 `agent-runner-e2e-*` 目录。

## 3. Linux 无 cgroup 委派诚实降级（A2 降级分支）

主机：同 cheap9，以非 root 账号 `nobody`（uid 65534）运行：该用户无法在 `/sys/fs/cgroup` 创建子 cgroup，
等价于未向 runner 委派 cgroups。脚本 `degrade-real.mjs` 使用真实 `AgentChild`，配置
`backend:"cgroup-v2"`、`cgroupRoot` 默认 `/sys/fs/cgroup`。

命令：

```text
su -s /bin/sh nobody -c "cd /tmp/pkt015-enforced && node degrade-real.mjs"
```

原始输出：

```text
REAL_LINUX_DEGRADE_RESULT {"platform":"linux","uid":65534,"backend":"portable","event":{"kind":"child_isolation","payload":{"isolation":"portable","enabled":true,"armed":true,"memory_mb":512,"cpu_percent":100,"pid":2520996,"requested_isolation":"cgroup-v2","degraded":true,"reason":"EACCES"}},"ok":true}
```

## 4. 本地（macOS）跨平台协议/配置/降级测试

```text
$ node --test --test-reporter=tap agent-runner/test/child-isolation-enforced.test.mjs
# tests 2 / # pass 2 / # fail 0（跳过 win32 真机 Job Object 与 Linux 真机 cgroup 分支，其它断言全跑）
$ node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-child-isolation-enforced --scenario A1
pass us-wxr-child-isolation-enforced.A1: ...
$ node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-child-isolation-enforced --scenario A2
pass us-wxr-child-isolation-enforced.A2: ...
```
