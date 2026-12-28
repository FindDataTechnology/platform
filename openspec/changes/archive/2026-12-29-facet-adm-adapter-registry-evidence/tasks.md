# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/ability-decision-model.yaml` 为 `us-adm-adapter-registry` 登记 `links.changes: [facet-adm-adapter-registry-evidence]` 并追加蓝图 history v4（不改故事正文与 draft 状态）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/ability-decision-model/spec.md`，以可复跑命令声明覆盖 `ac-adm-adapter-promote`
- [x] 1.3 新增 `scripts/test-adm-adapter-registry.mjs`：场景判据走真实 `node facet/cli/facet.js adm adapter register|promote|rollback` CLI 子进程与隔离临时根，核对候选记录字段、逐级迁移与审计、active 指针、越界 registryDigest 拒绝、覆盖内推进与 rollback 保留新旧记录

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-adm-adapter-registry.mjs --all`（场景 `ac-adm-adapter-promote` pass）
- [x] 2.2 复跑 `node --test test/adm-adapter-registry.test.mjs test/adm-registry-smoke.test.mjs`
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs facet-adm-adapter-registry-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-decision-model.yaml` 与 `openspec validate facet-adm-adapter-registry-evidence --strict`

## Workflow follow-up

- 归档时由 `openspec archive facet-adm-adapter-registry-evidence --yes` 将 change 移入 `openspec/changes/archive/2026-12-29-facet-adm-adapter-registry-evidence/`，并把 `specs/ability-decision-model/spec.md` 的 requirement 合并进既有 `openspec/specs/ability-decision-model/spec.md`；`status: draft` 保持不变，verified 由 Tide 证据链判定。