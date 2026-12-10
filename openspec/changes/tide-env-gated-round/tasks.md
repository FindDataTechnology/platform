# Tasks

## 1. env-round 命令（只重派环境尾巴）

- [ ] 1.1 `scripts/tide-env-round.mjs`（或并入 tide-run-backlog 的子命令）：读原任务台账 → 复用 classifyOpenTasks 取出 environment 尾巴 → 只对尾巴 offerTask（新任务带 parentTaskId）→ ACP 回合执行 → gate 重评整 change → settle；`tide env-round <taskId> [--wave <id>] [--json]`
- [ ] 1.2 重派不重跑 codeable：worker prompt 只含 environment 尾巴段（分类器的 envGated 段），codeable 验收项零命中（用任务事件断言 codeable prompt 未进入）
- [ ] 1.3 重评后尾巴仍缺 → 保持 env_gated_pending 并报告缺哪条；升 pass 才记完成

## 2. 尾巴清单持久可查

- [ ] 2.1 closeWave 时从 env_gated_pending 任务导出清单（taskId + 尾巴文本）写入 wave 台账
- [ ] 2.2 `tide status --json` 暴露 `envGatedTails`（跨已关闭 wave 可查）

## 3. 技能面（并入 skills-alignment change 统一上）

- [ ] 3.1 tide-status 技能：gate 表补第四态 `env_gated_pending`（含义 + 「不记 pass、env-round 补尾巴」指引）；tide-merge 技能提到 env-round 作为 pass 前的最后一步

## 4. 验收（真环境门闭环）

- [ ] 4.1 造带环境尾巴的 test change（判据要真 CI/真机），真跑 dispatch → env_gated_pending（exit 4）→ `tide env-round` 补尾巴 → gate 升 pass 或如实仍缺；断言 codeable 部分零重跑
- [ ] 4.2 `openspec validate tide-env-gated-round --strict` 通过；archive 前备份 specs；archive 并提交

## Workflow follow-up

- 新命令进 tide --help 与 tide 技能面（tide-env-round 可作新技能或并进 tide-dispatch，二选一，实施时定）
- envGatedTails 字段进公开 facet-tide 包面（build-facet-tide.mjs 的闭包检查）