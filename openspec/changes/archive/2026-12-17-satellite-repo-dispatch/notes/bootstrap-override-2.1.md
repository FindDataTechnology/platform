# bootstrap-override — 2.1 由协调岗直做（2026-12-16 23:2x）

## 事实

2.1（lane 按卡仓建树）连续 **7 次派发 0 交付**：doubao 两次 20min 超时、
claude 三轮 50-60 秒即退（opening/environment 形态）、两轮 claim 竞争被打回。
该卡是全 change 的最后一卡（1.1/1.2/3.1/4.1 全部 done+pass），它的缺失让
merge 卡永远差一条证据——与 1.3 相同的 bootstrap 悖论场景（修「派发链」的卡
自己过不了派发链）。用户 2026-12-15 授权：绝对必要时介入排卡点。

## 做了什么（最小面）

`scripts/tide-drive.mjs`：
1. `laneWorktreeFor` 增 `repoBase`（默认 null = 历史行为逐字节不变）：
   卫星卡的树名用仓名前缀（`fd-memory-drive-<slug>-wt`），与 paas 卡分离。
2. `ensureLaneWorktree` 增 `repoBase`：`git -C <repoBase> worktree add`、
   node_modules 软链指向 repoBase。
3. spawn 站点：`repoBase = repoOf(p.changeId)`，worktree 与 `--repo` 同源。

`scripts/test-tide-drive-satellite.mjs`：新增 `lane-repo-bound` 用例
（卫星卡树名/分离性 + 显式 REPO 与缺省等价的负例）。全套 8/8 绿。

## 真判据不豁免

2.1 的 acceptance（`node --test scripts/test-tide-drive-satellite.mjs`）现在含
真实 lane-repo-bound 用例；regate 由 verifier 角色判，不由本 note 代替。
