---
story: none
story_exempt_reason: "纯运维/可靠性修复：tide.yaml v3 的九条故事讲交付与台账，不覆盖「lane 子进程孤儿与 /tmp quarantine 垃圾」；这是巡检实测的资源卫生缺陷，不改产品故事，补故事须主人先批蓝图修订，本轮 out_of_scope"
---
# Proposal: tide-lane-orphan-reap

## Why（2026-12-22 巡检 #71 + 05:27 补记实测）

1. **回合超时只杀直接子进程，detached 孙进程被 launchd 收养成 PPID=1 孤儿。**
   `scripts/tide-run-backlog.mjs` 的 `runWatchedTurn()` 原先 `spawn(facet)` 不带 `detached`，
   超时/零产出/输出溢出时只 `child.kill('SIGTERM')`；`agent-runner/harness/acp.js` 又把
   ACP agent `detached:true` 放进自己的进程组。父 facet 一死，ACP agent 与它拉起的
   vitest/工具进程全部成了 PPID=1，父进程的 `child.kill()` 永远够不到。
   05:00–05:19 实测：4 个 `openclaw-acp` 孤儿（PID 8625/31704/47110/67187，cwd 在
   `paas-tide-drive-acp-harness-ex-wt`、两个 `zombie-wt-acp-harness-execute-rollout-*`、
   `paas-tide-pump-wt`）与 2 个 `node (vitest 1/2)` 孤儿（PID 63602/63603，cwd 在
   `paas-tide-drive-component-library-base-ui-wt/packages/facet-components`）都符合这个形状；
   另有 6 个 PPID=1 的旧 `zsh -c find` 卡在 zombie-wt 里。
2. **`/tmp/zombie-wt-*` 只生产不回收。** `scripts/tide-slot-worker.mjs` 把不健康的 lane
   worktree `mv` 到 `/tmp/zombie-wt-<slug>-<ts>` 隔离，但没有任何脚本清理它；
   `tide-worktree-gc.mjs` 只 GC `drive/*` 分支 worktree，且只在磁盘 used% ≥85 才动手。
   巡检实测 25 个目录 / 3.5G；再加 `mutprobe33`、`regateA`、`pm-exportshape*` 等旧测试副本，
   数据卷从 #71 的 9.4GiB 跌到 05:15 的 **5.3GiB**，swap 94.6%、load 58.79；
   人工清理 5.8G 后回到 15GiB/45%。
3. **没有把 ACP 子进程挂到进程级清理面。** `lib/temp-registry.mjs` 已有
   `registerChildProcess(child,{group:true})` + exit/SIGINT/SIGTERM `cleanupAll()`，
   但 `acp.js` 没有使用它；所以 facet 被 `tide ask` 的 `execFileSync(timeout)` 或其他
   SIGTERM 路径杀死时，ACP 组也不会被清扫。
4. **这是系统性缺陷，不是偶发。** 只要回合超时或 worker 被杀，同类孤儿就会继续产生；
   05:15 前已观察到上一轮同一 `component-library-base-ui` worktree 的 vitest 孤儿
   （PID 30176/30177，约 4.3GB，已清理），说明复发模式成立。

## What Changes

1. **`scripts/tide-run-backlog.mjs` — 回合收尾按进程树杀**
   - `runWatchedTurn()` 在 POSIX 上以 `detached: true` 启动 facet，让非 detached 的工具子进程进入同一进程组。
   - 触发 `timeout` / `steward_zero_output` / `stdout_overflow` 时，先快照 `ps -axo pid=,ppid=`
     的整棵后代树（含 ACP 的 detached 子进程及其 vitest 子树），再对进程组 + 每个后代发
     SIGTERM；宽限 `killGraceMs` 后仍未死的发 SIGKILL。
   - Promise 要等所有目标真的消失（`kill(pid,0)` → ESRCH）或 SIGKILL 后再最多等 1s 才 resolve，
     不留下「调用方已经继续、孙进程还在跑」的时间窗。
   - 导出纯函数 `descendantPidsOf(rootPid, psOut)`，覆盖多级后代与去重。
