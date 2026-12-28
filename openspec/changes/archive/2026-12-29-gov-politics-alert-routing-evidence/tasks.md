# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/gov-politics.yaml` 为 `us-gov-alert-routing` 登记 `links.changes: [gov-politics-alert-routing-evidence]` 并追加蓝图 history v6（version 5→6，updated 2026-12-29；不改故事正文与 draft 状态）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/gov-politics-alert-routing-evidence/spec.md`，以真实可跑命令声明覆盖 `acc-gov-route-1` / `acc-gov-route-2`
- [x] 1.3 复跑既有实现与判据（不改路由实现与探针）：`node --test lib/source-alert-router.test.mjs` 8/8 pass，`scripts/test-gov-politics-stories.mjs` 两条场景判据均 pass

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-gov-politics-stories.mjs --story us-gov-alert-routing --scenario acc-gov-route-1` 与 `--scenario acc-gov-route-2`，两条均 `pass`
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs gov-politics-alert-routing-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/gov-politics.yaml` 与 `openspec validate gov-politics-alert-routing-evidence --strict`

## Workflow follow-up

- 已用 `openspec archive gov-politics-alert-routing-evidence --yes` 归档到 `openspec/changes/archive/2026-12-29-gov-politics-alert-routing-evidence/`，并把 `specs/gov-politics-alert-routing-evidence/spec.md` 合并进 `openspec/specs/gov-politics-alert-routing-evidence/spec.md`（3 条 Requirement 新增）；Goal Loop 扫描不再产出 `us-gov-alert-routing` 缺口；故事 status 保持 draft，由 Tide gate/verdict 按证据判定是否 verified。