# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/ability-decision-model.yaml` 为 `us-adm-decision-dataset` 登记 `links.changes: [facet-adm-decision-dataset-evidence]` 并追加蓝图 history v2（不改故事正文与 draft 状态）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/ability-decision-model/spec.md`，以可复跑命令声明覆盖 `ac-adm-decision-record` / `ac-adm-dataset-manifest`
- [x] 1.3 新增 `scripts/test-adm-decision-dataset.mjs`：两条场景判据走真实 `facet work declare --goal/--role` / `facet adm dataset build --since` CLI 与真实 work store（隔离临时根 sqlite），逐项核对记录字段/幂等/registryDigest 敏感性/--since/坏样本剔除计数/G1–G4 非零退出不出包
- [x] 1.4 补齐 `adm-decision/1` 记录 `registry.registryDigest` / `decision.snapshotDigest` 别名与校验；修正 `test/adm-decision-record.test.mjs` / `test/adm-dataset.test.mjs` 的 CLI 环境隔离（清理 `FACET_WORK_STORE_URL` 等变量）

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-adm-decision-dataset.mjs --all`（2 条场景均 `pass`）
- [x] 2.2 复跑 `node --test test/adm-decision-record.test.mjs test/adm-dataset.test.mjs` 与 `node --test packages/facet-kernel/src/adm-decision.test.js`
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs facet-adm-decision-dataset-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-decision-model.yaml`、`node scripts/check-product-blueprint.mjs changes --strict` 与 `openspec validate facet-adm-decision-dataset-evidence --strict`

## Workflow follow-up

- 已用 `openspec archive facet-adm-decision-dataset-evidence --yes` 归档到 `openspec/changes/archive/2026-12-28-facet-adm-decision-dataset-evidence/`，并把 `specs/ability-decision-model/spec.md` 合并进 `openspec/specs/ability-decision-model/spec.md`；故事保持 draft，由 Tide gate/verdict 按证据判定是否 verified。