2. **`agent-runner/harness/acp.js` — ACP 子进程注册到 temp-registry**
   - spawn 后调用 `registerChildProcess(proc, { group: process.platform !== "win32" })`；
     facet 收到 SIGTERM/退出时由 temp-registry 的钩子 kill 整个 ACP 进程组；正常 exit
     由 registry 的 `once("exit")` 自动摘除。
3. **`scripts/tide-worktree-gc.mjs` — 增加 zombie-wt 回收入口**
   - 新增 `--zombie-only`、`--zombie-min-age-min`（默认 30）与 `TIDE_ZOMBIE_ROOT`（测试注入用）。
   - 只回收名称匹配 `/^zombie-wt-/`、mtime 超过最小年龄、且 `lsof -d cwd` 显示没有任何活进程
     cwd 落在其内的目录；lsof 判不出时 fail-closed。非 zombie-wt 名称一律不碰。
   - 普通 GC 路径也顺带执行 zombie 清理；`--zombie-only` 不走 drive worktree 水位闸。
4. **`scripts/tide-launch.sh` — 每 10 分钟跑一次 quarantine GC**
   - 新增 `maint_run zombiegc "... --zombie-only --apply >> /tmp/tide-zombie-gc.log" 600`。

**不做**：不改 `tide-slot-worker.mjs` 的 quarantine 行为（保留现场）；不自动杀任意 PPID=1
进程（避免误杀用户自己的 launchd 服务，如 `opencode-cli` / `openclaw gateway`）；不碰
`mutprobe*`/`regate*` 等非 Tide 命名的测试副本（由巡检人工按授权清理）；不改 gate 判据。

## Capabilities

### New Capabilities

- `tide-lane-resource-hygiene`: Tide 车道的本地资源卫生契约——回合超时必须连进程树一起收、
  ACP 子进程组必须挂进程级清理面、`/tmp/zombie-wt-*` 必须按年龄 + 活进程 cwd 安全回收并定期维护。

### Modified Capabilities

（无。）

## 判据（每条带负向对照）

- **硬超时连 detached 孙进程一起收**：测试让子进程 spawn 一个 `detached` 且忽略 SIGTERM 的
  孙进程，`runWatchedTurn({timeoutMs:500, killGraceMs:250})` 返回后孙进程 `kill(pid,0)` 必 ESRCH；
  旧实现只杀直接子进程，孙进程存活 → 测试必红。
- **正常收尾不受影响**：既有 `runWatchedTurn` 的零产出/有产出/只写 notes/硬超时 4 组测试全绿。
- **ACP 模块可加载**：`node -e "import('./agent-runner/harness/acp.js')"` 成功，且模块内出现
  `registerChildProcess(proc` 与 `temp-registry.mjs` 引用。
- **zombie GC 只删该删的**：纯函数 4 组（命名/够老/太新/活进程 cwd）+ 真跑 CLI：
  在临时 `TIDE_ZOMBIE_ROOT` 建超龄 `zombie-wt-*`、新 `zombie-wt-*`、非 zombie 名目录，
  `--zombie-only --apply` 后只删超龄者。
- **既有 GC 语义不漂移**：`node --test scripts/test-tide-worktree-gc-change-match.mjs` 14 组全绿。
- **维护钩子存在**：`scripts/tide-launch.sh` 含 `maint_run zombiegc` 与 `--zombie-only --apply`。

## Impact

- 修改文件：`scripts/tide-run-backlog.mjs`、`agent-runner/harness/acp.js`、
  `scripts/tide-worktree-gc.mjs`、`scripts/tide-launch.sh`；
  测试：`scripts/test-steward-probe.mjs`（追加 2 例）、新建 `scripts/test-zombie-wt-gc.mjs`（5 例）。
- 运行面：下一次 lane 回合超时/被杀时不再产生 ACP/vitest 孤儿；launcher 重启后每 10 分钟
  清理超龄 zombie-wt；`facet` 打包闭包已包含 `lib/temp-registry.mjs`（scripts/build-facet-tide.mjs:49）。
- 风险：进程树快照依赖 `ps`；Windows 分支保持旧行为（`detached:false` 且无 `-pid`）。