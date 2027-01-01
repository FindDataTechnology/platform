# tide-local-execution-hygiene Specification

## Purpose
tide/facet 在任何并发规模下本地执行 SHALL 零临时资源泄漏、零句柄泄漏、零僵尸进程：所有临时目录/文件/子进程在任务结束（正常/异常/信号）时自动回收，启动时自动清理遗留。

## Requirements

### Requirement: 统一临时目录工具 withTempDir

所有创建临时目录的代码 SHALL 使用统一工具 `withTempDir(fn)`（异步）或 `withTempDirSync(fn)`（同步），二者 SHALL：
- 创建临时目录（`mkdtemp`/`mkdtempSync`，前缀 `facet-`）
- 执行传入函数 `fn(dir)`
- **保证** 在 `finally` 块中递归删除该目录（含异常、早期 return、throw）
- 返回目录路径供调用者使用

#### Scenario: 早期 return 不泄漏临时目录
- **WHEN** `withTempDir(async (dir) => { if (cond) return; ... })` 提前返回
- **THEN** 临时目录仍被递归删除，`tmpdir()` 下无残留

### Requirement: 临时资源注册表与进程退出统一清理

`lib/temp-registry.mjs` SHALL 提供：
- `registerTempDir(path)` / `registerChildProcess(child)` 将资源登记到内存表 + 持久化 `~/.facet/temp-registry.json`
- 进程收到 `exit`/`SIGINT`/`SIGTERM`/`SIGKILL`（尽力）时，遍历表递归删除目录、杀掉子进程（`child.kill('SIGKILL')`）
- 启动时读取注册表，清理所有超过 24h 未访问的遗留路径

#### Scenario: SIGINT 中断 tide 回合
- **WHEN** 运行中的 tide 回合收到 SIGINT
- **THEN** 所有已注册的临时目录被删除、所有已注册子进程被 SIGKILL，`tmpdir()` 下无残留

### Requirement: 子进程句柄追踪与统一杀掉

所有 `spawn` 返回的 `ChildProcess` SHALL 调用 `registerChildProcess(child)` 登记；`detached:true` 仅在必须时使用且 **MUST** 记录 PID 供清理。进程退出钩子遍历集合 `child.kill('SIGKILL')`。

#### Scenario: acp-drive spawn 孤儿进程被回收
- **WHEN** `acp-drive` spawn detached 子进程后父进程异常退出
- **THEN** 子进程 PID 在注册表中，进程退出钩子杀掉它，无僵尸进程残留

### Requirement: acp-drive / facet.js / lint-changed 等脚本全面迁移

`acp-drive.mjs` SHALL 用 `withTempDir` 处理 ledger/log/task 文件，spawn 记录 PID，完成后整体清理。
`facet.js verifyHarnessRound` SHALL 用 `withTempDir`，spawn 注册进全局集合，opencode server kill 纳入统一清理。
`lint-changed.mjs` / `probe-concurrent-turn-close.mjs` / `e2e-*.mjs` SHALL 改用 `withTempDirSync` 或补 `finally` 清理。

#### Scenario: 并发 50 个 acp-drive 回合
- **WHEN** 并发跑 50 个回合，随机中断一半
- **THEN** 结束后 `tmpdir()` 下无残留 ledger/log/task 文件、无僵尸进程

### Requirement: 启动清理钩子清理遗留

进程启动时 SHALL 扫描 `tmpdir()` 下 `facet-*`、`acp-drive-*` 等前缀的文件/目录，超过 24h 未访问（atime/mtime）自动删除。

#### Scenario: 上次崩溃遗留的临时文件
- **WHEN** 启动 tide/facet 任何命令
- **THEN** 超过 24h 的遗留临时文件/目录被自动删除，不阻塞当前运行
