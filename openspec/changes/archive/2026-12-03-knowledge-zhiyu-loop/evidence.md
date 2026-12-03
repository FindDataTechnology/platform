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

## 2026-12-02 — 房间席位知识读出与结论沉淀（tasks 2.1 / 2.2 / 3.x）

- `gateway/zhiyu/room-knowledge.js` 复用 `searchConcepts`（library MCP 同一检索面），把房间成员身份映射成 groups、把 profile 的 `library:` 集合映射成集合裁剪；访客 group=[]，越界/未绑定概念按不存在处理。
- `gateway/zhiyu/room-router.js` 增加可选 `knowledgeBlock` 缝（无注入时 prompt 字节不变），本回合实际命中的概念 id 去重、上限 10，写入 agent 消息行 `meta.knowledgeRefs`；无命中省略字段，不改模型正文。`gateway/zhiyu/index.js` 默认缝由 `ZHIYU_ROOM_KNOWLEDGE` 开关控制（默认关），失败降级为无块。
- `web/src/pages/ZhiyuRoomPage.tsx` 把 `knowledgeRefs` 渲染为可点开的 `/knowledge?page=...` 链接；五语新增 `zhiyu.room.knowledgeRefs`。
- `zhiyu-promote.js` + `gateway/zhiyu/index.js` 的 `POST /api/zhiyu/rooms/:id/messages/:seq/promote`：显式提升为 draft，来源 `zhiyu:<roomId>/<seq>`，无 verified 事件，按来源幂等；非成员 404 且不创建概念。`docs/knowledge-wiki.md` 记录来源格式与草稿待审口径。
- 验证：`node --test scripts/test-room-knowledge-scope.mjs scripts/test-room-knowledge-promotion.mjs` → 12/12 pass；连同 zhiyu-room-speech / billing / im-bridge / router 共 55/55 pass；`node scripts/design-lint.mjs --changed` no new violations；`node scripts/check-locales.js` 五语全绿；`openspec validate knowledge-zhiyu-loop --strict` → valid。
- 未做（明确证据）：2.3 的 e2e 点击落点只写了渲染链接的单元面，未跑浏览器 e2e；默认知识块在 gateway 进程需要 `ZHIYU_ROOM_KNOWLEDGE=1` 且该进程的 knowledge DB 可用，当前生产未开，不会自动改线上行为。

## 2026-12-02 — (b) 知识基线：不动召回数字的证据

- 复核 `docs/knowledge-baseline.md` v2/v3 与 `scripts/knowledge-eval.mjs:76-143`：52 题 recall@5 0.4423 / citation 0.4038 / structuralRecall 0；只有 5/52 的期望 id 距 top-3 命中一跳，2 题「可达但未命中」，保留槽位 slots=1 反而把 recall 降到 0.3846 且 structuralRecall 仍 0。
- `docs/knowledge-baseline.md:98-113`（v3）记录：给 242 个概念补了 193 条 related 边后，四个指标一个都没动；原因是 top-3 命中并非被连的 spec 页，116 个孤儿、195 个候选对需要人判。
- 结论：无本 change 内有符号的「措辞/链接覆盖」改动是该跑 eval 才能验的（本工作树没有 seed bundle；`knowledge/` 为空）。本轮**不改** ranking、槽位、向量或批量补边，不用构造的 2 题去追数字；按 proposal 的 bottleneck 判定，把 (b) 留作带 eval 证据的独立 content-curation 变更，不伪称 done。
