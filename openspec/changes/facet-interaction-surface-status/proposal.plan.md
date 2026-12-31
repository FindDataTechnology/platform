# facet-interaction-surface-status — 回填 interaction-surface 蓝图故事状态与 change 对齐

## 为什么

`product-blueprints/interaction-surface.yaml`（version 1，updated 2026-12-30）的 12 个故事**全部 `status: draft`**，但对应 6 个 OpenSpec change 在 2026-12-31 已基本完成：

| change | 已勾 / 总任务 | 剩余 |
|---|---|---|
| `add-surface-contract` | 17 / 18 | 1.1 `.ds-tooling/ds` subtree 迁入 `packages/ds` |
| `add-component-registry` | 20 / 20 | 0 |
| `add-workbench-runtime` | 17 / 17 | 0 |
| `bind-ability-to-dashboard` | 13 / 13 | 0 |
| `redesign-tide-workbench` | 23 / 24 | 5.3 归档合并（需用户确认） |
| `add-dashboard-spec-migration` | 19 / 19 | 0 |

蓝图与台账失真导致 `tide blueprint` / `tide align` 无法判断交互面真实进度，也拖住 `frontend-solution.yaml#O1/O2` 的判定。另有 `tide align --strict` 可检 story 生命周期 × 活跃 change 的漂移。

## 故事

- story: `product-blueprints/frontend-solution.yaml#us-frontend-spec-workbench`

## 范围

- 按 6 个 change 的实际交付逐条回填 `interaction-surface.yaml` 的 12 个故事状态、验收证据与 history（升 version 2），保留未完成的 `add-surface-contract` 1.1 为明确缺口，不把未做的写成 ready。
- 跑 `node scripts/check-product-blueprint.mjs --strict product-blueprints/interaction-surface.yaml` 与 `tide align --strict`，记录真实结果。
- 写 acceptance 脚本校验：每个故事 status 与对应 change 的任务完成度一致、未完成项如实留痕、无凭空 ready。

## 非目标

- 不执行 `.ds-tooling/ds` 的 subtree 迁移（那是另一个 change）与 `redesign-tide-workbench` 归档合并（需用户确认）。
