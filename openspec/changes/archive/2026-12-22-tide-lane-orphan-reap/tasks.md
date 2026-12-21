# Tasks: tide-lane-orphan-reap

## 1. 回合进程树回收

- [x] 1.1 `scripts/tide-run-backlog.mjs`：`runWatchedTurn` 在 POSIX detached；超时/零产出/溢出时
      先快照后代树再 SIGTERM 进程组 + 每个后代，宽限期后 SIGKILL；等待目标全部消失再 resolve。
      导出 `descendantPidsOf`。测试：`scripts/test-steward-probe.mjs` 追加 2 例
      （解析器 + detached 孙进程真死亡），既有 4 例保持绿。
- [x] 1.2 `agent-runner/harness/acp.js`：spawn 后 `registerChildProcess(proc,{group:true})`；
      验收：模块可 import + 静态串 + `node --test lib/temp-registry.mjs` + `test/acp-thought-pulse.test.mjs`。

## 2. quarantine worktree 回收

- [x] 2.1 `scripts/tide-worktree-gc.mjs`：新增 `--zombie-only` / `--zombie-min-age-min` /
      `TIDE_ZOMBIE_ROOT`；实现 `isZombieWtName`、`zombieReclaimDecision`、`zombieCandidates`
      （lsof cwd fail-closed）。
      测试：新建 `scripts/test-zombie-wt-gc.mjs` 5 例；旧 GC 测试 14 例不回归。
- [x] 2.2 `scripts/tide-launch.sh`：`maint_run zombiegc` 每 600s 跑
      `tide-worktree-gc.mjs --zombie-only --apply`，日志 `/tmp/tide-zombie-gc.log`。