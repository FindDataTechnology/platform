# Change: ability-observability-and-compat

## Why

Ability 层已具备版本、通道、挂载与执行记录，但还缺两项收口能力：发布跨大版本时没有破坏性变更声明门禁，运营侧也没有采用率/消费方/执行量统计读面。补齐后 ability 才能被持续维护、审计和规模化运营。

## What Changes

1. 兼容性门禁（`packages/facet-kernel/src/ability.js` + `lib/ability-store.js` + `facet/ability-routes.js`）：
   - `validateAbilityManifest` 接受可选 `compatibility` 对象：`{ breaking: boolean, notes?: string }`，类型不合法报错。
   - `store.publish` 在写入前检查已有版本：若新版本 major 大于已有任一版本 major（即跨大版本），manifest 必须声明 `compatibility.breaking === true`，否则抛 `ABILITY_BREAKING_CHANGE_UNDECLARED`（400，details 带 prevMajors/nextVersion）；声明了 breaking 则允许发布并在返回结果带 `compatibility`。同 major/次版本发布不受影响，首次发布 `1.0.0` 无需声明。
   - 路由层将新错误码透传为 JSON；补 store/route/kernel 测试。
2. 运营统计（`lib/ability-store.js` + 新 `lib/ability-stats.js` 可选 + `facet/ability-routes.js`）：
   - Store 新增 `getStats({ now = new Date().toISOString() } = {})`（只读 SQL 聚合）返回：
     - `abilities: { total, deprecated, byDomain }`
     - `versions: { total }`
     - `channels: { total, byChannel }`（按 ability_channels 行聚合）
     - `mounts: { total, resident, spawn, byAbility: [{ id, mounts }] }`
     - `executions: { total, last30d, byHarness }`
     - `channelEvents: total`、`relations: total`
   - 新增只读路由 `GET /api/abilities/stats` 返回 `{ ok: true, stats }`。
   - 新增前端组件 `web/src/components/domain/AbilityOpsSummary.tsx` 和 `abilities-client.ts` 的 `getVersionedAbilityStats` 类型/函数，在 `AbilityCatalogView.tsx` 顶部展示精简运营摘要（abilities/versions/mounts/executions 及按 harness 分布）；补客户端类型与基本单测/构建检查。
3. 更新 `docs/ability-layer.md` 说明大版本兼容门禁与统计 API；补全部测试。

## Non-goals

- 不自动计算兼容性 diff（破坏性声明由发布者显式负责）；
- 不引入外部时序数据库或报表导出，只提供 store 内聚合与 JSON API；
- 不部署线上。

## Impact

- `packages/facet-kernel/src/ability.js`、`lib/ability-store.js`、`facet/ability-routes.js`
- 新增 `web/src/components/domain/AbilityOpsSummary.tsx`
- `web/src/lib/abilities-client.ts`、`web/src/components/domain/AbilityCatalogView.tsx`
- `docs/ability-layer.md` 与对应测试