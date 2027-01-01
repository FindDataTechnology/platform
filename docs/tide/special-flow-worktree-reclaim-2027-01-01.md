# 特殊处置：Tide sprint 工作树回收机制（2027-01-01）

依据 `docs/development-lanes.md` §十（发布 × 快修联用）：本机磁盘反复被吃满，排查后根因不是缓存而是 Tide sprint 的工作树模型——每个 packet 克隆一份完整 `paas` worktree（实测 32,477 个跟踪文件、`du -sm` ≈ 301MB，APFS 4K 块下文件数是主因），一个 52 包的 fast-sprint run ≈ 10–15GB；历史上 `~/finddata/*-wt` 堆积 99 个 worktree（其中 84 个在 `~/.facet` 下）。本轮按用户选定的三条机制落地（低磁盘守卫阈值本身不动）：
1. sprint run 结束后自动回收该 run 的 workbenches；
2. 定期 prune 已合并的旧 worktree；
3. worktree 在 run 内池化复用，下一个 packet 不再重新 checkout 一份完整副本。

只改仓库脚本与 CLI，不涉及服务镜像；按 fix 车道直接落 `gitee/main`，不建 change。

## 根因（症状 → 机制缺口）

1. **回收只发生在单包维度、且没有人做 run 级收尾**：`integrated`/`blocked` 包的 worktree 会异步删掉，但 `cleanupSprintRecord` 只由人工 `facet sprint cleanup` 触发；`sprint loop` 跑到终态后直接退出，`workbenches/` 连同残留 worktree 继续占盘，52 包 run 结束仍留几 GB。
2. **`cleanup --all-sprints` 的 liveness 判定有死锁**：旧实现 `status === "running" → 视为活`，而 run 终态后记录常常停在 `running`/`partially_integrated`，于是已停的 run 永远被跳过。
3. **每个包都重新 `git worktree add`**：同 run 内前一个包的 worktree 用完即删、下一个包从头 checkout 32k 文件；慢且制造重复磁盘峰值。
4. **历史开发 worktree 无人清理**：`~/finddata/*-wt` 既有已合并的旧分支树，也有带未提交改动/未合并的树，全靠人工辨认，没有带保护集的周期 GC。
5. **低磁盘时 workstream 模式只会停**：`tickWorkstreams` 在 `freeMb < FACET_SPRINT_MIN_FREE_MB` 时直接写 `paused_low_disk` 干等，没人回收 → 磁盘永远回不来，只能人工介入。

## 机制一：run 终态自动收尾 + run 内 worktree 池（`facet/cli/sprint-commands.mjs`）

- **池化复用（默认开启，`FACET_SPRINT_WORKTREE_POOL=0` 可关）**：
  - 调用方注入了 `deps.removeWorktree`（测试或自定义清理策略）时不启用池：每个终态 worktree 仍交给注入的清理函数处理，池不会把它先移走。
  - 池目录 `<worktreeRoot>/pool/slot-<base36时间戳>-<pid>-<n>`（放在 `workbenches/` 之外，不影响既有 orphan sweep / keep-set 逻辑）。
  - 单包清理时不再 `worktree remove`，而是 `git worktree move` 进池（池上限 = run 的 capacity，超出才真删）；`runRun` 返回值新增 `worktreePool: { enabled, reused, returned }`。
  - 下一个包 `ensurePacketWorktree` 先 `takePooledWorktree`：`git worktree move` 回 `packet.worktree` → `reset --hard <baseRef>` → `clean -fdx` → `excludeRuntimeNoise` → `seedBuiltinObjects`；池空才走原来的 `ensureWorktreeAsyncImpl` 新克隆。实测同一 inode 复用、不产生新 checkout。
