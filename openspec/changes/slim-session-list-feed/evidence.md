# 验收证据 — 2026-11-20

## Change B: fix-cold-open-stuck-skeleton

**CI 实跑（公开仓 run 44760264627, shard 6）**
```
✔ B1 a sessions broadcast during a pending switch does not steal the view
✔ B1 a sessions broadcast during a pending NEW session does not steal the view
✔ B1 the cold deep-link frame order that used to strand the skeleton
✔ B1 an unrelated session_loaded cannot outrank the switch target
✔ B1 with no switch settling, a sessions broadcast still updates the view
✔ B1 a sessions frame without a current leaves the view alone
6/6 pass
```

**红证**（本地撤守卫后）：3 条守卫用例转红，3 条对照用例仍绿 —— 判据有区分度。

## Change A: slim-session-list-feed

**真库量化（data/app.db，只读）**
```
过滤前(全量)      6638 行
过滤后(仅人工)      43 行
被排除的自动化行   6595 行
```

**帧体积（按真库行形状）+ 实测冷开 3 帧**
```
全量帧   2.00 MB  →  过滤后 12.9 KB   (158x)
冷开实测 3×1.65MB = 5.0 MB  →  约 39 KB
```

**CI 实跑（run 44760264627, shard 3）**
```
✔ 5.5 repeated refreshes do not grow with the number of automation rows
8/8 pass（含 5.5 修 id 撞车后）
```

## 已知不在本改动范围内的红（main 基线自带）

1. `test-ship-readiness.mjs` negative control 缺 pull_request 豁免 —— 该闸本意是拒绝从分支出片，其测试却要求分支必须绿。草稿在 `/tmp/paas-ci` 分支 `fix-ship-readiness-pr`（未提交，因主仓该文件有并发改动）。
2. 6 条 lint 欠账：`test-claim-cross-process-kill` / `test-zhiyu-attachments` / `test-zhiyu-guest-voice` / `test-fleet-templates`，来自 `a8e87ab97 feat(zhiyu)`。
3. 26 条既有单测失败，跨 8 分片，已与 main 逐条比对。

Lint 证据：在 gitee/main 上直接跑 biome，同样 2+2+2 条错误。
