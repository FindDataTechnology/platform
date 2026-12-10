# Design

## Context

四类系统性泄漏（代码取证）：
1. acp-drive.mjs：5+ tmpdir 文件无清理 + detached 孤儿进程
2. facet.js verifyHarnessRound：mkdtemp 仅正常路径清理 + detached 孤儿 + opencode server kill 漏
3. lint-changed/probe-close/e2e-*：mkdtempSync 无清理
3. 通用模式：spawn detached 无句柄追踪，无统一注册/释放机制

约束：上百台机器并发，泄漏线性放大 → 宿主机资源耗尽。

## Goals / Non-Goals

**Goals**
- 零临时目录泄漏、零句柄泄漏、零僵尸进程
- 统一工具 `withTempDir` 覆盖所有临时目录创建点
- 注册表 + 进程退出钩子 兜底所有异常路径
- acp-drive / facet.js / lint 等全面迁移

**Non-Goals**
- 不改任务核心逻辑（派发/收敛/合并）
- 不引入重型依赖（仅用 Node 原生 fs/child_process/os）
- 不改任务调度/收敛/合并逻辑

## Decisions

**D1：withTempDir(fn) 统一工具。** 创建临时目录 → 执行 fn → finally 删除。同步版 `withTempDirSync` 用于同步脚本。所有 mkdtemp/mkdtempSync 迁移至此。

**D2：注册表双轨（内存 + 持久化）。** 内存 WeakMap/Set 快速读写；持久化 `~/.facet/temp-registry.json` 跨进程兜底。启动时加载、清理 24h 遗留。

**D3：进程退出钩子兜底。** `process.on('exit'|'SIGINT'|'SIGTERM')` 遍历注册表清理。SIGKILL 无法捕获，依赖启动清理钩子兜底。

**D4：子进程统一集合。** 所有 spawn 返回的 ChildProcess 推入全局 Set；退出钩子遍历 `child.kill('SIGKILL')`。detached:true 仅必要时用，且记录 PID。

**D5：acp-drive / facet.js / lint 等全面迁移。** 逐文件替换，不留死角。

## Risks / Trade-offs

- [注册表并发写] → 单进程单线程，直接 writeFileSync 幂等；多进程并发极少（各自独立 registry 文件）
- [清理正在用的目录] → 只清理注册表里的路径，且只在进程退出/任务结束时清理，不会误删进行中资源
- [SIGKILL 无法捕获] → 启动清理钩子兜底（24h TTL），极端情况下下次启动自动清理

## Migration Plan

1. 新增 `lib/temp-registry.mjs`（注册表、钩子、清理工具）
2. 迁移 acp-drive.mjs（优先级最高，泄漏最重）
3. 迁移 facet.js verifyHarnessRound
4. 迁移 lint-changed / probe-close / e2e-* 等脚本
5. 技能：facet-install / tide-dispatch 补卫生参数说明
6. 收口：validate → archive

## Open Questions

无。