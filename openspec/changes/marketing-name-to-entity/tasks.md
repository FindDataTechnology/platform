# Tasks: marketing-name-to-entity

## 1. 实现与证据载体

- [x] 1.1 `lib/market-entity-resolve.js`：`resolveEntityName` 按 code / name_zh / name_en / anchor 精确优先、子串次之匹配公开名录，唯一命中返回实体 + 解析依据，歧义返回候选请用户选（不猜一个），无命中回「没有匹配实体」；`semanticSearchEntities` 调 `semantic_search_entities` 逐候选给命中理由，零命中回「没有匹配实体」不编造/不顶替；`resolveMarketEntity` 先查名录再语义兜底；`analyzeEntityResolveReceipt` 如实记录 `resolve_entity` 注解漂移与语义零命中
- [x] 1.2 `server/routes/market-entity-resolve.js` 匿名只读 `GET /api/marketing/public/entities/resolve|search`（目录缓存、`?format=text`、上游失败诚实 503），经 `registerMarketingDataCoverageRoutes` 既有挂载入口注册（不改 server.js/RBAC）
- [x] 1.3 `scripts/probe-market-entity-resolve.mjs` 只读探针抓取 2026-12-29 带日期回执写入 `openspec/changes/marketing-name-to-entity/receipts/2026-12-29-market-entity-resolve.json`（50 实体、工具 schema、探针、漂移）
- [x] 1.4 `scripts/test-marketing-stories.mjs` 新增 `acc-mkt-resolve-1` / `acc-mkt-resolve-2` 真跑判据；`test/market-entity-resolve.test.mjs` 覆盖纯函数 + loopback HTTP MCP 客户端 + 匿名路由；`product-blueprints/marketing.yaml` 登记 `links.changes`（version 10→11，status 保持 draft）与 `acceptance.yaml` / delta spec / 主规格 `openspec/specs/marketing-name-to-entity/spec.md`

## 2. 验证

- [x] 2.1 `node --test test/market-entity-resolve.test.mjs` 通过（含真实 loopback HTTP）
- [x] 2.2 `node scripts/test-marketing-stories.mjs --story us-mkt-name-to-entity --scenario acc-mkt-resolve-1` 与 `--scenario acc-mkt-resolve-2` 均 pass
- [x] 2.3 `node scripts/check-story-acceptance-decl.mjs marketing-name-to-entity`、`openspec validate marketing-name-to-entity --strict`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/marketing.yaml`、`git diff --check` 通过