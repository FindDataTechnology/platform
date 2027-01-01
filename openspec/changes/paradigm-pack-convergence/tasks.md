# paradigm-pack-convergence — 任务

## 1. 机制

- [x] 1.1 范式定义落地：`config/paradigms/solution-pack-consolidation.json`（目标形态、域清单、P0–P5、配额 2、波次）
- [x] 1.2 判定纯函数：`judge()` + `loadDirectories()`；目录在时以目录为权威，缺失时报 `P0 warn` 并给临时结论
- [x] 1.3 确定性迁移：`apply`（幂等 `setFields`，保持原缩进）、`fix`（`"id@^1"` → `{id, range}`）
- [x] 1.4 闸与棘轮：`lint`（P0–P5 + `--baseline`）、`verify`（内核 `validatePackManifest`）、`self-test`（10 个判定用例 + 格式用例）
- [x] 1.5 入口：`scripts/paradigm-gate.sh`（本机定期）、`.github/workflows/paradigm-conformance.yml`（CI：self-test + 夹具 scan/lint）

## 2. 试点（erp + invest）

- [x] 2.1 域目录决策：`config/paradigm-directories/solution-pack-consolidation/{erp,invest}.json`（entry / folded / pendingUplift / abilities / rationale）
- [x] 2.2 折叠 10 个双胞胎，标 `supersededBy` + `paradigm`（fleet-packs `54cd7dd`）
- [x] 2.3 折叠目标改为域 entry，erp 8 个 roles 包统一指向 `erp-order-to-cash-fleet`（fleet-packs `b8865ef`）
- [x] 2.4 abilityRefs 形状归一：73 包 `validatePackManifest` preErrors 35 → postErrors 5（残留 5 个是 `commitment/*` version 非 semver）
- [x] 2.5 棘轮基线 `config/paradigm-baselines/solution-pack-consolidation.json`（P0 8 / P4 2 / P5 4）

## 3. 波次并行（多会话）

- [x] 3.1 wave1：marketing / tide 两域目录决策 + 折叠（各一路 ACP 会话，只写本域目录与本域 manifest）
- [x] 3.2 wave1：erp 9 个 `needs-ability` 包的能力上收（billing/credit/fact-intake/invoice/payables/posting 六个账本子面）
- [x] 3.3 建 `fleet-forging@1.0.0`（fleet-architect + actions），承接 erp-team-forge / invest-team-forge / shared/harness-constructor
- [x] 3.4 建 `warehouse-count@1.0.0`（fd-info 4 件），承接 supply-chain-warehousing-fleet / supply-chain-recon-roles
- [x] 3.5 wave2：lex / crossborder / hotel / restaurant 四域决策 + 折叠
- [x] 3.6 wave3：commitment（含 5 个 version 非 semver）/ shared / blueprints / wire 的资产面收敛

## 4. 收口

- [x] 4.1 P0 从 8 降到 0（每域有目录决策）
- [x] 4.2 P4 从 2 降到 0（两个 entry 补 abilityRefs）
- [x] 4.3 P5 从 4 降到 0（每域 active ≤ 2）
- [x] 4.4 基线随之收紧，闸进入 strict（不再用棘轮放行历史欠账）
- [x] 4.5 注册表与 fleet-packs 的 pack 定义同步机制（延续 erp pilot 4.5）


## 完成证据（2027-01-02）

- fleet-packs 回归：73 包 → platform=20 / entry=10 / keep-asset=9 / folded=34；P0=P2=P3=P4=P5=0（strict）。
- 证据文档：`docs/ability-portfolio/paradigm-convergence-2027-01-02.md`、`docs/ability-portfolio/paradigm-domain-*.md`。
- 新能力：`abilities/fleet-forging/ability.json`、`abilities/warehouse-count/ability.json`；单测 `abilities/paradigm-abilities.test.mjs` 2/2。
- 同步机制：`scripts/paradigm-ref-check.mjs` + `scripts/paradigm-gate.sh`；报告 `docs/ability-portfolio/paradigm-ref-sync-2027-01-02.json`（unknown=0）。
