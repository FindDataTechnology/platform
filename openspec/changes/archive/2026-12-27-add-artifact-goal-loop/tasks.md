# Tasks: add-artifact-goal-loop

- [x] 抽共享 `probeArtifactPath`（`lib/artifact-freshness.js`）并让 `facet/artifact-routes.js` 复用
- [x] `goal-loop/1` 契约新增 `artifacts` 声明与校验（`lib/goal-loop.js`）
- [x] 实现 `goal-loop-artifact-gate/1` 门禁、缺口候选、自动登记（`lib/goal-loop-artifacts.js`）
- [x] 升级 `decideNextAction` / `applyRoundEvent` 停机语义（`artifact_gaps` / `wait_artifacts` / `artifacts_verified`）
- [x] 控制器与 work adapter 接线（自动扫描缺口、自动登记、登记失败阻断、返回 `artifactGate`）
- [x] CLI `facet goal` 与 HTTP `/api/goal/loops*` 接入 gate 与 artifact store
- [x] `/observability` Goal Loop 表格新增“产出物门禁”列与说明
- [x] 纯核心/自动登记/真实 PG 驱动/spawned CLI 测试（`lib/goal-loop-artifacts.test.mjs`、`test/artifact-goal-loop-drive-pg.test.mjs`）
- [x] 编写 `docs/artifact-goal-loop.md` 与本 change 规范
- [x] 提交并推送分支（合并/归档由 Tide 收口）
