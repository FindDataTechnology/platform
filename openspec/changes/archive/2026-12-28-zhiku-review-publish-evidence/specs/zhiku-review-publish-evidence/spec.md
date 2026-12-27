# zhiku-review-publish-evidence Specification

## Purpose

锁定 `us-zk-review-publish` 故事的两条验收场景判据：待审知识页在审核队列中 accept 后进入可用集合、ignore 以 `via='ignore'` 引用台账进入冷却且不出现在检索（A1）；内部页在公网读面上的发布两态——未 `publish-public` 不可见、发布后匿名可读且不泄漏内部字段、DELETE 撤销后立即不可见且内部页保留（A2），作为 `zhiku-review-publish-evidence` 的声明与执行证据口径。

## ADDED Requirements

### Requirement: us-zk-review-publish 的验收以审核队列 accept/ignore、公网读面两态与宿主存储端口为证据源

zhiku-knowledge 蓝图的 `us-zk-review-publish` SHALL 以宿主真实路由注册（`PLATFORM_KNOWLEDGE_INPROC=1` → `server/routes/knowledge.js` → fd-knowledge HTTP）、`db.js` 的 `knowledge_citations` 端口/迁移、`@platform/core` 客户端与 `/knowledge` 面板显式入口为验收对象；待审页未审核即被检索命中、ignore 后仍在审核队列/检索出现、未 publish-public 即出现在公网读面、撤销后仍可见或内部页被误删时 MUST 具名报红。

#### Scenario: A1 待审页 accept 进入可用集合；ignore 的页不出现在检索

- **WHEN** 运行 `node scripts/test-zhiku-knowledge-stories.mjs --story us-zk-review-publish --scenario A1`
- **THEN** 退出 0：promote 产出的待审页出现在 `GET /api/knowledge/review/queue` 且检索默认不命中；管理者 `review/accept` 后 `trust=human-reviewed`、`verifiedBy=human:manager@example.com`，检索命中且进入 `min_trust=human-reviewed` feed，并离开审核队列；另一页 `review/ignore` 写入 `via='ignore'` 台账后检索不命中、feed 不出现、审核队列移除，页面仍可读且保持 `unverified`

#### Scenario: A2 内部页公网读面两态——未发布不可见、publish-public 后可见、DELETE 撤销后回不可见

- **WHEN** 运行 `node scripts/test-zhiku-knowledge-stories.mjs --story us-zk-review-publish --scenario A2`
- **THEN** 退出 0：新建内部页匿名 `GET /api/knowledge/public/pages/:id` 404 且公网列表不含它；`POST .../publish-public` 后匿名读面 200（投影不含 `sources`/`audience` 等内部字段，内部页正文与 trust 不变）；`DELETE .../publish-public` 后匿名读面立即 404、公网列表移除、内部页仍可读，再次 DELETE 返回 404

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs zhiku-review-publish-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/zhiku-knowledge.yaml` 的 `us-zk-review-publish` 的 `links.changes` 含 `zhiku-review-publish-evidence`，且 status 仍为 draft
