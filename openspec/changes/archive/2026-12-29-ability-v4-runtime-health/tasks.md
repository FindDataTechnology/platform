# Tasks: ability-v4-runtime-health

- [x] 1. 在 `lib/ability-store.js` 实现只读 `getAbilityHealth`（逐版本挂载/执行、契约事件、窗口、stale），补 store 测试
- [x] 2. 新增公开只读 `GET /api/abilities/:id/health` 路由与 400/404/统计测试
- [x] 3. 新增 `facet ability health` 子命令与 help，补 CLI 测试
- [x] 4. `abilities-client.ts` 健康类型/方法、`AbilityCatalogView.tsx` 健康面板、五语言 locale
- [x] 5. 更新 `docs/ability-layer.md`，归档 OpenSpec change 并生成主 spec
- [x] 6. 跑目标测试/全量回归、locale、typecheck、biome、wire 生成校验并推送 `gitee/main`（不部署线上）
