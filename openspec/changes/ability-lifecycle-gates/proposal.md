# Change: ability-lifecycle-gates

## Why

版本化 ability 已有发布、通道和关系谱系，但 `deprecate` 目前只是一条普通谱系记录：新解析仍会选中已废弃版本，也没有替代版本迁移提示、归档/退役状态，无法安全地下线一个能力。缺少生命周期门禁时，“持续维护 ability 且客户无感”只能升级、不能收口。

## What Changes

1. 在 `packages/facet-kernel/src/ability.js` 的 `resolveAbilityBindings` 增加可选 `lifecycleById` 入参（键 `"<id>@<version>"`，值 `{ status, replacedBy }`）：解析候选版本时只接受 `active`；若唯一匹配版本不是 active，返回带 `abilityId`、`version`、`lifecycle`、`replacedBy` 的结构化错误，不伪造成功。
2. 在 `lib/ability-store.js` 实现版本级生命周期：
   - 新增关系类型 `archive` / `retire`；`deprecate` 允许可选的 `to` 作为替代版本，不再强制禁止目标。
   - 生命周期状态优先级 `retired > archived > deprecated > active`；`manifest.deprecated === true` 视为 `deprecated`。
   - `getVersionLifecycle(abilityId, version)` 返回 `{ status, replacedBy, reason, at, relationId }`；`getVersion` 和 `getAbility` 的版本列表带 `lifecycle`；`getAbility` 返回当前查看版本的 `lifecycle`。
   - 新解析（`resolve`/`resolvePack`）通过生命周期表阻断非 active 版本；`refreshMount` 如果解析不到活跃版本、但旧快照里所有版本都仅 `deprecated`（非 archived/retired），保留旧快照并返回 `{ retained: true, changed: false, warning }`；archived/retired 才抛 `ABILITY_RESOLVE_FAILED`。如存在满足 range 的活跃新版本，则正常升级。
   - `setChannel` 不得把任何通道指向非 active 版本，抛 `ABILITY_VERSION_UNAVAILABLE`（409）。
   - 新增 `setVersionLifecycle({ abilityId, version, status, replacedBy, reason, actor })`，只追加关系事件，不修改历史 manifest；`replacedBy` 支持 `{ abilityId, version }` 或 `"id@version"` 字符串，且目标版本必须存在。
3. 在 `facet/ability-routes.js` 增加管理 API（沿用 `canPublish` 鉴权）：
   - `POST /api/abilities/:id/versions/:version/lifecycle`，body `{ status: "deprecated"|"archived"|"retired", replacedBy?, reason? }`；
   - `GET /api/abilities/:id/versions/:version/lifecycle` 返回当前生命周期；
   - 现有 `POST /api/abilities/relations` 也接受新关系类型。
4. 在 `web/src/components/domain/AbilityCatalogView.tsx` 与 `abilities-client.ts` 展示版本生命周期徽标与替代版本；对可管理用户展示 deprecated / archived / retired 操作控件与 replacedBy 选择，调用新 API；5 个 locale 补文案（`npm run check:locales` 必须通过）。
5. 更新 `docs/ability-layer.md` 描述生命周期语义与 API；补测试覆盖 kernel 过滤、store 优先级与保留旧快照、路由鉴权与状态、UI client 调用。

## Non-goals

- 不做自动迁移候选会话里的旧版本挂载，不自动改 stable 指针；
- 不改 `ability/1` manifest 的不可变语义（生命周期用 append-only relation 记录）；
- 不部署线上、不改部署仓或公共快照仓库。

## Impact

- `packages/facet-kernel/src/ability.js`、`lib/ability-store.js`、`facet/ability-routes.js`
- `web/src/components/domain/AbilityCatalogView.tsx`、`web/src/lib/abilities-client.ts`、`web/src/locales/*/common.json`
- 对应 `*.test.*` 与 `docs/ability-layer.md`
