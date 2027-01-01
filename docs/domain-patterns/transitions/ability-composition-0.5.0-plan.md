# Ability 组装范式 0.5.0 过渡计划（多路工作包）

> 生成：2027-01-01 · 状态：已完成（17/17 领域迁移，5 套 0.5.0 已提升 active） · `domain-pattern-transition/v1` · 机器可读清单见 `ability-composition-0.5.0-plan.json`

- 目标：5 套业务范式 `0.5.0`（active）覆盖 17 领域；`education` 作为试点先行，其余 16 个按域隔离工作包已完成迁移（17/17 领域 verify pass，192/192 模块 implemented）
- 待并行：0 个（历史计划：16 个按域隔离工作包，1 批 × 最多 18 槽）
- 共享文件：`docs/domain-patterns/domain-pattern-map.yaml`（仅 integrator 串行写；各域工作包只改 `owns.files`）
- 每个工作包流程：`domain-pattern-transition.mjs apply --domain <id> --pattern <pattern> --from 0.4.0 --to 0.5.0 --write` → 按蓝图故事补领域定制/验证分片 → `verify --domain` → 域级测试 → 提交；integrator 汇总后跑跨域门禁。

## analysis-workbench（0.4.0 → 0.5.0 · active）

- 新增模块：`ability-kits`；新增能力：`ability-composition`；新增门：`ability-composition`

| 槽位 | 领域 | 状态 | 拥有文件（可并行） | 重点故事 |
|---|---|---|---|---|
| 1 | bench | 已迁移 | `product-blueprints/bench.yaml`<br>`domains/bench/pattern-modules/analysis-workbench/**`<br>`verification/bindings/bench.yaml` | us-bench-mcp-batch、us-bench-orchestration-loop、us-bench-acp-packet-parallel |
| 2 | data-ontology | 已迁移 | `product-blueprints/data-ontology.yaml`<br>`domains/data-ontology/pattern-modules/analysis-workbench/**`<br>`verification/bindings/data-ontology.yaml` | us-data-ontology-orchestration-loop、us-data-ontology-acp-packet-parallel |
| 3 | investment-research | 已迁移 | `product-blueprints/investment-research.yaml`<br>`domains/investment-research/pattern-modules/analysis-workbench/**`<br>`verification/bindings/investment-research.yaml` | us-investment-research-orchestration-loop、us-investment-research-acp-packet-parallel |
| 4 | law-workbench | 已迁移 | `product-blueprints/law-workbench.yaml`<br>`domains/law-workbench/pattern-modules/analysis-workbench/**`<br>`verification/bindings/law-workbench.yaml` | us-lw-deliverable-pack、us-lw-industry-packs、us-lw-solution-observability、us-law-workbench-orchestration-loop、us-law-workbench-acp-packet-parallel |
| 5 | marketing | 已迁移 | `product-blueprints/marketing.yaml`<br>`domains/marketing/pattern-modules/analysis-workbench/**`<br>`verification/bindings/marketing.yaml` | us-marketing-orchestration-loop、us-marketing-acp-packet-parallel |

## execution-tooling（0.4.0 → 0.5.0 · active）

- 新增模块：`ability-kits`；新增能力：`ability-composition`；新增门：`ability-composition`

| 槽位 | 领域 | 状态 | 拥有文件（可并行） | 重点故事 |
|---|---|---|---|---|
| 6 | video-creation | 已迁移 | `product-blueprints/video-creation.yaml`<br>`domains/video-creation/pattern-modules/execution-tooling/**`<br>`verification/bindings/video-creation.yaml` | us-jc-probe-before-burn、us-jc-lane-preflight、us-jc-facet-video-pack、us-video-creation-orchestration-loop、us-video-creation-acp-packet-parallel |

## retrieval-catalog（0.4.0 → 0.5.0 · active）

- 新增模块：`ability-kits`；新增能力：`ability-composition`；新增门：`ability-composition`

| 槽位 | 领域 | 状态 | 拥有文件（可并行） | 重点故事 |
|---|---|---|---|---|
| — | education | 已迁移 | `product-blueprints/education.yaml`<br>`domains/education/pattern-modules/retrieval-catalog/**`<br>`verification/bindings/education.yaml` | us-education-orchestration-loop、us-education-acp-packet-parallel |
| 7 | gov-politics | 已迁移 | `product-blueprints/gov-politics.yaml`<br>`domains/gov-politics/pattern-modules/retrieval-catalog/**`<br>`verification/bindings/gov-politics.yaml` | us-gov-politics-orchestration-loop、us-gov-politics-acp-packet-parallel |
| 8 | serious-text | 已迁移 | `product-blueprints/serious-text.yaml`<br>`domains/serious-text/pattern-modules/retrieval-catalog/**`<br>`verification/bindings/serious-text.yaml` | us-st-doc-caliber、us-st-provenance、us-st-role-suites、us-serious-text-orchestration-loop、us-serious-text-acp-packet-parallel |

## surface-entry（0.4.0 → 0.5.0 · active）

- 新增模块：`ability-kits`；新增能力：`ability-composition`；新增门：`ability-composition`

