# Tasks: ability-v2-closeout

- [x] 2.1 新增 `lib/ability-auth.js` 与 `facet/ability-routes.js` 统一 RBAC 写鉴权；补 `lib/rbac-wire.js` 9 条 ability 路由、`rbac/services/ability.json` 并生成 host wire 产物。
- [x] 2.2 扩展 `lib/ability-store.js`：`ability_grants`、`ability_contract_events`、stale/mountEvents/contract/grants 统计；运行时 ACP/spawn 授权优先级与契约事件落库。
- [x] 2.3 新增 `GET/PUT /api/abilities/grants`、`GET /api/abilities/contract-events`；扩展 `abilities-client.ts`、`AbilityOpsSummary.tsx`、`AbilityCatalogView.tsx`、五语言 locale。
- [x] 2.4 新增 `lib/ability-pack-refs.js`，扩展 `scripts/ability-domain-import.mjs` 的 `--packs-dir`/`--write-pack-refs`/`packRefPlan` 并补测试；盘点法律领域 ready/blocked 清单。
- [x] 2.5 新增 `scripts/ability-mount-patrol.mjs` 与测试；扩展 `facet/cli/ability-commands.mjs` 的 `channel`/`lifecycle`/`mount` 并补测试。
- [x] 2.6 补 v2 专项测试、更新 `docs/ability-layer.md` 与 OpenSpec，跑目标回归、locale、typecheck、wire 校验与 `git diff --check`。
