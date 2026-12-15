# 1.2 第 3 轮：批 lane 接线钉（基线 c7860514d）

## 背景
上版实现（planDispatchBatches / batchCardFor 混段修复 / 派发循环批 lane）已在基线，
但卡面「每批一次 lane 调用」只钉到计划层（batches[] 输出），真实派发循环里批 lane
的 argv 构造没有任何测试断言；第 2 轮因此被判「0 白名单命中」不交付。

## 本轮改动（真 diff，行为等价）
- `scripts/tide-drive.mjs:830-844` 新增导出纯函数 `batchLaneArgs(batch,{harness,wt,slug,fleetTag})`
  —— 批 lane argv 的唯一构造点；派发循环（`:1564-1571`）改调它。argv 逐字同前。
- `lib/batch-dispatch.test.mjs` +2 测：
  - 批 lane argv：`--changes` 带全批（ch-a,ch-b,ch-c）、`--harness` 取批级（doubao，
    轮级 round-harness 不覆盖）、`--fleet drive-batch-<slug>-<tag>`、`--repo/--cwd`。
  - 派发循环 body 内恰一次 `spawnLane(`（每批一次 lane，不逐卡拆回），argv 走 batchLaneArgs。

## 验证
- 验收 `node --test lib/batch-dispatch.test.mjs`：12/12 pass（原 10 + 新 2）。
- 红绿对照（突变）：
  - M-A `--harness` 改为轮级 → 仅 argv 测红（11 pass / 1 fail）；
  - M-B 批循环内复制一次 spawnLane → 仅循环钉测红（11 pass / 1 fail）。
- 受影响单文件 `node --test scripts/test-tide-drive.mjs`：44/47；3 条 mixed-rank 红
  在基线 `git show c7860514d:scripts/tide-drive.mjs` 替换后同样 44/47 —— 既有债
  （rework-inline 卡），非本改引入。

## 未验
- CI 判事环：本分支无 PR，CI 结构性 no-run；本机绿不等于 CI 绿。
