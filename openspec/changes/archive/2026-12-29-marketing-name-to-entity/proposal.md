---
stories:
  - us-mkt-name-to-entity
---

# marketing 把访客说的名字解析成实体（不必先知道实体代码）

## Stories

- us-mkt-name-to-entity

## Why

故事 `us-mkt-name-to-entity`（acc-mkt-resolve-1 / acc-mkt-resolve-2）要求访客只说「茅台」「深圳」这类名字、不给代码，也能解析到可查实体（code、中英文名称、实体类型 + 解析依据；歧义返回候选请用户选），以及用一句自然语言（「卖白酒的上市公司」）模糊找实体时返回带命中理由的候选、零命中明确回「没有匹配实体」。此前本仓只有 `market-annotations.json:17980-18087` 的注解文字，没有这两个工具的带日期回执，也没有可跑的名字→实体解析面。

本次落地：

- 新增 `lib/market-entity-resolve.js`：`resolveEntityName` 对 `list_entities` 名录做 code / name_zh / name_en / anchor 的精确优先、子串次之匹配，每个命中带 `basis`；单一命中返回实体（id / entity_type / code / name_en / name_zh）与依据，多命中返回 `ambiguous` + 候选列表请用户选（`entity=null`、`needs_user_choice=true`，不猜一个），无命中返回 `not_found` + 「没有匹配实体」且 `candidates=[]`（不编造实体行、不拿相近实体顶替）。`semanticSearchEntities` 调公开面唯一的模糊查找入口 `semantic_search_entities`，逐候选生成 `match_reason`；上游返回 0 条时明确回「没有匹配实体」。`resolveMarketEntity` 先查名录、无命中再走语义检索兜底。
- 新增 `server/routes/market-entity-resolve.js`：匿名只读 `GET /api/marketing/public/entities/resolve?name=...` 与 `GET /api/marketing/public/entities/search?q=...`（`?format=text` 返回文本回答；目录 5 分钟缓存；上游未授权/不可达返回诚实 503，不伪造「没有匹配实体」）。路由复用既有 `/api/marketing/public/*` 匿名入口，经 `registerMarketingDataCoverageRoutes`（server.js 已挂载）注册，不改 server.js / RBAC 宿主写路由表，避免与并行包冲突。
- 新增 `scripts/probe-market-entity-resolve.mjs`：只读探针抓取 `tools/list`、`semantic_search_entities`、`resolve_entity`、`list_entities` 的带日期原始回执，写入 `openspec/changes/marketing-name-to-entity/receipts/2026-12-29-market-entity-resolve.json`（50 个公开实体 + 工具 schema + 探针结果 + 漂移分析）。
- `scripts/test-marketing-stories.mjs`：新增 `us-mkt-name-to-entity.acc-mkt-resolve-1` / `acc-mkt-resolve-2` 两条场景判据，锚定 2026-12-29 带日期回执与解析器行为（解析依据 / 歧义候选 / 候选命中理由 / 零命中「没有匹配实体」）。
- `test/market-entity-resolve.test.mjs`：纯函数单测 + 真实 loopback HTTP 的 MCP 客户端与匿名路由集成测试（解析/歧义/零命中/候选理由/缓存/400/401→503/匿名前缀与 server.js 既有入口挂载）。

## 实测发现（2026-12-29 回执，以实际返回为准）

1. `resolve_entity` 实测 inputSchema 只有 `entity_type / entity_id / source / identifier` 四个参数，无 `name`/`query`：它实际是实体↔外部标识（anchors）映射（正向 `entity_type+entity_id+source → identifier`，反向 `source+identifier → match`），只给 `name` 调用被 pydantic 拒绝（`Unexpected keyword argument`）。注解称其为「把访客说的名字（「茅台」「深圳」）解析成实体」——与实测 schema 漂移，回执 `discrepancies` 明确记为 `resolve_entity_annotation_name_drift`，不隐藏。
2. `semantic_search_entities` 实测参数为 `query / entity_type / limit`，但 4 个查询（「卖白酒的上市公司」「茅台」「深圳」「liquor companies」）全部返回 `count=0, results=[]`（向量检索面当前无命中）——回执记为 `semantic_search_live_zero_hits`。
3. `list_entities` 实测 50 个实体：crypto 2（BTC/ETH，含名称与 yfinance anchor）/ fund 3 / index 4 / province 31（中文省名）/ stock 10（`name_zh` 是代码、无中文名）；city / country / region 等类型 `total_count=0`。实时名录里「茅台」「深圳」不存在，解析结果如实为 `not_found` +「没有匹配实体」，不伪造；真实存在的「比特币」「BTC-USD」「北京市」可直接解析到 `BTC` / `BTC`（anchor）/ `110000`。

## 证据边界

- `product-blueprints/marketing.yaml` 只做 `links.changes` 双侧登记（版本 10→11），故事 `status` 保持 `draft`，不手改 verified。
- 线上 `market-public` 网关需要 bearer token；探针从 `MARKET_PUBLIC_MCP_TOKEN` 或本机 `~/.facet/credentials.json` 读取，不把 token 写进回执；匿名路由只从环境变量读取，未配置/401 时返回 503。
- 语义候选的 `match_reason` 路径由回执结构 + 合成候选回放（loopback fake MCP）单测覆盖，因为线上向量检索当前零命中；不伪造线上候选回执。