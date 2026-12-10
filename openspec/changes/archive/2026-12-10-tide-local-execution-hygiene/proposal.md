# Proposal

## Why

tide/facet 在上百台机器并发跑时，**本地执行泄漏**是隐形杀手：临时目录堆积、子进程句柄泄漏、僵尸进程累积、/tmp 撑满，导致宿主机资源耗尽、后续派发失败。实测已锤四类系统性泄漏：

1. **acp-drive.mjs**：5+ 个 `tmpdir()` 文件（ledger、log、task/重试）无清理；`spawn(..., {stdio:"ignore", detached:true})` 孤儿进程无句柄追踪
2. **facet.js verifyHarnessRound**：`mkdtemp` 临时目录仅正常路径清理（早期 return/throw 跳过 cleanup）；`detached: true` Unix 孤儿进程；opencode server finally 里 `kill` 但异常路径可能漏
3. **lint-changed / probe-close / e2e-** 等脚本：`mkdtempSync(tmpdir())` 创建临时目录，**多数无清理**（仅 e2e-broadcast-inbox 有 `rmSync`）
4. **通用模式**：`spawn(..., {detached:true, stdio:"ignore"})` 无句柄保存、无清理钩子；无统一的临时资源注册/释放机制

上百台机器并发时，这些泄漏线性放大 → 宿主机 /tmp 撑满、句柄耗尽、僵尸进程累积 → 派发卡死、CI 红、需人工清理。

## What Changes

- **统一临时资源工具 `withTempDir(fn)`**：所有 `mkdtemp`/`mkdtempSync` 迁移到统一工具，保证 `try/finally` 清理（含异常/早期 return）
- **临时资源注册表 `~/.facet/temp-registry.json`**：所有 `mkdtemp`/`spawn` 自动注册，进程退出（正常/异常/SIGINT/SIGTERM/SIGKILL）统一清理
- **子进程句柄追踪**：所有 `spawn` 返回的 `ChildProcess` 推入全局集合，进程退出时遍历 `child.kill()`；`detached:true` 仅在必须时用，并记录 PID 供清理
- **acp-drive 重构**：ledger/log/task 文件改用 `withTempDir`，完成后整体清理；`spawn("/tmp/run-worker-tracked.sh")` 改用非 detached 或记录 PID 进注册表
- **启动清理钩子**：启动时扫描 `tmpdir()` 下 facet 遗留文件，超过 24h 未访问自动清理（启动钩子）
- **lint-changed / probe-close / e2e-** 等脚本补清理

## Capabilities

### New Capabilities
- `tide-local-execution-hygiene`: tide/facet 本地执行的卫生闭环——临时资源统一注册/释放、子进程句柄追踪、异常安全清理、启动自动清理遗留

### Modified Capabilities

（无——底层执行逻辑不动，只补卫生机制）

## Impact

- `scripts/acp-drive.mjs`：ledger/log/task 改 `withTempDir`，spawn 记录 PID 进注册表
- `facet/cli/facet.js`：`verifyHarnessRound` 用 `withTempDir`，spawn 注册进全局集合，opencode server kill 纳入统一清理
- `scripts/lint-changed.mjs` / `probe-concurrent-turn-close.mjs` / `e2e-*.mjs` 等：改用 `withTempDir` 或补 `finally` 清理
- 新增 `lib/temp-registry.mjs`：注册表读写、进程退出钩子、启动清理钩子
- 技能：facet-install / tide-dispatch 补「本地执行卫生」参数说明