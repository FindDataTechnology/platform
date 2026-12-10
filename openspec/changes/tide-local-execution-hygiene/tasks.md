# Tasks

## 1. 统一临时资源工具与注册表

- [ ] 1.1 新增 `lib/temp-registry.mjs`：
  - `withTempDir(fn)` / `withTempDirSync(fn)`：创建 `facet-` 前缀临时目录 → 执行 fn → finally 递归删除（含异常/早期 return）
  - `registerTempDir(path)` / `registerChildProcess(child)`：内存 Set + 持久化 `~/.facet/temp-registry.json`
  - 进程钩子：`exit`/`SIGINT`/`SIGTERM` 遍历清理目录、杀进程；启动时清理 24h 遗留
  - 单测：`withTempDir` 早期 return/throw 仍清理；进程 SIGINT 触发清理

## 2. acp-drive.mjs 全面迁移（优先级最高）

- [ ] 2.1 ledger/log/task 文件改用 `withTempDir`，完成后整体清理（无残留 ledger/log/task 文件）
- [ ] 2.2 `spawn("/tmp/run-worker-tracked.sh", ..., {detached:true})` 改为非 detached 或注册 PID 进注册表，父进程退出时自动杀掉
- [ ] 2.3 单测：并发 50 回合随机中断 → 无残留文件、无僵尸进程

## 3. facet.js verifyHarnessRound 迁移

- [ ] 3.1 `verifyHarnessRound` 用 `withTempDir` 包裹，temp 目录保证清理（含早期 return/throw）
- [ ] 3.2 `spawn(..., {detached: true})` 改为注册进全局子进程集合；opencode server kill 纳入注册表（已有 finally 补全）
- [ ] 3.3 单测：并发 20 探针并发中断 → 无残留 `facet-key-round-*` 目录、无孤儿子进程

## 4. 其余脚本迁移

- [ ] 4.1 `lint-changed.mjs`：`mkdtempSync(tmpdir())` → `withTempDirSync` 或补 `finally rmSync`
- [ ] 4.2 `probe-concurrent-turn-close.mjs`：两个 `mkdtempSync` 同理
- [ ] 4.3 `e2e-meeting-agent.mjs` / `e2e-broadcast-inbox.mjs` / `probe-concurrent-turn-close.mjs` 等：补 `finally` 清理

## 5. 启动清理钩子

- [ ] 5.1 `lib/temp-registry.mjs` 导出 `cleanupStale()`：启动时扫描 `tmpdir()` 下 `facet-*`、`acp-drive-*` 等前缀，超过 24h 未访问自动删除
- [ ] 5.2 `facet` / `tide` / 各脚本入口调用 `cleanupStale()`（极低开销，异步不阻塞）

## 6. 验收（真跑）

- [ ] 6.1 并发 50 个 `acp-drive` 回合随机中断 → `tmpdir()` 无残留文件、无僵尸进程
- [ ] 6.2 并发 20 个 `facet verifyHarnessRound` 中断 → 无残留目录、无孤儿子进程
- [ ] 6.3 并发 10 次 `lint-changed` / `probe-close` 等脚本 → 无残留临时目录
- [ ] 6.4 发送 SIGINT 中断运行中的 tide 回合 → 临时资源全部清理、无句柄泄漏
- [ ] 6.5 `openspec validate tide-local-execution-hygiene --strict` 通过；archive 前备份 specs；archive 并提交

## Workflow follow-up

- 新增 `lib/temp-registry.mjs` 进公开包闭包检查（build-facet-tide.mjs）
- 环境变量 `FACET_TEMP_TTL_HOURS`（默认 24）可配置 TTL，文档进 README