---
stories:
  - us-mkt-vertical-directories
---

# 用三个垂类名录与序列做选品与客户开发

## Stories

- us-mkt-vertical-directories

## Why

故事 `us-mkt-vertical-directories`（acc-mkt-vertical-1 / acc-mkt-vertical-2）要求营销运营团队按餐饮、花卉、酒店三个垂类拿到上市公司名录（带 code 与中英文名称、实体口径与 `list_entities` 一致，同一 code 可继续取数），并对名录内公司取该垂类序列；名录外实体要明确拒绝并提示改用通用 `read` / `read_series`，不返回空序列冒充「该实体无数据」。此前本仓只有 `market-annotations.json:17737-18059` 的注解文字，既没有名录/序列工具的带日期回执，也没有把垂类名录与序列闸门落到可跑读面的代码。

本次落地：

- 新增 `lib/market-vertical-directories.js`：
  - 三个垂类固定为 `restaurant / flower / hotel`（`VERTICALS.length=3`），把 `market-catalog.json:475`（蓝图注记作 :395）「四个垂类」的文字漂移记进目录与回执分析 `catalog_vertical_count_drift`，不补造第四垂类；
  - `normalizeVerticalDirectory` 把三个 universe 工具的返回归一化成与 `list_entities` 同形的公司行（`id / entity_type=stock / code / name_zh / name_en / anchors`），花卉 `commodities`/`countries` 单列 `non_company` 不混入公司行；空名录保持 `status="empty"` + 显式 `unavailable` 原因，不编造公司行、不拿其他股票顶替；`crossCheckDirectoryWithListEntities` 核对名录 code 均在 `list_entities({entity_type:"stock"})` 中；
  - `requestVerticalSeries` 以垂类名录成员资格为闸门：名录内公司按实测 schema 调用配套序列工具（餐饮/酒店取概念码 `code`，花卉取斗南品名 `item` 或商品 `entity_id`）并返回 `points` / 原样保留上游 `unavailable`；名录外实体明确返回 `rejected` + `use_instead=["read","read_series"]` + 「请改用通用 read / read_series」提示，`series=null / points=[]` 且不调用序列工具；名录为空时返回 `unavailable`（`in_directory=null`），不误拒也不假装有数据；
  - `captureVerticalReceipt` / `analyzeVerticalReceipt` 抓取并分析三垂类 6 个工具 schema、3 个 universe 结果、7 个序列探针、`list_entities` stock 名录，并把实测漂移/缺口写进 `discrepancies`。
- 新增 `server/routes/market-vertical-directories.js` + `server.js` 注册：只读（沿用全局会话门）
  - `GET /api/solution/marketing/verticals`（三垂类目录 + `four vs three` 漂移说明）
  - `GET /api/solution/marketing/verticals/:vertical/directory`（支持 region/segment/tier 过滤、`?format=text`、60s 缓存、`?refresh=1`；上游失败 503）
  - `GET /api/solution/marketing/verticals/:vertical/series?entity=<code>&code=<series>`（名录内 200；名录外 422 `rejected`；缺参 400；上游不可用 503/502，不伪造空结果）
- 新增 `scripts/probe-market-vertical-directories.mjs`：只读探针抓取 `tools/list`、三个 `*_universe`、七个序列探针、`list_entities({entity_type:"stock"})` 的带日期原始回执，写入 `openspec/changes/marketing-vertical-directories/receipts/2026-12-29-market-vertical-directories.json`。
- `scripts/test-marketing-stories.mjs`：新增 `us-mkt-vertical-directories.acc-mkt-vertical-1` / `acc-mkt-vertical-2` 两条场景判据，锚定 2026-12-29 带日期回执、漂移/缺口记录与归一化/拒绝行为。
- `test/market-vertical-directories.test.mjs`：22 条单测 + 真实 loopback HTTP 的 MCP 客户端与 HTTP 路由集成测试（目录归一化/花卉分组/空名录/口径核对/名单外拒绝/空名录不可判定/缓存/过滤/文本/400/422/503/401→503/带日期回执）。

## 实测发现（2026-12-29 回执，以实际返回为准）

1. **三个垂类工具在册，6 个工具 schema 齐备**：`restaurant_universe` / `flower_universe` / `hotel_universe` 与 `restaurant_series` / `hotel_series` / `flower_price_series` 均在 14 工具公开面中，`market-catalog.json:475` 写「四个垂类」与实际三垂类不符——记 `catalog_vertical_count_drift`，按三个算。
2. **公共面三垂类名录当前为空**：`restaurant_universe` 返回 `count=0 / entities=[]`、`flower_universe` 返回 `companies=[] commodities=[] countries=[]`、`hotel_universe` 返回 `count=0 / companies=[]` 且 `unavailable=[{reason:"宇宙为空"}]`；同期 `list_entities({entity_type:"stock"})` 仅有 10 只股票（600000/600036/600585/600900/601318/AAPL/AMZN/GOOGL/MSFT/NVDA）。记 `public_face_vertical_universe_empty`（gap）；不编造公司行、不拿这 10 只股票顶替名录。
3. **垂类序列实测是概念/品名级，不是公司票号级**：schema 实测 `restaurant_series` 取 `{code, source_used, entity_id}`、`hotel_series` 取 `{code, source_used, entity_id, start, end, limit}`、`flower_price_series` 取 `{entity_id, item, calibers, limit}`，均无 company/ticker 参数——记 `vertical_series_not_company_scoped`（annotation-drift）。7 个序列探针全部不可用/被拒：餐饮 `retail.cn.catering.monthly` / `price.cpi.us.food_away_from_home` 均 `unavailable: 该序列未注册或不可得`，酒店 `hotel.cn.star_rated.occupancy.all.quarterly` 为 `该概念不存在`，花卉 `dounan-red-rose-single` 为 `unknown_item`（提示先调 `flower_universe`）——记 `vertical_series_live_unavailable`（gap）。本次实现以名录成员资格为闸门再调用上游序列工具，不伪造序列点。
4. **花卉名录实际分三组**：`flower_universe` 返回 `companies / commodities / countries` 三组，而非只有上市公司；本模块只把 `companies` 当上市公司行（记 `flower_universe_three_groups`）。

## 证据边界

- `product-blueprints/marketing.yaml` 只做 `links.changes` 双侧登记（版本 8→9），故事 `status` 保持 `draft`，不手改 verified，也不改 acceptance 原文。
- 线上 `market-public` 网关探针从 `MARKET_PUBLIC_MCP_TOKEN` 或本机 `~/.facet/credentials.json` 读取 token，不把 token 写进回执；路由只从环境变量读取，未配置/401 返回 503。
- 目标行为（名录内返回公司行与序列、名录外明确拒绝并提示 `read / read_series`）由归一化/序列函数的 loopback 假上游回放与路由集成测试覆盖；线上公共面当前名录为空、序列概念不可用，如实记录为 gap，不伪造线上公司行或序列点。
- `market-catalog.json` 不改写「四个垂类」原句：漂移如实保留并在目录/回执分析/故事判据中按三个垂类计。