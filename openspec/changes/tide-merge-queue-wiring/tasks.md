# 任务：tide-merge-queue-wiring

- [x] 1.1 接线 P3：把 tide-merge-queue 接入 drive/launchd 调度入口 + ci-reader 预览判词/main 红隔离 + merge 卡由 landed 事件收口 + 真实入口回归测试
  验证：`node --test scripts/test-tide-merge-queue-preview-ci.mjs` → 39 pass / 0 fail（17.8s）。
  新增 7 条入口级用例全部走真实入口（`node scripts/tide.mjs merge-queue`，与 `tide-launch.sh` 队列轮同一条命令）+ 真 git 仓 + 真台账（`configureWaveLedgerDb` → `createWave`/`createTask`）：
  `discovery`（skip 原因具名）/`entry: 两个绿 preview 落 main，commit 带 changeId，merge 卡可读 merge_queue.attempt·green·landed`/`entry: 一批红只退该批、同批他 change 的卡零污染、merge 卡 done 门拒`/`entry: 已在 main 的交付写 landed(reason=already_ancestor) 且 main 不动`/`entry: 无判官 rc=2 judge_unconfigured 且台账零写入`/`judge: 真跑 tasks.yaml 声明的命令，同一份声明能红能绿`/`wiring: launch 队列轮 + tide verb`。
  反例对照（判据有区分力）：基线 `3a66a58b` 上 `git show 3a66a58b:scripts/tide-launch.sh | grep -c merge-queue` = 0，同法查 `scripts/tide.mjs` = 0 ⇒ wiring 用例在旧代码上必红；基线台账 `merge_queue.*` 事件数 = 0（本卡前提）。
  判据顺便抓到两处真缺陷：`evaluateAcceptance` 的 `facts.runCommand/facts.workspace` 必须嵌在 `facts` 下（平铺会让每条 command-succeeds 落到 turn-flag 分支 ⇒ 全红但"看起来有判官"）；plan loader 合成的 `review-verify` 卡（`npx openspec validate` 门）不属于 worker 判据，已在 `acceptanceOfChange` 里显式丢弃并随判词返回 `dropped`。
  ci-reader 侧（预览判词、`mainRedSplit.mergeWait` 恒空、`mergeDrivenBy="merge-queue.landed"`）已在上一 change 落地，本卡复核未见缺口，故 `scripts/tide-ci-reader.mjs`、`scripts/tide-run-backlog.mjs` 未改。
  接线面：`scripts/tide-launch.sh:320`（`maint_run mergequeue` 每 600s 一拍，`--max 1` + `timeout 1500` < maint 锁 1800s 陈旧阈值；落盘 worktree 走 `~/.mq-land-main`，避开 landleaks 强删的 `.land-*`）；`scripts/tide.mjs:66/136/328`（verb + loader + usage）；`scripts/tide-drive.mjs`（steward 收口前 `mergeCardDoneGateOf` 双条件门：交付在 main 且台账有 `merge_queue.landed`）。
- [x] 2.1 审核：逐条对拍 proposal 与实现、acceptance.yaml
  审核记录（MainAgent 复核）：分支 `drive/merge-queue-wiring`（388e6b3d2d）与 main 577de79642 合并无冲突；在合并树上 `node --test scripts/test-tide-merge-queue-preview-ci.mjs` → 39 pass / 0 fail；`npx openspec validate tide-merge-queue-wiring --strict` → valid；biome 4 文件 0 error（5 warning）。实现覆盖入口接线（tide.mjs verb + tide-launch.sh 每 600s 队列轮）、预览绿落 main / 预览红只退该批 / main 红只报 main 与 fix-ci、merge 卡由 landed 事件收口。review-verify 卡此前因 `doubao_runtime_unavailable` 中断未出结论，本次由主会话直接复核。
- [x] 3.1 验证：`node --test scripts/test-tide-merge-queue-preview-ci.mjs` + 真台账 `merge_queue.*` 事件非 0 与指标复核
  已验：合并树及 gitee/main 当前树上 `node --test scripts/test-tide-merge-queue-preview-ci.mjs` → 39/39 pass；`npx openspec validate tide-merge-queue-wiring --strict` → valid。
  真调度面（2026-12-24 08:30-08:33）：`tide-launch.sh` 已载入 P3 接线并重启 `cloud.finddata.tide-dispatch`（新 pid 62208）；从泵树以真实入口 `node scripts/tide.mjs merge-queue --run --max 1 --push gitee` 跑一轮，discovery 12 个 landing-ready / 11 skipped，对 `fix-judge-fix-story-exempt-reason` 写出 6 条 `merge_queue.*` 台账事件（`preview_attempt`×2、`preview_red`×2=rebase_conflict、`retry`、`blocked`；任务 `bl-fix-judge-fix-story-exempt-reason--merge`），不再为 0；该 change 因交付补丁与最新 main 的 `scripts/lib/judge-fix.test.mjs` 冲突被队列具名拦下，main 未被污染。
