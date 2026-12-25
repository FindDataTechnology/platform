# Design: tide-no-orphan-subprocesses

## D1. 为什么不能继续用 `execFileSync` 超时

Node 的 `execFileSync(..., { timeout })` 在超时后只向**直接子进程**发送
`killSignal`；它既不知道子进程又拉起了谁，也不会向进程组发信号。对
`sh -c "npm run ci"` 来说死的是 `sh`，`npm` 与 vitest forks 仍在原进程组
（泵的 `PGID=6805`）里运行。要真正收干净必须同时满足：

1. 子命令自成进程组（`detached: true`），这样 `kill(-child.pid, signal)` 能覆盖
   普通 descendants；
2. 在父进程死前抓一次 PPID 后代快照，防止 ACP/CLI 再 `detached` 一层逃出组；
3. 先 `SIGTERM`，宽限后 `SIGKILL`；
4. 同步调用面也需要“有人能在阻塞时跑定时器”。`evaluateAcceptance` 是同步 API，
   不能为了它把整条调用链改成 async，因此用一个独立 Node helper 承担
   spawn + 定时器 + 信号处理，父进程用 `execFileSync` 等 helper；
   helper 的输出/退出码通过临时 JSON 文件回传，避免污染命令 stdout。

## D2. 新模块边界

- `packages/facet-acceptance/src/process-tree.js`
  - 导出 `runProcessTreeSync(command, args = [], opts = {})`
    → `{ status, signal, stdout, stderr, timedOut, error }`；
    返回不抛（spawn 失败归一为 `error`/`status:null`），方便 evaluator 按
    既有 `catch` 语义处理。
  - 同一文件带 CLI 入口（`isMain`）作为 helper，由父进程
    `execFileSync(process.execPath, [fileURLToPath(import.meta.url), "--opts", optsFile], ...)` 调用。
    父侧 outer timeout 设 `timeoutMs + killGraceMs + 5000` 兜底；helper 自己
    处理正常超时，父侧超时触发时 helper 的 `SIGTERM` handler 立即清理 child group。
  - 保留 `facet/acceptance/acceptance.js` 的 relocation 契约：改成 re-export shim
    （测试已允许），或复制并保持同模块导入；优先 `export * from
    "../../packages/facet-acceptance/src/acceptance.js";`，避免两份超时逻辑漂移。
  - 包公开面仍只导出 `acceptance.js` 内容；`process-tree.js` 可被 runner 通过相对路径
    import，不新增 npm 依赖。

- 复用而非重写 `runWatchedTurn`：保持现有 `descendantPidsOf`/watch/steward 行为，
  增加一个模块级 `activeTurnGroups` 注册表（记录 child.pid + 当前后代快照）和
  `killAllActiveTurns(graceMs)`；`runWatchedTurn` 启动时登记、close/settle 时注销。
  `installExitClaimRelease` 增加可选 `cleanup` 回调（在 `teardown()` 里先执行）。
  runner 的 `closeSessions` 回调里调用 `killAllActiveTurns`（或独立 cleanup 回调），
  保证 signal exit 先杀树再退出。

## D3. auto-regate 超时策略

- 预检（`P0` 预检 regate，line ~5895）：保持有界快速路径，默认
  `TIDE_PRECHECK_REGATE_TIMEOUT_MS=60000`；**不是**正确性判定，超时只表示
  “预检未确认，继续派真实回合”。它必须在超时后把整棵 `tide-regate` 树杀掉。
- settle 后自动 regate（`runAutoRegate({ timeoutMs })` 调用点）：默认超时由
  `resolveAutoRegateTimeoutMs(task, env)` 计算 = `sum(command-succeeds /
  output-contains 的 timeoutMs || 120000) + 30000`，下限 120s，上限
  `TIDE_AUTO_REGATE_TIMEOUT_MS`（默认 900000）。避免 60s 切断真实长测试，
  也避免一条挂死判据无限阻塞 runner。
- 现行 `runAutoRegate` 的 `execFile` 注入口保留（单测可注入），但生产默认走
  `runProcessTreeSync`；新增单测断言超时后假 regate 的孙进程被收掉。

## D4. 安全边界

- 只向自己 spawn 的 child.pid / `-child.pid` 进程组及启动时抓到的 PPID 后代发信号；
  不做 `pgrep vitest` / 路径前缀扫描，不触碰其他 worktree、用户应用或其他项目。
- helper 的临时 JSON 文件放 `os.tmpdir()` 下独立 mkdtemp，`finally` 清理；不写仓库。
- 测试覆盖：超时杀孙进程、父进程 SIGTERM 杀孙进程、无关同用户进程存活、正常命令
  stdout/exit code 透传。

## D5. 风险与回滚

- 兼容风险：`runProcessTreeSync` 往返多一个 Node helper 进程，启动开销约几十 ms；
  acceptance 命令本来多在秒级以上，可接受。若 helper 不存在/不可执行，按
  `status:null,error` 返回让 evaluator 判 unknown/fail（绝不静默 pass）。
- 回滚粒度：三个接线点（acceptance、runAutoRegate、runner exit cleanup）各自有独立
  测试；保留现有 `execFile` 注入口，可按需退回。没有 DB schema / 对外 API 变化。