- **loop 终态收尾**：
  - `runRun` 返回后立刻用 `acquireRunnerLock` 再拿一把 runner 锁（持有到 post-integrate / autoBatchVerify 之后），避免 supervisor 周期 GC 误删集成工作树。
  - 若记录里没有未完成包（`queued` / `running` / `awaiting_integration`），且未传 `--no-auto-cleanup`、非 `--dry-run`，直接 `cleanupSprintRecord(record, { dir, env, pruneBranches: true })`：删除 `workbenches/`（含 `pool/` 下所有 slot）、删除已合并的 `sprint/<id>/*` 分支；结果写入 loop 返回值 `finalized: { removed, prunedBranches }`（失败为 `{ error }`）。
- **liveness 修正**：
  - 新增 `sprintRunnerLockAlive(record)`（读 `record.worktreeRoot || <dir|sprintStoreDir>/<id>/runner.lock` 的 pid）、`sprintHasUnfinishedPackets(record)`；`sprintHasLiveWork = 有未完成包 || runner 锁 pid 存活`，去掉旧的 `status === "running"` 死锁，`cleanup --all-sprints` 能真正回收已停的 run。
  - `cleanupSprintRecord` 在清完 `workbenches/` 后追加清 `<worktreeRoot>/pool` 的 slot（`worktree remove --force`，失败 `rmSync`，清 lease，计入 `removed`）。
- 新增 loop 选项 `--no-auto-cleanup`。

## 机制二：已合并旧 worktree 的周期 GC（新文件 `lib/tide-worktree-gc.js` + `facet sprint worktree gc`）

- 新模块导出 `gcMergedWorktrees({ root, env, olderThanDays=7, apply=false, includeDirty=false, protect=[], backupDir=null })` 与 `parseWorktreePorcelain(out)`。
- 扫描：root 直接子目录里有 `.git` 的按 `git rev-parse --git-common-dir` 分组，`git worktree list --porcelain` 列出该仓全部 worktree；main worktree / bare / 不存在目录跳过。
- 保护集（取 realpath，父子关系都算保护）：`--protect`（`path.delimiter` 分隔）+ `FACET_WORKTREE_GC_PROTECT` + `TIDE_DRIVE_REPO` + `<dispatchDir>/workstreams/*.json` 中非 archived 的 `ws.repo` + `listLeases({dispatchDir, activeOnly:true})` 的 worktree/repoRoot。
- 占用检测：一次 `lsof -d cwd -Fn` 收集所有进程 cwd（失败忽略），cwd 落在 worktree 内 → `skipped.inUse`。
- 判定顺序与跳过原因：`main` → `protected` → `inUse` → `noMainRef` → `dirty`（`git status --porcelain` 非空默认跳过；`--include-dirty` 时先备份 `git diff HEAD` / `status` / 未跟踪文件列表到 `<backupDir|root/.leftover-patches-<date>>/<basename>.{diff,status.txt,untracked.txt}` 再删）→ `unmerged`（`git merge-base --is-ancestor HEAD <mainRef>` 不成立）→ `young`（空闲时长 = `max(dir mtime, HEAD commit 时间)` < `--older-than-days`，默认 7 天）。
- mainRef 候选顺序：`refs/remotes/gitee/main` → `refs/remotes/origin/main` → `refs/remotes/origin/master` → `refs/heads/main` → `refs/heads/master`。
- 执行（`--apply` 才删，默认 report-only）：`git -C <mainRepo> worktree remove --force <wt>`，失败退化为 `rmSync` + `git worktree prune`。
- 报告字段：`{ ok, root, apply, olderThanDays, repos, scanned, candidates[], removed[], skipped: { main, protected, dirty, unmerged, young, missing, inUse, noMainRef }, errors[] }`。
- CLI：`facet sprint worktree gc [--root dir] [--older-than-days 7] [--apply] [--include-dirty] [--protect path[:path]] [--backup-dir dir] [--json]`（原有 `worktree sweep` 行为不变）。

## 机制三：supervisor 周期维护 + 低磁盘先自愈（`scripts/tide-sprint-supervisor.mjs`）

