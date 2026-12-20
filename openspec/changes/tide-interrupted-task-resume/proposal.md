---
stories: [us-tide-interrupted-cards-resume]
---

## Stories

- us-tide-interrupted-cards-resume

# Proposal: tide-interrupted-task-resume — 意外终止的卡能自动回收并续跑，不再靠人手工 cancel+requeue

## Why（2026-12-19 08:15 重启实测）

机器 08:15 左右重启（08:35 时 uptime 20 分钟，进程全在 08:16 重启）。重启前 12 张刚被
claim 的在途卡（`bl-component-library-base-ui--4.1`、`bl-flotilla-multi-device-session-layer`、
`bl-tide-portable-onboarding--5.2` 等，claim 于 08:06–08:10）runner 全被杀死，但台账仍停在
`running`，四件事同时发生：

1. **派发被堵死**：`runningChanges` 集合含这 12 个 change → in-flight 守卫拒绝再派；12 条
   `session_budget` 行 `closed_at IS NULL` 未关 → `live=18 / maxLive=24`、`free=6`
   （实际只 6 条 lane 存活，free 应为 18）。08:16–08:41 泵的 `pull-plan` `entries: []`，
   `tide drive` 一轮打出 `0 launch(es), 30 skip(s), free=4`。
2. **负责回收的 `tide inspect --apply` 太慢**：orphan-runner reclaim 被放在最后，之前要先对
   ~60 张 queued/blocked merge 卡逐张 `tide.mjs admit --change …`（每张一个 node 子进程 20–40s；
   08:46 时在 60 张里第 ~43 张）。08:16 点火到 08:47 仍未吐出任何 reclaim。最后是人工
   `tide cancel <taskId>` + `tide requeue <taskId> --reason orphan_runner_reclaim`（12 张 × 2 步，
   08:41–08:42 全部 exit 0）才把 12 张救回 ready、live 18→6、free 6→18。
3. **会话续跑被全局关掉，这次连锚点也没写**：`tide-run-backlog.mjs` 的 F35 续跑会从
   `task.session` 事件读 `facetSessionId` 走 `facet chat --resume`，但 `scripts/tide-launch.sh:58`
   `export TIDE_NO_RESUME=1` 全局禁掉（注释理由：mid-init 死掉的会话 resume 后上下文半截，
   agent 只答不干活）；同时 `task.session` 只在整轮跑完才写（`server/tide-dispatch.js:818`），
   这 12 张死在 `task.claimed` 之后、会话登记之前——台账里没有任何 facetSessionId 可锚。
4. **进度其实在盘上**：12 个 worktree 里 10 个还在、带未提交改动（`git status --porcelain`
   2–1202 行），重派复用同一棵树就能接着做；但重派的 prompt 没有一句提示「这树有上轮残留」。

## What Changes

1. **inspect 回收走快路**：`tide inspect --apply` 先算/先落 orphan-runner 与 budget-leak 回收
   （`task.orphan_reclaimed` + 关 session_budget 行），不在它前面串行跑 merge 卡 admit 扫描；
   再给一个只跑回收的入口（如 `--reclaim-only`），launcher 重启后第一拍就能用。admit 扫描
   保留、仍由原节流驱动。
2. **per-task 安全续跑判据**：把 `TIDE_NO_RESUME=1` 的一刀切改成逐卡决策——有 `facetSessionId`
   锚点、上轮不是 init 期死（有轮内事件或运行超过阈值）、worktree 存在 → `--resume`；否则
   fresh。launcher 不再全局设死 `TIDE_NO_RESUME=1`（仅保留显式逃生门）。
3. **会话锚提前落账**：`facetSessionId` 一产生就写 `task.session`（或先写 pending 锚），
   意外终止后也有锚可接。
4. **重派带残留说明**：重派时 worktree 有未提交改动 → prompt 明确「先 `git diff` 看残留再
   接着做」；worktree 丢失则具名重建。

## 判据（能在真实数据上变红）

- 造「running + 无 runner + session_budget 未关」夹具跑 `tide inspect --apply`：回收先于
  admit 扫描发生（admit 调用计数=0 也完成 reclaim），`task.orphan_reclaimed` 落账、live 归还；
  负例：runner 活着的 running 卡不动。
- 有 `task.session`（且非 init 期死）的卡重派 → argv 带 `--resume <facetSessionId>`；
  无锚点或 init 期死 → 不带 `--resume`（负例）。
- worktree 有残留时重派 prompt 含残留提示行；干净 worktree 不出现该行。

## Out of scope

- 不改 `facet chat --resume` 自身语义；不改 gate 判定；不自动推进 merge。