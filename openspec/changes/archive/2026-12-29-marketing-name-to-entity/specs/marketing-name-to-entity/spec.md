# Delta for marketing-name-to-entity

## Purpose

锁定 marketing 蓝图 `us-mkt-name-to-entity`（把访客说的名字解析成实体，不必先知道实体代码）两条验收场景的可执行判据：访客只给「茅台」「深圳」这类名称、不给代码时，解析到带 code、中英文名称与实体类型的实体并标明解析依据，重名或歧义返回候选请用户选、不猜一个（acc-mkt-resolve-1）；用一句自然语言（「卖白酒的上市公司」）模糊找实体时返回带命中理由的候选、零命中明确回「没有匹配实体」、不编造实体行也不拿相近实体顶替（acc-mkt-resolve-2）。证据以 2026-12-29 带日期的 `market-public` 只读探针回执（`resolve_entity` 注解与实测 schema 漂移、`semantic_search_entities` 线上零命中、公开名录 50 实体）、`lib/market-entity-resolve.js` 的纯函数与 loopback HTTP 单测、以及匿名只读路由为准。

## ADDED Requirements

### Requirement: 访客只给名称即可解析到实体并标明依据；歧义返回候选请用户选

`resolveEntityName` / `GET /api/marketing/public/entities/resolve?name=...` SHALL 在 `list_entities` 公开名录中按 code、name_zh、name_en、外部 anchor 标识做精确优先、子串次之的匹配：唯一命中返回实体 `{id, entity_type, code, name_en, name_zh, anchors}` 与 `basis`（解析依据）；多命中返回 `status="ambiguous"`、`entity=null`、`candidates`（每个候选带 code / 中英文名称 / 实体类型 / 命中依据）且 `needs_user_choice=true`，不得猜一个当唯一答案；无命中返回 `status="not_found"`、`entity=null`、`candidates=[]` 与「没有匹配实体」，不得编造实体行或拿相近实体顶替。

#### Scenario: acc-mkt-resolve-1

- **WHEN** 访客只说「茅台」「深圳」这类名字、不给代码，要求解析成实体（或读 2026-12-29 带日期回执构建的名录）
- **THEN** 唯一命中返回 code / 中英文名称 / 实体类型并标明解析依据；重名或歧义（如「深圳」同时命中 city 440300 与 stock 000032）返回候选列表请用户选择，不猜一个；带日期回执里的真实名录中「比特币」解析到 crypto BTC（Bitcoin / 比特币），不存在的「茅台」「深圳」如实返回「没有匹配实体」

### Requirement: 自然语言找实体返回带命中理由的候选；零命中明确回「没有匹配实体」

`semanticSearchEntities` / `GET /api/marketing/public/entities/search?q=...` SHALL 调 `semantic_search_entities`，对每个候选给出 `match_reason` 并在文本回答中逐个说明命中理由；上游返回 0 条时 SHALL 返回 `status="not_found"`、`candidates=[]` 与明确的「没有匹配实体」，不得编造实体行，也不得拿相近实体顶替。

#### Scenario: acc-mkt-resolve-2

- **WHEN** 用一句自然语言描述要找的实体（如「卖白酒的上市公司」）但没有精确命中
- **THEN** 返回候选实体列表并逐个说明命中理由（如语义相似度 score / 名称含查询词）；一条都没有时明确回「没有匹配实体」、候选为空且不出现任何被顶替的相近实体；2026-12-29 带日期回执记录线上 4 个查询当前均 `count=0, results=[]`

### Requirement: 上游不可用时诚实失败，不伪造空结果

当 `market-public` 上游未授权、不可达或未配置 `MARKET_PUBLIC_MCP_TOKEN` 时，路由 SHALL 返回 503 `{available:false, error:"market-entity-resolve unavailable" | "market-entity-search unavailable", code}`，不把上游失败说成「没有匹配实体」。

#### Scenario: upstream-unavailable-honest-503

- **WHEN** `market-public` 上游返回 401/403 或不可达（或未配置 token）
- **THEN** 两个路由返回 HTTP 503、`available=false` 与明确的上游错误码（如 `MCP_UNAUTHORIZED`），不返回 `not_found` /「没有匹配实体」，不伪造实体行

### Requirement: 故事场景判据以可复跑探针与单测为证据，不手改故事状态

`us-mkt-name-to-entity` 的两条场景判据 SHALL 由 `node scripts/test-marketing-stories.mjs --story us-mkt-name-to-entity --scenario <id>` 产出真实读数，并与 `acceptance.yaml` 的 `command-succeeds` 声明对应；直接相关的单测（`test/market-entity-resolve.test.mjs`，含真实 loopback HTTP 的 MCP 客户端与匿名路由集成）MUST 保持通过。探针回执 MUST 带日期并如实记录 `resolve_entity` 实测 schema 无 name 参数（注解漂移）、`semantic_search_entities` 线上 4 查询零命中（gap）以及公开名录中「茅台」「深圳」缺失（gap），不得把模拟候选表述为线上真实回执；故事 `status` MUST 保持 `draft`，不得手改 `verified`（由 Tide gate/verdict 判定）。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs marketing-name-to-entity` 并检视 `product-blueprints/marketing.yaml`
- **THEN** 2 条 dotted 场景声明 valid；`us-mkt-name-to-entity` 的 `links.changes` 含 `marketing-name-to-entity`；故事 `status` 仍为 `draft`（不手改 `verified`）
