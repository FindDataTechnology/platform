---
story: none
story_exempt_reason: "纯工具/测试基建：提案泵的隔拍判决与回合入口（launcher 侧机制），不承载产品故事"
---

# Proposal: tide-proposer-sweep

## Why

launcher 的提案泵每 2h **无条件**点火一个「没有目录的 change」，三处事实叠在同一处：

1. **点火行无条件**：`scripts/tide-launch.sh:249-253`（改动前）每拍执行
   `tide-run-backlog.mjs --changes tide-proposer-sweep --role proposer --force-redo bl-tide-proposer-sweep`，
   不看缺口信号，也没有隔拍判决。
2. **被点名的 change 只剩归档副本**：远端 main `c07148230d84` 树内
   `git ls-tree -r --name-only origin/main -- openspec/changes | grep -i proposer-sweep`
   只命中 `openspec/changes/archive/2026-12-15-tide-proposer-sweep/*`——live 目录不存在。
   于是 worker 拿到的回合模板仍写「先读 `openspec/changes/tide-proposer-sweep/{proposal,tasks}`」，
   而那份东西不存在（模板与仓库事实分家）。
3. **缺口信号已清零**：最新 `drive.proposal_suggestions`
   （`~/.facet/tide.db` `wave_events` id=**23493**，at 1797837381795）
   `gaps: []`，而 `openspec/specs/tide-proposer-proactivity/spec.md` 明文要求
   「gaps 为空时本拍 SHALL 不启动回合」。

后果是台账里可点的死循环：
`task_ledger` 中 `bl-tide-proposer-sweep` 最近一行 `status=failed`（wave `backlog-1797681411316-9ph5ow`），
同一张卡在两个波次前的形态还是 `--1.1/--2.1/--3.1/--merge` 全 done——
即「活儿已经干完、卡还每 2h 被重开一次」。

## What Changes

- 新增 `scripts/tide-proposer-gate.mjs`：把「这一拍该不该起回合」抽成纯函数
  `proposerRoundDecision({events, force, carrierDirExists})` → `{run, reason, mode}`，
  另带只读台账的 CLI（`run round` / `run script` / `skip no_gaps` / `skip no_ledger_event`）。
- 新增 `scripts/test-proposer-gate.mjs`：17 例（含 `TIDE_PROPOSER_FORCE=1` 环境逃生口），
  含 CLI 真读 sqlite 台账的负向对照（同一夹具把 `gaps` 从空改成 `["bench"]`，判决必须翻面）。
- 新增 `scripts/tide-proposer-round.sh`：回合入口，把「闸 → 回合 → 点火」三步收进
  一个可 `bash -n` 的脚本，launcher 只留 `maint_run` 的后台/重入锁/timeout 三个纪律。
- 修改 `scripts/tide-launch.sh:311`：提案块改为 `maint_run proposer "bash \"$REPO/scripts/tide-proposer-round.sh\" \"$REPO\"" 7200`
  （`$D` 是 dispatch 目录、不带脚本副本，故指向 `$REPO/scripts/`）。
- 本 change 目录本身恢复为 live 载体：先把被点名的 id 变成可读的 proposal/tasks/tasks.yaml，
  再让后续回合要么走卡片回合（载体可读），要么走确定性退路（载体已归档）。

## 判据

- **正例**：最新事件的 `gaps` 非空 → 闸输出 `run round`（载体可读）或 `run script`（载体缺失），回合点火。
- **负例（真实数据形状）**：id=23493 那份 `gaps: 0 / depthGaps: 12 / storyGaps: 10 / evidenceGaps: 17`
  → 闸输出 `skip no_gaps`，不建波次、不开会话、不新增卡。
- **负例（载体缺失）**：`openspec/changes/tide-proposer-sweep` 不存在而只有 archive 副本
  → 闸判 `mode=script`，绝不派「读不到 proposal」的卡片回合。
- **一致性判据**：闸只认 `gaps` 轴。`depthGaps/storyGaps/evidenceGaps` 已于 2026-12-20
  （development-lanes）在 `roundPlan(..., {retirePaperAxes:true})` 里退场；
  闸若按它们点火，就是「闸说跑、脚本立刻 axis:none 空转」——即本次要修的同一类口径分家。

## Impact

- 远端 main（判定锚）：`git ls-remote gitee refs/heads/main` → `c07148230d841433a4539b103d5a21a3a2f43cf7`
  （2026-12-21 fetch；本项目 origin 是 gitee 私有仓，`gh api finddata/paas-tide` 404，故用 `git ls-tree origin/main`）。
- 实现轮回溯基线（2026-12-26 worker 回合）：gitee main `917731bbc94e6e355afa600967edcf18271b86e5`
  （本 worktree 的基线 head；实现取证见 `notes/round-20261226-impl.md`）。
- 台账只读取证：`~/.facet/tide.db`（387MB，`wave_events` / `task_ledger`），未写任何一行。
- 不改台账判据、不改派发判据、不改规格正式层；只改「要不要起这一拍」与「起了用什么形态起」。
- 风险：若将来重启 depth/evidence 轴，`LIVE_AXES` 必须同改，否则闸与 `roundPlan` 再次分家（已写入 design D1）。
