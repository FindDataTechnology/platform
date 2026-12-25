# Review — component-library-base-ui

- verdict: **pass**
- byRole: reviewer (MainAgent direct session)
- at: 2026-12-25
- reviewedCommit: 09667cec2e (gitee/main；公开快照 44185c1e25)

## 判定摘要

- **Spec 一致性**：8 条 story 对应的 1.1–8.1 共 16 张实施卡在 `tasks.md` 均有实现与真实命令证据；6.2 已将 `web/src/pages/ResourcesPage.tsx` 的剩余旧引用改到唯一实现层（`@ds/blocks/page-shell`、`@ds/blocks/toast`、`@ds/atoms/{input,button,checkbox}`），保留 `@finddatatechnology/facet-components` 的 ConfirmDialog/EmptyState/ErrorState/LoadingState；`grep -n "@/components/ui" web/src/pages/ResourcesPage.tsx` 无输出。
- **规格门**：`node scripts/check-migration-map.mjs` 25/25 映射绿；`node scripts/check-registry.mjs` 10 item / 33 files 绿；`node packages/facet-components/scripts/check-agent-discovery.mjs` 版本 1.1.0 一致；`node packages/facet-components/scripts/verify-schema-version.mjs` 7 schema / 9 entries 版本 1.1.0 一致；`node scripts/check-component-adoption.mjs --self-check` systems 18（react 13 + astro 5）；`node scripts/check-design-tokens.mjs` 两包 coverage 100%、62/62 对 AA。
- **代码质量**：旧原语冻结门 `FROZEN_OLD_PRIMITIVE` 同步删除 ResourcesPage 与已迁完的 FacetComponentsSentinel 空 pin；冻结测试的「真实已接入页」夹具改为仍有 pin 的 `web/src/pages/AgentMarketPage.tsx`，正例（原文拷贝 rc 0）与负例（新增一条旧原语 import rc 1 并点名）都仍通过；`node --test scripts/test-design-lint-freeze.mjs` 17 pass、`node --test scripts/test-design-lint.mjs` 29 pass、`node scripts/design-lint.mjs` rc 0 无新增违例；`npx biome check` 改动 3 文件干净；`npm --prefix web run typecheck` rc 0、`npm --prefix web run build` rc 0（`✓ built in 9.47s`）；14/14 `scripts/test-facet-components-stories.mjs` 场景 pass（含 `us-fc-migration-path.A1`）。
- **安全与约束**：未新增运行时依赖、未改 token 源、未提交临时 npm 凭据；公开快照已同步（`FindDataTechnology/platform` main = `44185c1e25`），禁品清理保留；ResourcesPage 无 `@/components/ui/*` 引用。

## Must-fix

- 无。

## Should-fix / 遗留

- `3.2` 记录：Trusted Publisher 已于 2026-12-25 注册（FindDataTechnology/platform · facet-components-publish.yml · npm publish + npm stage publish，npm 页显示 Pending validation，需下次 tag 发布验证）；`facet-tokens` 尚无对应发布 workflow（本次维护者 npm 发布会话已完成 1.0.0 首发，不阻塞本 change 收口）。
- `web/src/components/Sidebar.tsx` 仍有 `tiny-control` 基线收紧 hint（既存、与本 change 无关）。
- 20 个其它系统真实迁移按 proposal 范围外，逐仓另立 change。

## 复跑命令

```bash
cd <worktree>
node scripts/design-lint.mjs
node --test scripts/test-design-lint-freeze.mjs
node --test scripts/test-design-lint.mjs
npm --prefix web run typecheck
npm --prefix web run build
node scripts/check-migration-map.mjs
node scripts/check-registry.mjs
node packages/facet-components/scripts/check-agent-discovery.mjs
node packages/facet-components/scripts/verify-schema-version.mjs
node scripts/check-component-adoption.mjs --self-check
node scripts/check-design-tokens.mjs
```