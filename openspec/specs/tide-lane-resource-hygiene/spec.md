# tide-lane-resource-hygiene Specification

## Purpose
TBD - created by archiving change tide-lane-orphan-reap. Update Purpose after archive.

## Requirements

### Requirement: 回合被判死时必须回收整棵子进程树

`scripts/tide-run-backlog.mjs` 的 `runWatchedTurn()` 在 POSIX 上 MUST 以独立进程组启动
回合子进程；当触发 `timeout`、`steward_zero_output` 或 `stdout_overflow` 时，MUST 在发送
信号前快照 `ps -axo pid=,ppid=` 的后代集合，向进程组及所有后代发送 SIGTERM；宽限期
`killGraceMs` 后仍存活的目标 MUST 收到 SIGKILL。Promise MUST NOT 在后代仍存活时提前 resolve
（SIGKILL 后最多等 1s 兜底）。后代判定 MUST 覆盖 detached 的 ACP agent 及其工具/vitest 子树。

#### Scenario: detached 孙进程随超时一起死

- **WHEN** 测试子进程 spawn 一个 `detached:true` 且忽略 SIGTERM 的孙进程，`runWatchedTurn({timeoutMs:500,killGraceMs:250})` 触发超时
- **THEN** 返回时 `kill(grandPid,0)` 必须抛 ESRCH；旧实现只 kill 直接子进程，孙进程存活

#### Scenario: 正常回合不被误杀

- **WHEN** 子进程在期限内正常输出并退出（含只写 openspec notes 的回合）
- **THEN** `killed` 为 null、退出码为 0，原有零产出/硬超时用例保持绿

### Requirement: ACP agent 进程组必须挂到进程级清理面

`agent-runner/harness/acp.js` 在 spawn ACP agent 后 MUST 调用
`registerChildProcess(proc,{group:true})`（POSIX），使 facet 进程收到 SIGTERM/exit 时
temp-registry 钩子能杀整个 ACP 进程组；正常 exit MUST 自动摘除登记，不积累旧 pid。

#### Scenario: 模块加载与清理面向量存在

- **WHEN** 执行 `import('./agent-runner/harness/acp.js')`
- **THEN** 成功导出 `AcpHarnessAdapter`，源码包含 `temp-registry.mjs` 与 `registerChildProcess(proc`

#### Scenario: temp-registry 既有清理行为不回归

- **WHEN** 运行 `node --test lib/temp-registry.mjs`
- **THEN** 15 组测试全绿（含 group:true 整组被杀、SIGINT 清扫）

### Requirement: /tmp/zombie-wt-* 必须按年龄与活进程 cwd 安全回收

`scripts/tide-worktree-gc.mjs` MUST 提供 `--zombie-only` 模式，只回收名称匹配
`^zombie-wt-`、mtime 超过最小年龄（默认 30 分钟）、且没有任何活进程 cwd 位于其内（含子目录）
的目录；`lsof -d cwd` 判不出时 MUST fail-closed 返回空候选。非 zombie-wt 名称 MUST NOT 删除。
`scripts/tide-launch.sh` MUST 每 600 秒运行一次 `--zombie-only --apply` 并把日志写到
`/tmp/tide-zombie-gc.log`。

#### Scenario: 只删超龄 quarantine，不碰新目录与其它目录

- **WHEN** 在临时根目录创建超龄 `zombie-wt-old-1`、新建 `zombie-wt-new-1`、超龄 `other-large-dir`，运行 `--zombie-only --apply`
- **THEN** 只有 `zombie-wt-old-1` 被删除；新目录与非 zombie 名目录保留

#### Scenario: 活进程 cwd 命中即跳过

- **WHEN** 某活进程 cwd 等于 `zombie-wt-x-0` 或其子目录
- **THEN** `zombieReclaimDecision` 返回 `ok:false` 且原因 `held by live process`

#### Scenario: 既有 drive worktree GC 语义不漂移

- **WHEN** 运行 `node --test scripts/test-tide-worktree-gc-change-match.mjs`
- **THEN** 14 组测试全绿
