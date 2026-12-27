---
stories:
  - us-zk-review-publish
---

# zhiku-knowledge 审核与对外发布两态证据：写入先审核、publish-public 显式打/撤

## Stories

- us-zk-review-publish

## Why

`us-zk-review-publish`（知识写入先审核、对外发布两态）是 draft 且没有挂任何 change / 载体 acceptance——蓝图无法把两条场景判据落到可复跑的证据上：

- 审核侧：fd-knowledge 的 `promote` 会把新页以未审核草稿放进审核队列，`review/accept` 由 human 升为 `human-reviewed` 并进入检索/可用集，`review/ignore` 写入 `via='ignore'` 引用台账让队列进入 7 天冷却；但平台宿主的存储端口 `db.js` 把非 `cite` 的 citation 一律压成 `'search'`，且 `knowledge_citations` 的 CHECK（v148 / PG 基线）只允许 `search|cite`，导致 ignore 事件落库即失真——被 ignore 的页不仅冷却失效（继续留在审核队列），也无法按 `via='ignore'` 查询。`scripts/test-zhiku-knowledge-stories.mjs` 第一次真跑就撞出该缺陷。
- 发布侧：对外公开投影（`POST/DELETE /api/knowledge/pages/:id/publish-public`、公网只读面 `/api/knowledge/public/*`）在 fd-knowledge REST 已存在，但壹座 `/knowledge` 面板与 `@platform/core` 客户端没有任何对外发布入口——管理者只能手工 curl，页面详情没有「对外公开 / 撤销对外」显式动作，也没有「已对外公开」状态可见。

## What Changes

1. 存储端口修复（`db.js` + `scripts/platform-pg-migrate.sql`）：
   - `recordKnowledgeCitations` 保留 `via='ignore'`（不再压成 `'search'`）；`listKnowledgeCitations({ via: 'ignore' })` 能读回 ignore 台账。
   - 新增 v160 迁移：仅当 `knowledge_citations` 的建表 SQL 尚不允许 `ignore` 时重建表（保留既有行与索引），CHECK 改为 `via IN ('search', 'cite', 'ignore')`；已迁移表幂等跳过。
   - PG 基线 `main.knowledge_citations` 的 CHECK 同步允许 `ignore`（幂等 DDL 约束下保持 `CREATE TABLE IF NOT EXISTS`）。
2. 面板显式入口（`packages/core/src/api/knowledge-api.ts` + `web/src/components/knowledge/KnowledgeWorkspace.tsx` + 5 语言 `common.json`）：
   - 客户端新增 `getKnowledgePublicHealth` / `listPublicKnowledgePages` / `publishKnowledgePagePublic` / `unpublishKnowledgePagePublic`。
   - `/knowledge` 页详情对自有页显示对外发布状态与动作：未公开时「对外公开」（未配置 `KNOWLEDGE_PUBLIC_DIR` 时禁用并说明），已公开时显示「已对外公开」徽标 + 「撤销对外」；打/撤都走 `ConfirmDialog` 显式确认，成功后刷新状态，失败 toast 报错。团队共享（`publish`）与对外公开（`publish-public`）保持两个独立状态，互不替代。
3. 测试与场景证据：
   - `scripts/test-zhiku-knowledge-stories.mjs`：真实宿主路由注册（`PLATFORM_KNOWLEDGE_INPROC=1` → `server/routes/knowledge.js` → fd-knowledge HTTP）在真实临时 bundle + SQLite + loopback HTTP 上跑 A1/A2；`--all` 串行跑两条。
   - `test/knowledge-review-ignore-ledger.test.mjs`：钉住 `via='ignore'` 落库/按 via 过滤，以及 v160 在旧表上重建保留数据、二次 apply 幂等。
   - `acceptance.yaml` 声明 A1/A2；`product-blueprints/zhiku-knowledge.yaml` 为 `us-zk-review-publish` 登记 `links.changes: [zhiku-review-publish-evidence]` 并追加 history v5（version 4→5，status 保持 draft，不手改 verified）。

## 判据口径

- `A1`：`POST /api/knowledge/promote` 产出未审核页 → 审核队列含该页、检索默认不命中；管理者 `POST /api/knowledge/review/accept/:id` 后 `trust=human-reviewed`、`verifiedBy=human:manager@example.com`、检索命中且进入 `min_trust=human-reviewed` feed、离开队列。另一页 `POST /api/knowledge/review/ignore/:id` 后 `via='ignore'` 台账生效：检索不命中、feed 不出现、审核队列不再出现，页面仍存在但保持 `unverified`。
- `A2`：创建内部页后匿名 `GET /api/knowledge/public/pages/:id` 404、公网列表不含 id；`POST /api/knowledge/pages/:id/publish-public` 后匿名读面 200 且投影不带 `sources`/`audience` 等内部字段，内部页正文/信任档不变；`DELETE .../publish-public` 后匿名读面立即 404、公网列表移除、内部页仍可读，再次 DELETE 返回 404。

## 非目标与证据边界

- 不改 `product-blueprints/*.yaml` 的故事正文与 draft 状态；不改历史归档；不把故事状态手改成 verified（由 Tide gate/verdict 按证据判定）。
- fd-knowledge 包（npm 0.1.8）自带的 `node:sqlite` 端口同样存在 `via` 归一化（`ignore` 被压成 `search`）问题，但包源码不在本仓；本仓修的是宿主 `db.js` 端口（平台进程内挂载默认使用的存储端口）。独立 fd-knowledge 服务部署需上游包同步修复。
- 现有 PG 数据库若已存在旧的 `knowledge_citations_via_check` 约束，基线 DDL 的 `CREATE TABLE IF NOT EXISTS` 不会改写既有约束；新库（含测试与重建库）生效，存量 PG 需随包/运维窗口补一次约束迁移。