- 新增两个周期（workstream 模式每个 tick 起手 `runPeriodicMaintenance("tick")`）：
  - **finish-run sweep**：`sprint cleanup --all-sprints --dir <store> --prune-branches`，间隔 `FACET_RUN_GC_INTERVAL_MS`（默认 10 分钟，下限 60s）——兜底 runner 死掉、没走到 loop 收尾的 run。
  - **merged worktree sweep**：`sprint worktree gc --root <FACET_WORKTREE_GC_ROOT 默认 ~/finddata> --apply --json --protect <repo>:<~/finddata/paas-snap-wt>`，间隔 `FACET_WORKTREE_GC_INTERVAL_MS`（默认 6 小时，下限 60s，timeout 600s）。
- **低磁盘先自愈再暂停**：`freeMb < FACET_SPRINT_MIN_FREE_MB` 时先 `runLowDiskMaintenance()` 强制跑上面两件事（60s 节流），复测 `diskFreeMb`；仍低才 `heartbeat paused_low_disk`，恢复则记 `low disk recovered in workstream mode: XMB -> YMB` 并继续正常 tick，不再干等人工清盘。
- **可观测**：workstream 模式心跳（`running` 与 `paused_low_disk`）都带 `maintenance: { lastRunGcAt, lastWorktreeGcAt, lastRunGc, lastWorktreeGc }`，含每次的 `reason`（`tick` / `low_disk`）、`removed`、`skipped`、`prunedBranches`、`error`。
- 边界：legacy 单 sprint 路径（无 workstream）不加维护调用，保持既有行为与测试断言稳定；低磁盘阈值默认 3000MB 不变（用户未选该项）。

## 验证

```bash
node --test --test-name-pattern="facet sprint loop refills slots|cleanup --all-sprints sweeps|auto-integrates queued packets|plan -> run \(2 parallel|reuses a finished packet's worktree|reclaims the run's workbenches" test/facet-sprint.test.mjs
node --test test/tide-worktree-gc.test.mjs
node --test test/tide-sprint-supervisor.test.mjs
```

- `test/facet-sprint.test.mjs` 新增 2 个测试：包间隔复用同一 worktree（`worktreePool.reused=1`、`ensureWorktreeAsync` 新克隆 0 次、`packet.worktree` inode 不变）；`sprint loop` 在无未完成包时收尾（`finalized.removed >= 2`、`workbenches/` 与 `pool/` 清空；`--no-auto-cleanup` 时不清理）。
- 新增 `test/tide-worktree-gc.test.mjs` 2 个测试：porcelain 解析（仅首个 block 为 main）；混合场景（已合并 / 新近 / 受保护 / dirty / 未合并 / 非 worktree 目录）验证 report-only 只列候选、7 天窗口拦 young、apply 只删干净已合并、`--include-dirty` 先备份 diff 再删、CLI 路径输出 `command: "worktree gc"`。
- `test/tide-sprint-supervisor.test.mjs` 新增 2 个测试（共 7 个全绿）：workstream tick 先跑 finish-run sweep 与 merged worktree sweep（参数含 `--all-sprints --dir <store> --prune-branches`、`--root <wtRoot> --apply --json --protect <repo>:<snap-wt>`）、心跳带 `maintenance` 且同窗口内不重复触发；低磁盘（`FACET_SPRINT_MIN_FREE_MB` 设超大、周期设到从不触发）时强制走 `low_disk` 两支 sweep、不派发任何 `workstream tick` / `sprint loop`、心跳 `paused_low_disk` 带 `maintenance`。

## 生效路径

落 `gitee/main` 后由 FACET runtime sync（60s 构建 + activate）生效；launchd `cloud.finddata.tide-dispatch` 重启后新 supervisor 生效。运行中的旧 loop 不受影响（新 loop / 新 run 才走池化与终态收尾）。
