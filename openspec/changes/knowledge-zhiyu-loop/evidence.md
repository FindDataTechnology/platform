# Evidence — knowledge-zhiyu-loop

## 2026-12-02 — 两种失败留痕断线（tasks 4.1 / 4.2）

- 根因（投递）：`server/zhiyu-im-bridge.js:420` 原用 `bot.zhiRoomId` 拼投递失败事件 URL；账号绑定 bot 的房间是入站时动态解析的 `activeRoomFor`（`server/zhiyu-im-bridge.js:124`），其 `zhiRoomId` 为 null，故 POST 打到 `/rooms/null|undefined/delivery-failed` → 网关 404 → 只剩一句 warn，房间永不现身。修为 `roomId`（入站/房间两条路径共用）；无房间时在 `server/zhiyu-im-bridge.js:310` 留结构化「无归属房间」日志，不再打假路由。
- 根因（结算）：`gateway/zhiyu/room-router.js:452` 原对 `NO_BILLING_KEY` 以外错误只 `console.warn`，房间无留痕。现落 `meta.event=settle_failed`、`meta.code`（无 code 时 `SETTLE_FAILED`）、`seq`/`minutes` 的 shared event 行，不改 `NO_BILLING_KEY` 既有展示模式/配置缺口口径、预算与回答。
- 验证：`node --test scripts/test-zhiyu-im-bridge.mjs scripts/test-zhiyu-billing.mjs` → 26 tests / 26 pass / 0 fail。新增用例：
  - `4.1 account-bound bot surfaces delivery failure in the room its inbound resolved`：账号 bot 三次失败后仅一条 POST，URL 为 `/api/zhiyu/im-bridge/rooms/zy_acct_1/delivery-failed`，body.seq=1，无占位 id。
  - `4.1 no-room account bot logs 无归属房间 instead of POSTing to a fake room`：零 POST，日志含 `zhiyu-im-bridge.delivery-no-room` 与「无归属房间」。
  - `7.4 non-NO_BILLING_KEY settle failure is recorded in the room, answer survives`：`settle_failed` code=`SETTLE_UPSTREAM_500`，回答仍在，无 `settle_unbilled` 误标，日预算计数=1。
- 现有网关路由用例 `5.x-b delivery-failed` 证明该 URL 是真路由且落 shared `im_delivery_failed` 行；同因收敛用例 `5.x-c` 仍绿。

## 2026-12-02 — 人可直接检索概念（tasks 1.1 / 1.2）

- `server/routes/knowledge.js` 新增 `GET /api/knowledge/search`：直接调 `knowledge.searchConcepts(q, { limit, groups })`，并用 `getConcept(id, { groups })` 再过滤一次 own-bundle 命中（searchConcepts 的 groups 只作用于 shared 命中，REST 边界必须保证越界概念按不存在处理）。
- `packages/core/src/api/knowledge-api.ts` 新增 `searchKnowledgePages` / `KnowledgeSearchHit`；`web/src/components/knowledge/KnowledgeWorkspace.tsx` 顶部新增独立搜索框与结果面板（`knowledge-concept-query-input` / `knowledge-concept-search` / `knowledge-concept-results` / `knowledge-concept-hit`），点击结果走既有 `open(id)` 进编辑器，未审/过期/替代/团队标记按提示渲染，不改模型正文、不新建索引。
- 验证：`node --test scripts/test-knowledge-search.mjs scripts/test-knowledge-sharing-acl.mjs scripts/test-knowledge-store.mjs scripts/test-knowledge-mcp.mjs scripts/test-knowledge-publication.mjs` → 34/34 pass；新脚本 4 例覆盖命中同形字段、废弃解析到替代页、未审不隐藏、越界不可见与空查询 no-op。
- 五语 `node scripts/check-locales.js` 全绿（4969 keys/语）；`node scripts/design-lint.mjs --changed`：no new violations；`npm run typecheck` 仍有仓库既存缺失依赖/核心 store 报错，但输出中无本次改动文件错误（e2e 构建交 CI）。
- e2e：`e2e/library-page.spec.js` 新增 `concept search finds a page and clicking the hit opens it`，使用新 testid（旧 `doc-query-input`/`col-query-input` 仍断言为 0）；本地不跑全量 e2e，交 CI。
