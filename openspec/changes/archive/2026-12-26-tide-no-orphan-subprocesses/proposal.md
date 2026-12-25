---
story: none
story_exempt_reason: "纯工具/测试基建：子进程超时清理属于调度器资源治理机制面，不直接对应单一产品故事；产品故事由现有蓝图承接"
---
# Proposal: tide-no-orphan-subprocesses

## Why（真实事故与机制缺口）

2026-12-22 19:05 本机实测 4 个孤立 `node (vitest N)` 进程：

- `PPID=1`、`PGID=6805`（泵的 slot-worker 进程组），`LSTART=18:10:41`，cwd 为
  `paas-tide-pump-wt-drive-component-library-base-ui-wt/packages/facet-components`；
  `sample` 显示单进程 physical footprint 2.1G，4 个进程在主线程 uncaught exception
  报告循环里空转，直到 19:06 人工 `kill -TERM` 才释放；当天 swap 已用到 91%。
- 时间线：`component-library-base-ui` 的 `pull-pool-...-jlcp4` 波于 18:09:50 建立，
  18:10:41 正好是该波 runner 对 `bl-component-library-base-ui--3.1` 做预检 regate
  后约 51s；该卡 acceptance 含 `npm --prefix packages/facet-components run ci`
  （内部 `vitest run` 默认 4 个 fork worker）。

代码级根因（两处超时都只杀直接子进程，不杀进程组/后代）：

1. `scripts/tide-run-backlog.mjs::runAutoRegate` 用
   `execFileSync(process.execPath, autoRegateArgs(...), { timeout: 60_000 })`
   跑 `tide-regate.mjs`。60s 到点只向 `tide-regate.mjs` 发信号；`tide-regate`
   自己拉起的 `sh -c ...` / `npm` / `vitest` 仍在 `PGID=6805` 里继续跑。
2. `packages/facet-acceptance/src/acceptance.js` 的 `command-succeeds` 与
   `output-contains` 分支用 `execFileSync("sh", ["-c", cmd], { timeout: ... })`；
   默认超时 120_000ms，且只杀 `sh`，不杀 `npm`/`vitest` 等孙进程；外层
   auto-regate 的 60s 又永远先于内层 120s 触发，所以只要验收命令超过 60s
   就系统性地留下孤儿。
3. runner 的 exit hook（`lib/tide-runner-lifecycle.js`）只释放 claim、关会话、
   关 wave，不回收仍在跑的 `runWatchedTurn` 子进程树（`facet chat` 是
   `detached` 的）；runner 被外部 SIGTERM 时同样可能留下孤儿。
4. `runWatchedTurn` 的 `descendantPidsOf` + 进程组 kill 只在超时/零产出路径
   生效，没有覆盖外部信号退出；两套命令执行路径各自实现，缺乏统一的
   “超时必杀整棵进程树”契约。

这不是一次性偶发：任何 acceptance 命令超过 `runAutoRegate` 的 60s 上限，
都会走同一条泄漏路径；项目内大量 `npm run ci` / vitest 验收都满足该条件。

## What Changes

1. **进程树执行器（`packages/facet-acceptance/src/process-tree.js`）**
   - 提供同步调用面 `runProcessTreeSync(command, args, opts)`：在 POSIX 上让
     子命令自成进程组/会话（`detached`），捕获 stdout/stderr，超时/取消时按
     `进程组 + PPID 后代快照` 发 `SIGTERM`，宽限后 `SIGKILL`；只杀自己创建的
     进程树，绝不按名字/路径扫杀无关进程。
   - 通过独立 Node helper 进程执行，保证同步调用方（`execFileSync` 语义）也能
     在阻塞期间由 helper 的定时器/信号处理器完成清理；父进程死亡或 helper 收到
     `SIGTERM`/`SIGINT`/`SIGHUP` 时同样先杀目标进程组再退出。
   - 带 `timedOut` 标志和退出码/信号，供调用方区分超时与普通失败。

2. **acceptance 命令执行接入（`acceptance.js` + `facet/acceptance/acceptance.js`）**
   - `command-succeeds` 与 `output-contains` 的 `sh -c cmd` 改走
     `runProcessTreeSync`，保留 `assertion.timeoutMs`（默认 120s）与现有
     pass/fail/unknown 语义、stdout 捕获语义。
   - 验收命令超时或父进程被杀时，`sh`、`npm`、`vitest` 等整棵进程树必须消失，
     不能留 `PPID=1` 的 fork worker。

3. **auto-regate 接入与超时对齐（`scripts/tide-run-backlog.mjs`）**
   - `runAutoRegate` 改走 `runProcessTreeSync` 跑 `tide-regate.mjs`；超时/取消
     时整棵 regate 树被清理。
   - 派发前预检保持有界（默认 60s，可用环境变量覆盖），但只作为“预检未通过，
     继续正常回合”的快速路径；结算后的自动 regate 超时不得短于该卡验收命令
     预算（由 acceptance `timeoutMs` 求和 + 宽限推导，可配上限），避免 60s
     硬切掉真实长测试。
   - 超时语义保留：仍返回 `{ ran, code, output, reason }`，不抛异常。

4. **runner 退出清理活跃 turn 树（`scripts/tide-run-backlog.mjs` + `lib/tide-runner-lifecycle.js`）**
   - `runWatchedTurn` 注册活跃子进程组；runner 收到 `SIGTERM`/`SIGINT`/`SIGHUP`
     或 uncaughtException 时，在释放 claim / 关 wave 之前先对全部活跃 turn 树
     做进程组 + 后代清理（grace 后 SIGKILL），再退出。
   - 不改变正常超时/零产出/steward 判死行为。

## Non-Goals

- 不按路径/进程名/用户目录扫描并自动杀进程；只清理自己 spawn 的进程树。
- 不改 acceptance 判据种类、评分语义或 `evaluateAcceptance` 的同步 API。
- 不自动清理历史已经孤儿化的 vitest 进程（本轮已人工止损一次；后续由
  prevention + 测试保障）。
- 不修改 `tide-worktree-ownership` change 或其 worktree 管理逻辑。

## 判据摘要

- `node --test packages/facet-acceptance/src/process-tree.test.mjs`
- `node --test --test-name-pattern="acceptance command timeout kills descendant tree" scripts/test-acceptance-process-tree.mjs`
- `node --test --test-name-pattern="auto-regate timeout kills process tree" scripts/test-tide-auto-regate-orphans.mjs`
- `node --test --test-name-pattern="runner exit kills active turn tree" scripts/test-runner-exit-child-cleanup.mjs`
- 既有回归：`node --test scripts/test-auto-regate.mjs scripts/test-steward-probe.mjs packages/facet-acceptance/src/acceptance.test.mjs test/acceptance-command-spelling.test.mjs`
- `openspec validate tide-no-orphan-subprocesses --strict`