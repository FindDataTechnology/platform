---
stories: [us-paradigm-pack-convergence]
---

# paradigm-domain-erp-uplift — 域收敛车道（��

## 为什么

父范式 `solution-pack-consolidation@1` 已把判定、迁移与闸做成机制（`scripts/paradigm-migrate.mjs`、
`config/paradigms/solution-pack-consolidation.json`、棘轮基线）。剩下的是**每个域自己的产品判断**：
谁是 entry、哪些包上收成 ability、折叠目标指向谁。这些判断互相不依赖，适合按域切成并行车道。

## 这一域要解决什么

ERP 域 9 个 needs-ability 包按账本子面上收为 ability（billing/credit/fact-intake/invoice/payables/posting 六面 + 铸造 + 仓配数量面）

## 边界（并行不冲突）

- 只写本域：`config/paradigm-directories/solution-pack-consolidation/erp-uplift.json` 与 fleet-packs `erp-uplift/` 下的 manifest。
- 不改 `config/paradigms/`、不改其他域的目录文件、不改 `scripts/paradigm-migrate.mjs`。
- 迁移只用 `node scripts/paradigm-migrate.mjs apply --write` 与 `fix --write`，不手改 JSON 缩进。
- 判定结论必须带证据：目录文件写 `rationale` + `evidence`，证据文档落 `docs/ability-portfolio/`。

## 验收

- `node scripts/paradigm-migrate.mjs self-test` 通过。
- `bash scripts/paradigm-gate.sh` 的棘轮闸 ok=true（不许让任何 P 规则正向增长）。
- 本域 P0 warn 消失（目录文件已决策），折叠包的 `supersededBy` + `paradigm` 标记齐全。
