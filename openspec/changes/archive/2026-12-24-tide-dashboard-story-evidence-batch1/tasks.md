# 任务：tide-dashboard-story-evidence-batch1

- [x] 1.1 tide-dashboard 的 24 个场景探针锚换成真实断言并双侧登记

验证：`node scripts/check-story-acceptance-decl.mjs tide-dashboard-story-evidence-batch1`（24 条声明双侧登记 valid）；24 条场景探针逐一实跑全绿（真 express+真 SQLite+真盘）；/tmp 副本 sabotage 真实实现后同场景判红（rc=1）。
