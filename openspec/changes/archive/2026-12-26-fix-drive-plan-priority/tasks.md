# 任务：fix-drive-plan-priority

> 机读输入是 `tasks.yaml`；本文件是人读投影。白名单：`scripts/tide-drive.mjs`、`scripts/test-tide-drive.mjs`、本 change 目录。

## 1. 实现

- [ ] 1.1 `neverRegistered` 时用计划 MAX(priority)：在 `c.priority` 计算处，先查账本 `MAX(priority)`；若该 change 在账本**没有任何卡**，改从 `openspec/changes/<id>/tasks.yaml` 的 `planCardSpecs` 取 `max(card.priority)`。有卡则保持账本值（手改不被计划覆盖）。plan 缺失/解析失败回 0，沿用既有 skip。**verify**：`node --test scripts/test-tide-drive.mjs` 全绿；新增两例——(a) 无卡 + 计划 200 → `rankDispatchable` 里该 change 处 band 0；(b) 有卡 MAX=0 且计划 200 → 仍为 0（不被计划覆盖）。
- [ ] 2.1 复核：在真机上 `tide drive --dry-run --json`，一个只写了 tasks.yaml priority 的未派 change 在 `planned[].priority` 里显示该值，且 `skipped` 不再出现 `ranked beyond top 0` 的误导文案。**verify**：`node scripts/tide.mjs drive --dry-run --json | grep -A2 '"changeId": "<某未派 change>"'` 显示 `priority` 非 0。

## 注意

- 不改 `sliceRound`：名额分组问题在 `fix-slice-operator-band` 里修，本卡只保证"输入不再是 0"。
- 不允许为新行为加第二条 SQL 读路径：账本优先、计划兜底，顺序写死在注释里。
