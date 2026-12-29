# Change: ability-v4-runtime-health

## Why

Ability 层已具备版本差异（v3）与通道切换影响预览，但运营在 stable/canary 通道运行期间仍缺少一个只读、确定性的“运行健康”视图：每个版本被多少常驻/派生挂载采用、产生多少执行、契约事件通过/阻断情况如何。本次迭代在不改变运行时绑定与发布门禁的前提下，补齐 `ability-health/1` 观测面，并接入 HTTP、CLI 与 `#/abilities` 可见面。

## What Changes

1. **Store 健康报告**：`lib/ability-store.js` 新增 `getAbilityHealth({ abilityId, now, windowDays })`，聚合 `ability_mounts`、`ability_spawn_executions`、`ability_contract_events` 与当前通道指针，输出逐版本挂载/执行统计、契约通过/阻断计数与比率；只读、窗口可注入、校验 1..365 天。
2. **HTTP 读面**：新增公开只读 `GET /api/abilities/:id/health?windowDays=&now=`，错误码 `ability_health_window_invalid`(400) / `ability_not_found`(404)。
3. **CLI 与客户端**：`facet ability health <id> [--window-days] [--now]` 输出单行 JSON；`abilities-client.ts` 新增健康类型与 `getVersionedAbilityHealth`。
4. **可见面**：`#/abilities` 展开详情增加「版本运行健康」面板（汇总、逐版本行、stale/契约阻断提示），五语言 locale 同步。
5. **测试、文档与 OpenSpec**：补 store/route/CLI/client 测试，更新 `docs/ability-layer.md`，归档本 change 并生成主 spec `ability-runtime-health`。

## Non-goals

- 不按版本拆分契约事件（事件表仅存 ability id）；
- 不自动回滚、不新增通道移动阻断门禁；
- 不部署线上。

## Impact

- 新增：`openspec/specs/ability-runtime-health/spec.md`、`openspec/changes/archive/2026-12-29-ability-v4-runtime-health/*`
- 修改：`lib/{ability-store.js,ability-store.test.js}`、`facet/{ability-routes.js,ability-routes.test.mjs}`、`facet/cli/{ability-commands.mjs,ability-commands.test.mjs,facet.js}`、`web/src/lib/{abilities-client.ts,abilities-client.test.mjs}`、`web/src/components/domain/AbilityCatalogView.tsx`、五语言 locale、`docs/ability-layer.md`
