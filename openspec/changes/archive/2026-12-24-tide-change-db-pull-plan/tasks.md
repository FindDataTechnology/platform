# 任务：tide-change-db-pull-plan

- [x] 1.1 完成 P4 1.3：drive/run-backlog 的 change 发现、phase、卡面、pull-plan 改为从 PG 派生；去掉 change-level mode 特判；phase/landed_sha 回写；真实入口测试含旧实现红对照
  - 验证：`node --test scripts/test-tide-change-db-first.mjs` → 15/15 pass（含 4 条新 1.3 用例：PG 派生 first_dispatch、无 change-level mode 逐条派生、旧文件缺失直出 plan、phase/landed_sha 回写）
- [x] 2.1 审核：逐条对拍 proposal 与实现、acceptance.yaml
  - 审核记录（MainAgent，2026-12-24）：对拍 proposal 4 项与 gitee/main 实现——`scripts/tide-drive.mjs` 的 PG 行派生/`pgIgniteChangeIds`/`writebackChangePhase`、`lib/tide-change-store.js` 单一真源、`scripts/test-tide-change-db-first.mjs` 15/15 pass；`npx openspec validate tide-change-db-pull-plan --strict` → valid。
- [x] 3.1 验证：`node --test scripts/test-tide-change-db-first.mjs` + 真台账复核（仅 PG 立案可被 first_dispatch）
  - 验证记录（MainAgent，2026-12-24）：`node --test scripts/test-tide-change-db-first.mjs` → 15/15 pass；`changes` 表 landed 行与 `landed_sha` 回写实测存在（29ba90421c / 1abfbce344 / bcd2a9de1c / bbe20c0e17），pull-plan 条目已带相位派生，PG-only planned 行可由真实 planner 入口产出 first_dispatch 计划。