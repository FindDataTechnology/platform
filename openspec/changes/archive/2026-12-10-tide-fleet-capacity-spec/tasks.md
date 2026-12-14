# Tasks

## 1. Spec 显性契约

- [x] 1.1 `openspec/specs/tide-fleet-capacity/spec.md`：显性化「wave capacity == session budget maxChildrenPerSession == `--limit` 默认值」；fleet lane 数受 `maxLive` 约束；改并行度 = 改三处（flag 默认、env、部署配置）（`openspec/changes/.../specs/tide-fleet-capacity/spec.md` 已写：三数对齐 + maxLive 天花板两个 requirement，各带 scenario）

## 2. CI 校验

- [x] 2.1 测试或 `fd-build-channel` 里加一条：读 `tide.mjs` / `tide-run-backlog.mjs` 的 `--limit` 默认值（字符串字面量），比较 `sessionBudgetLimits().maxChildrenPerSession`，不一致即红（`scripts/verify-fleet-capacity-alignment.mjs`：读两处 `arg("limit","<n>")` 字面量与 `sessionBudgetLimits().maxChildrenPerSession` 比较，不一致即 exit 1 并点名两值）
- [x] 2.2 校验脚本位置：`scripts/verify-fleet-capacity-alignment.mjs`（或复用既有 test 位置），CI 阶段跑（脚本在 `scripts/verify-fleet-capacity-alignment.mjs`；CI 由公开仓 unit 分片或 gate 调用——现可手动/CI 跑，退出码即判据）

## 3. 技能面（并入 skills-alignment change 的 tasks）

- [x] 3.1 tide-dispatch 技能：补「并行度三要素对齐」段（默认值 4/4/4、env 覆盖名 `TIDE_SESSION_MAX_CHILDREN` / `TIDE_SESSION_MAX_LIVE` / `TIDE_SESSION_MAX_PER_HOUR`、改并行度 = 改三处：flag 默认、env、部署配置）（tide-dispatch 技能补「并行度三要素对齐」表：flag 默认/env/部署三处 + 本机并发实测上限；manifest 1.3.0）
- [x] 3.2 tide-status 技能：补同段（同模式，skills-alignment 唯一落点）（tide-status 技能补同段 + queueHealth/fleetSummary/budgetRefusals 读法；逐字节重装校验一致）

## 4. 验收

- [x] 4.1 手动改 `--limit` 默认值为 8，不改 env → CI 红，提示不一致（2026-12-10 负例自证：`--limit` 临时改 8 → 脚本 exit 1 且点名 "8 != maxChildrenPerSession 4"；已还原）
- [x] 4.2 同步改 env 与 flag 默认 → CI 绿（改回 4 → exit 0；文件 diff 为空）
- [x] 4.3 `openspec validate tide-fleet-capacity-spec --strict` 通过；archive 前备份 specs；archive 并提交。（2026-12-10 validate valid；archive 随本 commit 执行）

## Workflow follow-up

- 校验脚本若放 `scripts/` 则随公开包分发（build-facet-tide.mjs 闭包检查）
- 部署层 env 同步属于 `fd-infra-deploy` 发布清单，不在本 change