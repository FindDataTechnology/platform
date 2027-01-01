# ERP 域收敛：六账本面上收 + 铸造/仓配能力补齐（2027-01-02）

## 现状

- 扫描前：{'needs-ability': 9, 'folded': 8, 'keep-asset': 1, 'entry': 1}；扫描后：{'folded': 17, 'keep-asset': 1, 'entry': 1}。
- 包事实（id / category / 岗位数 / 技能数 / 工具面 / abilityRefs / 最终判定）：

| pack | category | agents | skills | servers | abilityRefs | verdict |
|---|---|---|---|---|---|---|
| erp-billing-fleet | fleet | 3 | 0 | 0, fd-erp-ledger-mcp | erp-ledger-core@^1 | folded |
| erp-billing-fleet-roles | facet | 3 | 1 | 0, fd-erp-ledger-mcp | erp-ledger-core@^1 | folded |
| erp-credit-fleet | fleet | 3 | 0 | 0, fd-erp-ledger-mcp | erp-ledger-core@^1 | folded |
| erp-credit-fleet-roles | facet | 3 | 1 | 0, fd-erp-ledger-mcp | erp-ledger-core@^1 | folded |
| erp-fact-intake-fleet | fleet | 3 | 0 | 0, fd-erp-ledger-mcp | erp-ledger-core@^1 | folded |
| erp-fact-intake-fleet-roles | facet | 3 | 1 | 0, fd-erp-ledger-mcp | erp-ledger-core@^1 | folded |
| erp-invoice-fleet | fleet | 3 | 0 | 0, fd-erp-ledger-mcp | erp-ledger-core@^1 | folded |
| erp-invoice-fleet-roles | facet | 3 | 1 | 0, fd-erp-ledger-mcp | erp-ledger-core@^1 | folded |
| erp-ledger-kernel-pack | facet | 0 | 1 | 0 | — | keep-asset |
| erp-order-to-cash-fleet | fleet | 3 | 0 | 0, fd-erp-ledger-mcp | erp-ledger-core@^1 | entry |
| erp-order-to-cash-fleet-roles | facet | 3 | 1 | 0, fd-erp-ledger-mcp | erp-ledger-core@^1 | folded |
| erp-payables-fleet | fleet | 3 | 0 | 0, fd-erp-ledger-mcp | erp-ledger-core@^1 | folded |
| erp-payables-fleet-roles | facet | 3 | 1 | 0, fd-erp-ledger-mcp | erp-ledger-core@^1 | folded |
| erp-posting-fleet | fleet | 3 | 0 | 0, fd-erp-ledger-mcp | erp-ledger-core@^1 | folded |
| erp-posting-fleet-roles | facet | 3 | 1 | 0, fd-erp-ledger-mcp | erp-ledger-core@^1 | folded |
| erp-team-forge | fleet | 3 | 0 | 0, 1, actions, fleet-architect | fleet-forging@^1 | folded |
| erp-team-forge-roles | facet | 3 | 1 | 0, 1, actions, fleet-architect | — | folded |
| supply-chain-recon-roles | facet | 3 | 1 | 0, 1, fd-erp-ledger-mcp | erp-ledger-core@^1, warehouse-count@^1 | folded |
| supply-chain-warehousing-fleet | fleet | 3 | 0 | 0, 1, fd-erp-ledger-mcp | erp-ledger-core@^1, warehouse-count@^1 | folded |

## 判定

唯一 entry 为 `erp-order-to-cash-fleet`；8 对 X/X-roles 双胞胎与 9 个 needs-ability 包全部折叠到 entry，`erp-ledger-kernel-pack` 保留为资产。六面账本编排声明 `erp-ledger-core@^1`，跨域铸造上收 `fleet-forging@^1`，仓配数量面上收 `warehouse-count@^1`。

## 改动

写 `config/paradigm-directories/solution-pack-consolidation/erp.json`（及任务指定别名 `erp-uplift.json`）；`paradigm-migrate.mjs apply --write` 折叠 23 个包（其中 erp 17 个），给 `erp-team-forge` 补 `fleet-forging@^1`、给 `supply-chain-warehousing-fleet` / `supply-chain-recon-roles` 补 `erp-ledger-core@^1` + `warehouse-count@^1`；`fix --write` 归一能力引用形状；`validatePackManifest` 73/73 通过。

## 未闭合

无待上收包；`fleet-forging@1.0.0` 与 `warehouse-count@1.0.0` 已落 `abilities/` 并通过 kernel/composition 单测；线上注册表发布待发布通道（本机 runtime 校验通过）。
