# tide-env-infra-cooldown Specification

## Purpose
TBD - created by archiving change tide-env-infra-cooldown. Update Purpose after archive.

## Requirements

### Requirement: ENV_INFRA_ERROR 之后必须落环境级冷却，冷却期内不再 admit 新卡

`scripts/tide-run-backlog.mjs` 的 admit 前冷却闸（紧挨 429 冷却闸）MUST 在 `envInfraCooldownMs() > 0` 时拒绝派发：
`budgetRefusals.push({taskId, reason: "env_infra_cooldown", live: 0, openedInWindow: 0})`、卡留 offered、
不开 session 行、不占槽、不烧小时窗。

#### Scenario: 上游 504 持续时不再每 ~10 分钟重领一轮

- **WHEN** 一张卡因 `ENV_INFRA_ERROR` settle 为 `interrupted`（回 ready），且冷却未到期
- **THEN** 下一拍 pull/run 到这张卡时在 admit 前被拒（reason `env_infra_cooldown`），卡留 offered
- **AND** 台账不产生新的 `task.claimed` / `session_budget` 行，直到冷却到期

### Requirement: 冷却时长按连续环境失败指数递增并封顶，成功后归零

`noteEnvInfraCooldown(taskId, now)` MUST 把 `streak` 加一并写 `~/.facet/dispatch/env-infra-cooldown.json`
（可用 `TIDE_ENV_INFRA_COOLDOWN_FILE` 覆盖路径）：冷却 60s → 120s → 240s → 480s，480s 封顶，`until = now + cooldownMs`；
`envInfraCooldownMs(now)` 返回剩余毫秒（无文件 / 已过期 = 0）；`clearEnvInfraCooldown()` 把 streak 归零（卡 `ok` 结算后调用）。

#### Scenario: 指数递增与到期

- **WHEN** 连续调用 `noteEnvInfraCooldown` 5 次（注入固定 now）
- **THEN** 冷却依次为 60000 / 120000 / 240000 / 480000 / 480000 ms
- **AND** `envInfraCooldownMs(until + 1) === 0`

#### Scenario: 成功后归零

- **WHEN** 调用 `clearEnvInfraCooldown()` 后再 `noteEnvInfraCooldown`
- **THEN** 冷却回到 60000 ms

### Requirement: ENV_INFRA_ERROR 的 outcome 触发冷却并停本 run 派发

`dispatchTask` 返回 `ok === false && reason === "interrupted"` 且 error 匹配 `/environment-level|ENV_INFRA/` 时，
MUST 调 `noteEnvInfraCooldown(task.taskId)` 并停止本 run 后续派发（余卡留 offered），与 429 的 `rateLimitedStop` 同形。

#### Scenario: outcome 命中环境级错误

- **WHEN** 一张卡的 dispatchTask 返回 `{ok:false, reason:"interrupted", error:"facet chat exited 1 (environment-level, retried 2x): … 504 …"}`
- **THEN** 写 `env-infra-cooldown.json`（streak+1、until=now+cooldownMs），本 run 的后续卡不再 dispatch

### Requirement: 回归测试可红可绿

`scripts/test-env-infra-cooldown.mjs` MUST 用 `TIDE_ENV_INFRA_COOLDOWN_FILE` 指向临时文件（不碰真实 `~/.facet`），
断言递增序列、到期归零与 clear 归零（改前红、改后绿）。

#### Scenario: 改前必红

- **WHEN** 用未加这组导出的 `tide-run-backlog.mjs` 跑 `node --test scripts/test-env-infra-cooldown.mjs`
- **THEN** 断言失败（导出为 undefined）

#### Scenario: 改后绿

- **WHEN** 加实现后跑 `node --test scripts/test-env-infra-cooldown.mjs`
- **THEN** 全部断言通过；`node --check scripts/tide-run-backlog.mjs` rc=0；`openspec validate tide-env-infra-cooldown --strict` 通过
