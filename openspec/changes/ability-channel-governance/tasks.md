# Tasks: ability-channel-governance

- [ ] 2.1 在 `lib/ability-store.js` 为 mount 摘要增加 `stale`/`staleAbilities`（对比当前 stable 指针），扩展 `listMounts` 支持 `abilityId/agentId/mode/version/limit/offset` 并新增 `countMounts`；保持 `listMounts` 返回数组兼容现有调用。
- [ ] 2.2 在 `lib/ability-store.js` 新增 `refreshMounts({ abilityId, agentId, dryRun, limit })`：按过滤条件批量刷新，dryRun 不写 mount/event，仅返回将变更项；逐 mount 捕获错误进 `failed`，返回 `{ total, changed, unchanged, retained, failed, results }`；补 `lib/ability-store.test.js` 测试分页/过滤/stale/dryRun/批量刷新。
- [ ] 2.3 在 `facet/ability-routes.js` 扩展 `GET /api/abilities/mounts`（返回 total/limit/offset/hasMore）并新增 `POST /api/abilities/mounts/refresh`（canPublish 鉴权，支持 abilityId/agentId/dryRun）；补 `facet/ability-routes.test.mjs` 覆盖未授权、过滤分页、dryRun 与真实刷新。
- [ ] 2.4 更新 `web/src/lib/abilities-client.ts`：mount 类型加 stale 字段、列表方法支持过滤参数、`setVersionedAbilityChannel` 接受 channel 参数（默认 stable 兼容旧调用）、新增 `refreshVersionedAbilityMounts`；补/更新客户端测试（如 `facet/web/src/lib/abilities-client.test.mjs` 不存在则新增并至少测 URL/方法/参数）。
- [ ] 2.5 更新 `web/src/components/domain/AbilityCatalogView.tsx`：展示 stale 徽标与过期版本、批量刷新按钮；通道控件支持 stable/canary/自定义通道名与版本选择；5 个 locale 补 key 并通过 `npm run check:locales`；更新 `docs/ability-layer.md`。
- [ ] 2.6 运行相关 node 测试、`npm run check:locales`、`openspec validate ability-channel-governance --strict` 全绿；结束时写 `SPRINT_RESULT: DONE` 与验证摘要。