---
stories: [us-tide-landing-truthful]
lane: deep
---

# Proposal: tide-landing-truthful

## Stories

- us-tide-landing-truthful

## Why（2026-12-23 实测，change 事务化 P1）

P0 指标已能读出现状（`/api/tide/eval?days=7` 的 `batch_metrics`）：`merge_backlog_hours` 462.9h /
47 张、`landing_wait_p90_min` 1725.4min。先修「落地 / 合并」链路上两个让数据不可信的 bug，
否则 P2–P4 的准出指标全建在假读数上。

1. **部署树占着 main，交付前滚 992 次全部失败。**
   `scripts/tide-run-backlog.mjs` 的 landing 块用 `git worktree add <path> main` 检出 main；
   `~/finddata/paas-tide` 正以 `[main]` 检出，git 拒绝：
   `/tmp/pull-slots.log` 实测 **992 条** `fatal: 'main' is already used by worktree at
   '<HOME>/finddata/paas-tide'`。每次还要空等 12×5s 重试后放弃（`交付前滚步骤异常`）。
   交付永远停在 lane 分支 → reader 判 delivery newer than every green base → 卡永久 waiting，
   merge 卡积压与落地等待因此高企。
2. **steward/merge 占位卡假收口。**
   `--merge` 卡的 done 只应在「该 change 的交付提交确实已在 main（是 main 祖先）且
   admit/契约 gate 全过」时成立。12-22 已堵了预检一侧（`precheckMaySettle({steward:true}) === false`），
   但 settle 后的自动 regate（`scripts/tide-run-backlog.mjs` → `runAutoRegate`）与 steward 确定性收口
   （`tide-drive` 的 `regate --merged HEAD`）仍可能把「admit 绿 = 别的卡全 done」当成 merge done：
   台账 done 但 main 里没有交付。

## What Changes

1. **前滚不再争 main 分支（`scripts/tide-run-backlog.mjs`，必要时 `lib/delivery-land.js`）**：
   把 landing 的检出改成不依赖「main 未被别处检出」——例如 `git worktree add --detach <path> main`
   后在该 detached HEAD 上 cherry-pick/ff 交付提交，再推回 `gitee main`（或直接用裸仓/镜像仓做落地）；
   `landDelivery` 的 mainRef/sha 读法随之适配；失败保留具名事件，不再空等 60s 重试。
   `TIDE_LAND_ON_MAIN=0` 语义不变。
2. **merge 卡收口加「交付在 main」硬判据（`scripts/tide-regate.mjs` / `scripts/tide-run-backlog.mjs` /
   `scripts/tide-drive.mjs` 中实际可达的那条路径）**：`--merge` 卡判 pass/done 之前必须核实该 change
   的交付提交是 main（或 gitee/main）的祖先（`git merge-base --is-ancestor`）；不在 main → 不落 done，
   留给 steward / 保持 ready。预检一侧维持 12-22 的守卫不动。
3. **回归测试 `scripts/test-tide-landing-truthful.mjs`**（能红能绿，两态夹具）：
   - 正例：临时仓里另有一棵 worktree 占着 `main` 分支时，landing 仍成功把交付提交推进 main，
     并写 `task.delivery_landed` 事件；
   - 负例：去掉修复（回到 `worktree add <path> main` 形态）→ 同一夹具失败；
   - 负例：`--merge` 卡交付 commit 不在 main 祖先上时，regate/收口不落 done；
   - 正例：交付是 main 祖先且 admit 全过 → merge 卡可 done。
4. 不改语义：不拆 change、不上批内并行、不接合并队列（P2/P3）。

## 判据（详见 acceptance.yaml）

- A1：部署树持有 main 时 landing 仍落 main，`task.delivery_landed` 出现；日志不再有
  `already used by worktree` / `交付前滚步骤异常`。
- A2：`--merge` 卡在交付未进 main 时不 done；交付在 main 且 gate 全过才 done。