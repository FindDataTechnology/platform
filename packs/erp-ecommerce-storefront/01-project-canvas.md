# 01 · 项目一页纸

> 槽位：① 项目一页纸 ｜ rev: 1 ｜ 更新：2026-12-28 ｜ 状态：draft
> 领域 `ecommerce`（电商（店面） · ERP 板块）｜ 项目 `erp-ecommerce-storefront` ｜ canonical domain `ecommerce`
> 产品蓝图 `sources/product-blueprints/ecommerce.yaml`（v8, 2026-12-28）｜ 目录快照 `sources/domains.json#ecommerce`（2026-12-26T21:35:20+00:00）

## 一句话定位
**电商 · 匿名可读自有店面**：匿名就能读的自有店面：商品、价格与库存同源，人和 agent 读同一份目录， 不被某个电商平台绑死。

- 目录定位：匿名可读、可下单的自有店面：商品、付款指引与查单
- 差异化：匿名可读、按租户路径隔离、商品/价格/库存同源并可直接下单的自有店面。

## 为什么做（Problem）
自有店面要么绑死在某个平台，要么没有匿名可读的商品面；agent 想读商品目录还得先登录 （web/public/domains.json:4170-4600 dossier.problem）。演示店面已登记 （entry erp.finddatatech.cloud/shop/），2026-11-29 实测匿名 200 返回 3 个真实 SKU， 但仓内没有产品蓝图回答「为什么造、给谁、做成什么样、明确不做什么」——本蓝图补这个缺口。

- 目录口径：自有店面要么绑死在某个平台，要么没有匿名可读的商品面；买家想先看商品与价格还得先登录。

## 给谁做（Roles）
| 角色 | 想要什么 |
|---|---|
| 购物者 | 不登录就能逛商品、看价格与库存 |
| 店面经营者 | 商品与库存和账本同源，上架一次两边都对 |
| AI agent | 匿名读商品目录 API，脚本化抓取真实 SKU 做比价/推荐 |

- 适合：店面目录开发者；需要该领域结果而非通用聊天的人
- 不适合：只需要通用聊天的人；要求平台替代专业判断的人

## 做成什么样（Outcomes）

### 产品蓝图判据

- **O1** 匿名可读的商品目录 API，返回真实在售 SKU（2026-11-29 实测 3 个 SKU 含价格库存）。
- **O2** 租户按精确路径隔离，读面不泄露他租户（/shop/<tenant>/* 仅见本租户；无租户头回 401）。
- **O3** 商品、价格与库存同源，可直接被 agent 调用（与 ERP 账本同一数据底座）。

### 目录口径

- 匿名可读、可下单的店面页面，直接展示在售 SKU、价格与付款指引
- 租户按精确路径隔离，读面不泄露他租户
- 商品、价格与库存同源，可直接被 agent 调用

## 边界（Out of scope）

- 店面页面匿名可读；下单生成预付单与付款指引，资金直进商家自有账户，平台不经手
- 能力边界以实际返回与凭据为准
- 当前只有 API 没有店面前端（boundaries 第一条）；前端形态不在本版承诺
- 不做支付执行：付款指引存在，但资金走持牌通道（与 erp 线同界）
- 不做多平台铺货/同步：本产品是自有店面，不代运营第三方平台店铺
- 不做通用聊天：只服务目录与商品结果（audience.not_fit）

## 关键假设与数字

| 项 | 值 |
|---|---|
| canonical 领域 / 条线 | `ecommerce` · ERP 板块（`erp`） |
| 可见性 / 状态 / 访问 | public / surface-only / web |
| 入口 | 演示店面（web · https://erp.finddatatech.cloud/shop/） |
| 蓝图版本 / 更新 | v8 / 2026-12-28（product-blueprint/v1） |
| 蓝图 outcomes / roles / 用户故事 | 3 / 3 / 10 |
| 目录能力面 / included | faces 3（gateway_mcp、web、product） · 目录未登记 packs/skills/MCP（能力面以蓝图与入口为准） |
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
python3 packs/erp-ecommerce-storefront/06-golden-samples/verify-golden.py
node render-views.mjs packs/erp-ecommerce-storefront
node build-review.mjs packs/erp-ecommerce-storefront
node check-pack.mjs packs/erp-ecommerce-storefront
```

来源：`sources/domains.json#ecommerce` · `sources/product-blueprints/ecommerce.yaml`（v8）· sha256 见 `06-golden-samples/source-index.json`。
