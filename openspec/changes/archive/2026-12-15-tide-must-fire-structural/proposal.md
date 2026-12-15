---
story: none
story_exempt_reason: "MUST-FIRE 判据反模式修复（F15）——机制面"
---
# Proposal: tide-must-fire-structural

## Why（F15，b5 04:05 实证）

`scripts/tide-task-classify.test.mjs:71`「MUST FIRE on the real backlog」断言
`envOnly >= 10`，实测 8——今晚归档/勾掉一批 change 后组成合法演化，判据跟着红。
两个坏形态叠加：
1. MUST-FIRE 断言钉死「backlog 组成快照」（某桶配比常量）而非判别力——合法数据演化即红。
2. 该测试在 CI 快照里因 openspec/changes 被剪掉而**跳过恒绿**，本地才咬人——
   「CI 绿不等于测试跑过」的又一例。

## What Changes

断言改结构式：≥2 桶非空 + 总数下限（判别力断言，不钉配比）；快照跳过时在
summary 标 SKIP 而非 PASS（测试框架层报 skipped 而非 silently pass）。

## Impact

- Code: `scripts/tide-task-classify.test.mjs`（MUST-FIRE 断言与两条跳过分支；本 change 唯一实现面）
- 上面这行是机器可读的改面声明：卡片的文件白名单只从列表项与围栏代码块收集路径，散文里的
  路径推不进去——原 proposal 只在散文里提过该文件，于是卡片白名单只剩 change 目录，
  实施轮永远交不出实现文件（4 轮 gate 的 acceptance=ticks fail 都是这个原因，
  证据见 notes/blocked-whitelist-derivation.md）。

## 判据

- 归档/勾掉任意 change 后该测试仍绿（判别力保持）。
- 快照环境跑时 summary 里该测试显示 SKIP。
