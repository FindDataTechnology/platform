# 01 · 项目一页纸

> 槽位：① 项目一页纸 ｜ rev: 1 ｜ 更新：2026-12-28 ｜ 状态：draft
> 领域 `erp`（ERP（店面/订单/账本） · ERP 板块）｜ 项目 `erp-ledger-core` ｜ canonical domain `erp`
> 产品蓝图 `sources/product-blueprints/erp.yaml`（v6, 2026-12-27）｜ 目录快照 `sources/domains.json#erp`（2026-12-26T21:35:20+00:00）

## 一句话定位
**ERP · 复式账本内核**：一张行业无关的复式账本内核：订单、收款、库存按同一口径入账， 月底对账是对账本的查询，不是三个表格的手工比对。

- 目录定位：复式账本内核 + 行业模板，订单·收款·库存三方可对账
- 差异化：唯一把行业无关复式账本内核与跨境/餐饮/仓配垂类对账模板结合、且订单·收款·库存三方同口径对账的 ERP 平台。

## 为什么做（Problem）
订单、收款与库存各记各的账，月底对不上；换一个行业又要重做一遍科目与对账规则 （web/public/domains.json:41-460 dossier.problem）。ERP 板块已登记且公开可读 （access=public），2026-11-29 实测 query_balance 返回真实科目余额，但仓内没有产品 蓝图回答「为什么造、给谁、做成什么样、明确不做什么」——本蓝图补这个缺口。

- 目录口径：订单、收款与库存各记各的账，月底对不上；换一个行业又要重做一遍科目与对账规则。

## 给谁做（Roles）
| 角色 | 想要什么 |
|---|---|
| 财务与对账人员 | 月底直接查账本回答「三方对没对上」，不用三张表手工追 |
| 业务运营（订单/库存侧） | 下单与出入库动作自动过账，不用另建财务表 |
| AI agent | 经 fd-erp-ledger-mcp 查余额与对账口径，全链可脚本化 |

- 适合：有订单/收款/库存对账需求的财务与运营团队；要按行业模板落地复式账本的实施方
- 不适合：只需要开票/报税工具的团队；期望平台代收代付或执行资金的团队

## 做成什么样（Outcomes）

### 产品蓝图判据

- **O1** 行业无关的复式账本内核，科目余额可查（2026-11-29 实测：1300 借/贷 50/50 余额 0、4000 同）。
- **O2** 跨境/餐饮/仓配等行业对账模板可直接套用（科目映射与过账规则）。
- **O3** 订单·收款·库存三方按同一口径对账——三方差异是账本查询的输出。

### 目录口径

- 行业无关的复式账本内核，科目余额可查
- 跨境/餐饮等行业对账模板可直接套用
- 订单·收款·库存三方按同一口径对账

## 边界（Out of scope）

- 不提供资金池、代收代付或分账执行；资金走持牌通道
- 开票/税务申报不自研、当前不提供
- 行业模板只覆盖跨境/餐饮/仓配
- 不提供资金池、代收代付或分账执行——资金走持牌通道（boundaries :dossier）
- 不自研开票/税务申报，当前不提供
- 行业模板只覆盖跨境/餐饮/仓配三套——其他行业要么套模板改造，要么不在承诺内

## 关键假设与数字

| 项 | 值 |
|---|---|
| canonical 领域 / 条线 | `erp` · ERP 板块（`erp`） |
| 可见性 / 状态 / 访问 | public / surface-only / public |
| 入口 | ERP 板块（web · https://erp.finddatatech.cloud/） |
| 蓝图版本 / 更新 | v6 / 2026-12-27（product-blueprint/v1） |
| 蓝图 outcomes / roles / 用户故事 | 3 / 3 / 11 |
| 目录能力面 / included | faces 3（gateway_mcp、web、workspace） · packs 2 / skills 2 / MCP 2 |
| 目录 solves 证据 | 3 条（stale 0 条） |
| status.last_verified | 2026-12-26 |
| demo 输入 | 有 prompt |

**关键假设**：本素材包冻结 `sources/domains.json`（快照）与产品蓝图快照，用于人机同读的规划与验收依据；线上实时状态、凭据与入口可用性以源服务实测为准，不把本包当作线上回执。

## 人机同读约定

- **Agent 读**：`index.yaml` → 01/02/03/04/05/06/07/08 的 canonical 文本；路由只看 `index.yaml` 的 `summary/readIf`。
- **人读**：`00-pack-review.html`（单页评审页，含可缩放交付图/能力图）；图/HTML 均由源重建，不可当唯一真源。
- **变更**：改源 → 槽位 rev+1 并登记 `revHistory` → `render-views.mjs` → `check-pack.mjs` → `build-review.mjs`。

## 真源与复跑

```bash
python3 tools/extract_domain_sources.py --check
python3 packs/erp-ledger-core/06-golden-samples/verify-golden.py
node render-views.mjs packs/erp-ledger-core
node build-review.mjs packs/erp-ledger-core
node check-pack.mjs packs/erp-ledger-core
```

来源：`sources/domains.json#erp` · `sources/product-blueprints/erp.yaml`（v6）· sha256 见 `06-golden-samples/source-index.json`。