| 槽位 | 领域 | 状态 | 拥有文件（可并行） | 重点故事 |
|---|---|---|---|---|
| 9 | facet | 已迁移 | `product-blueprints/facet.yaml`<br>`domains/facet/pattern-modules/surface-entry/**`<br>`verification/bindings/facet.yaml` | us-facet-domain-anonymous-browse、us-facet-domain-install-from-listing、us-facet-domain-orchestration-iteration、us-facet-orchestration-loop、us-facet-acp-packet-parallel |
| 10 | serious-social | 已迁移 | `product-blueprints/serious-social.yaml`<br>`domains/serious-social/pattern-modules/surface-entry/**`<br>`verification/bindings/serious-social.yaml` | us-zhiyu-coattend-room、us-zhiyu-im-bridge-oneseat、us-zhiyu-guest-embed、us-zhiyu-presence-truth、us-serious-social-orchestration-loop、us-serious-social-acp-packet-parallel |
| 11 | wanxing | 已迁移 | `product-blueprints/wanxing.yaml`<br>`domains/wanxing/pattern-modules/surface-entry/**`<br>`verification/bindings/wanxing.yaml` | us-wx-run-any-ai-workload、us-wx-deliverable、us-wx-catalog-browse、us-wx-deploy-serve、us-wx-managed-infra-ops、us-wx-alert-webhooks、us-wx-runtime-audit、us-wx-managed-infra-remove、us-wx-runtime-health-alerts、us-wx-tenant-quota-reset、us-wx-tenant-audit、us-wx-version-activate、us-wx-alert-silences、us-wx-canary-rollout、us-wx-managed-infra-thresholds、us-wx-rollout-auto-promote、us-wx-tenant-runtime-overview、us-wx-tenant-audit-csv-export、us-wx-settlement-csv-export、us-wanxing-orchestration-loop、us-wanxing-acp-packet-parallel |
| 12 | yizuo-platform | 已迁移 | `product-blueprints/yizuo-platform.yaml`<br>`domains/yizuo-platform/pattern-modules/surface-entry/**`<br>`verification/bindings/yizuo-platform.yaml` | us-yizuo-domain-orchestration-iteration、us-yizuo-platform-orchestration-loop、us-yizuo-platform-acp-packet-parallel |

## transaction-fulfillment（0.4.0 → 0.5.0 · active）

- 新增模块：`ability-kits`；新增能力：`ability-composition`；新增门：`ability-composition`

| 槽位 | 领域 | 状态 | 拥有文件（可并行） | 重点故事 |
|---|---|---|---|---|
| 13 | commitment-market | 已迁移 | `product-blueprints/commitment-market.yaml`<br>`domains/commitment-market/pattern-modules/transaction-fulfillment/**`<br>`verification/bindings/commitment-market.yaml` | us-commitment-market-orchestration-loop、us-commitment-market-acp-packet-parallel |
| 14 | ecommerce | 已迁移 | `product-blueprints/ecommerce.yaml`<br>`domains/ecommerce/pattern-modules/transaction-fulfillment/**`<br>`verification/bindings/ecommerce.yaml` | us-ecommerce-orchestration-loop、us-ecommerce-acp-packet-parallel |
| 15 | erp | 已迁移 | `product-blueprints/erp.yaml`<br>`domains/erp/pattern-modules/transaction-fulfillment/**`<br>`verification/bindings/erp.yaml` | us-erp-orchestration-loop、us-erp-acp-packet-parallel |
| 16 | securities-trading | 已迁移 | `product-blueprints/securities-trading.yaml`<br>`domains/securities-trading/pattern-modules/transaction-fulfillment/**`<br>`verification/bindings/securities-trading.yaml` | us-securities-trading-orchestration-loop、us-securities-trading-acp-packet-parallel |

## 串行整合与发布

1. 各域工作包按槽位并行准备分支，`owns.files` 互不重叠；
2. integrator 逐域运行 `apply --write` 并串行更新共享 map 对应行；
3. 运行 `node scripts/check-domain-patterns.mjs --strict`、`node scripts/check-platform-capabilities.mjs`、`node scripts/check-domain-pattern-modules.mjs --run`、`node scripts/domain-orchestration.mjs verify --all --strict` 与相关单测；
4. 17 领域全部迁完并验收后，把 5 套 0.5.0 范式 `status` 从 `draft` 提升为 `active`，再发布主干（已完成，见下方完成记录）。

## 完成记录（2027-01-01）

- 17/17 领域已迁到对应 `0.5.0`，受管 contract/manifest 重写、`ability-kits` 物化并登记 `ability-composition` 能力证据。
- 5 套业务范式 `0.5.0` 已由 `draft` 提升为 `active`，共享 `domain-pattern-map.yaml` 由 integrator 串行更新完成。
- 校验：`check-domain-patterns --strict`（pinned=17、behind=0、module-gap=0、module-implemented=192）、`check-domain-pattern-modules --run`（192/192）、`validate-abilities`（17 abilities / 2 packs / 0 errors）。
