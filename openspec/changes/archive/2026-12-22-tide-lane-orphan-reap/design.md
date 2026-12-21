# Design: tide-lane-orphan-reap

## D1. 为什么在 runWatchedTurn 做进程树快照，而不是只改 child.kill

`child.kill("SIGTERM")` 只能发信号给直接子进程 `facet`。ACP agent 在
`agent-runner/harness/acp.js:350` 以 `detached: true` 启动，自成一个进程组，且它会再
spawn vitest / 工具子进程。facet 先死 → ACP 的 ppid 被 launchd 改成 1 → 之后任何按
父 pid 找后代的动作都断链。因此必须在发第一个信号**之前**从 `ps -axo pid=,ppid=`
快照整棵树（`descendantPidsOf`），再同时向进程组 (`-pid`) 与每个后代发信号。

收尾等待：SIGTERM 后若仍有目标存活，宽限期到发 SIGKILL；Promise 不在 SIGKILL 刚发出
时立刻 resolve，而是轮询 `kill(pid,0)` 直到 ESRCH（最多再等 1s 兜底），避免调用方
进入下一步时孙进程还在写盘。

## D2. 为什么 acp.js 还要注册 temp-registry

runWatchedTurn 覆盖 lane 主路径（facet chat 超时/判死）；但 `tide ask` 的
`execFileSync(timeout)`、以及任何直接给 facet 发 SIGTERM 的路径不会走
runWatchedTurn 的 stop。`lib/temp-registry.mjs` 的 exit/SIGTERM/SIGINT 钩子已经存在，
在 ACP spawn 后注册 `{ group: true }` 即可让这些路径也清扫整组，且正常 exit 自动摘除。

## D3. zombie-wt 回收判据

- 名称正则 `^zombie-wt-`（不是任意 /tmp 大目录）。
- mtime 最小年龄默认 30 分钟（避免刚 mv 出去、仍在收尾的目录）。
- `lsof -d cwd -Fn` 全量 cwd 集合；任何 cwd 等于目录或以 `目录/` 开头的目录跳过。
  lsof 读不出时 fail-closed（空候选）。
- `--zombie-only` 不读 `git worktree list`、不看 used% 水位，允许 launcher 每 10 分钟跑；
  普通路径仍保留原 `used% >= threshold` 才 GC drive worktree 的语义，但 zombie 清理顺带执行。
- CLI 测试通过 `TIDE_ZOMBIE_ROOT` 指向 mkdtemp 目录，绝不碰真实 `/tmp`。

## D4. 与现有机制的关系

- `tide-worktree-gc` 继续负责 drive/* worktree；新参数只加子能力，既有导出函数与测试不变。
- slot-worker 的 `/tmp/zombie-wt-*` 命名与 mv 行为不改，保留现场；只补回收。
- 不处理 `opencode-cli`（Rune OpenCode 独立服务）与 `openclaw gateway`（LaunchAgent），
  不引入任意 PPID=1 杀进程逻辑。