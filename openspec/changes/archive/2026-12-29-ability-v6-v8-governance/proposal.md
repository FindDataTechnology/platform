# Change: ability-v6-v8-governance

## Why

Ability 层在 v5 之后已有不可变版本、通道、影响预览、健康报告与按版本契约归因，但通道移动仍无 fail-closed 门禁与自动回滚，灰度只能整通道切换，健康报告也缺少按版本的成功率/成本观测。本次迭代补齐 v6 晋级门禁与回滚、v7 确定性百分比/cohort 灰度、v8 outcome/成本观测，并把三者接入 HTTP、RBAC、CLI、客户端与 `#/abilities` 可见面。

## What Changes

1. **v6 晋级门禁**：新增纯模块 `lib/ability-promotion.js`（策略校验、blockers、高风险 codes、`allow|confirmation_required|blocked`）；`store` 新增 `evaluateChannelPromotion/promoteChannel/rollbackChannel/evaluateChannelGuard/autoRollbackChannel`；回滚候选跳过历史已回滚版本避免振荡；新增 `scripts/ability-channel-guard.mjs`。
2. **v7 灰度分流**：内核新增 FNV-1a `abilityRolloutBucket` 并在 `resolveAbilityBindings` 应用 rollout；`store` 新增 `ability_rollouts` 表与 CRUD，通道移动清理 overlay；HTTP/CLI/客户端/UI 接入。
3. **v8 outcome 观测**：`ability_spawn_executions` 迁移 outcome/duration/tokens/cost/turn 列与 `recordSpawnOutcome`；健康报告新增顶层与逐版本 `outcomes` 桶及窗口契约口径字段；spawn 运行时每轮自动累计上报，缺失指标保持 null。
4. **鉴权与接线**：`ability-auth`/`rbac-wire`/`rbac/services/ability.json` 增加 `executionOutcome/channelRollback/rolloutSet` 并重新生成 host wire。
5. **可见面与文档**：`#/abilities` 增加 gate 确认、回滚、rollout 管理与 outcome 展示，五语言 locale；更新 `docs/ability-layer.md` 与三份主 spec。

## Non-goals

- 不改变契约判定逻辑与生命周期门禁；
- 不猜测缺失的 token/cost 指标；
- 本次提交不包含线上部署（部署验收另项执行）。

## Impact

- 新增：`lib/ability-promotion.js`、`scripts/ability-channel-guard.mjs`、三份 `openspec/specs/*/spec.md`、本归档目录
- 修改：`lib/{ability-store.js,ability-store.test.js,ability-auth.js,ability-runtime.js,rbac-wire.js}`、`packages/facet-kernel/src/{ability.js,ability.test.js}`、`facet/{ability-routes.js,ability-routes.test.mjs}`、`facet/cli/{ability-commands.mjs,ability-commands.test.mjs,work-session.mjs,work-session.test.mjs}`、`rbac/services/{ability.json,facet-host.json}`、`web/src/{lib/abilities-client.ts,lib/abilities-client.test.mjs,components/domain/AbilityCatalogView.tsx,locales/*/common.json}`、`docs/ability-layer.md`
