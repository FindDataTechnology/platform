# Tasks — facet-collab-memory

> 机器可读计划见 `tasks.yaml`。本轮无 token 不开波次，由 MainAgent 走 Tide 特殊流程自实现自验。

## 1. 长期记忆核心、PG 存储与适配器

- [x] 1.1 实现 `lib/collab-memory.js`：`collab-memory/1` digest 归一与 metadata provenance、内容 hash、稳定引用、写回 payload、排序/引用/检索 descriptor
- [x] 1.2 实现 `lib/collab-memory-store.js`：共享 5432 facet 库三表 `collab_memory_jobs/entries/retrievals`、租户隔离 SQL、幂等 job、事务成功结算、失败记录、审计、stats；缺 PG 抛 `COLLAB_MEMORY_PG_REQUIRED`
- [x] 1.3 实现 `lib/collab-memory-adapters.js`（fd-memory MCP 适配器默认 steward 岗位令牌 + 本地 PG 文档库适配器 + 健康探测）与 `lib/collab-memory-service.js`（writeback/retry/retrieve 编排、失败可重试、supersede-not-delete、冲突拒收）

## 2. HTTP / CLI / 消费面

- [x] 2.1 新增 `facet/collab-memory-routes.js`、`facet/cli/collab-memory-commands.mjs`，挂载 `facet/index.js` 与 `facet collab-memory` CLI
- [x] 2.2 `lib/work-narrative-context.js` 与 `facet/narrative-routes.js`：context pack 合并记忆/知识引用、Markdown 新段、显式 degraded/unavailable、检索审计且不漂移内容寻址 pack（`?memory=0` 可关）
- [x] 2.3 `/work-narratives` 看板：长期记忆与知识引用面板（状态/来源健康/引用 provenance/审计）、摘要回写按钮与幂等/失败提示

## 3. 测试、文档与收口

- [x] 3.1 新增 `test/collab-memory-core.test.mjs`、`test/collab-memory-pg.test.mjs`（真实 PG）、`test/collab-memory-consumers.test.mjs`、`facet/collab-memory-routes.test.mjs` 并回归叙事/profile/attention/context 测试
- [x] 3.2 更新 `product-blueprints/long-term-collaboration.yaml`（story 挂 change、version 6）、`docs/work-narrative.md` P5、`docs/long-term-collaboration-metrics.md/.yaml`、`openspec/specs/collab-memory` 与 work-narrative spec
- [x] 3.3 同步运行树、重启 broker、真实 PG + fd-memory 写回/重试/检索/租户隔离/context/看板验证与截图，归档并写 `tide.changes`、推送 `gitee main`

## 4. 真实运行面证据

- 运行树 `/Users/chengsishi/finddata/paas-tide-local-wt` 已同步 O6 文件（新增 memory 核心/存储/适配器/服务/路由/CLI/steward-memory-bridge，最小插入 `facet/index.js` 与 `facet/cli/facet.js`，复制 `lib/work-narrative-context.js`、`facet/narrative-routes.js`、`work-narratives.html` 到 public 与 dist）；`launchctl kickstart -k gui/501/cloud.finddata.facet-broker` 后健康 `{"ok":true,"service":"facet"}`。
- 真实 PG + 真实 fd-memory（steward 岗位令牌，49375 MCP）写回：`POST /api/collab/memory/writeback {narrativeId:"change:facet-collab-profiles"}` → HTTP 200 `status=succeeded`，memory 回执 `steward/notes/ec829f22.md`、knowledge 回执 `knowledge:collab:default:dig:2f4ca03de8e58aef`；随后同叙事新 digest（`dig:9f07e6b101d6aa54`）成功，旧 `dig:2f4...` 在 `collab_memory_entries` 标 `superseded` 且 `superseded_by_digest_id=dig:9f07...`，旧行保留（旧 fd-memory 页未删除）。真实 fd-memory `memory_query` 复核：旧页 `steward/notes/ec829f22.md`（dig:2f4...，supersedes:[]）仍存在，新页 `steward/notes/e3e587c5.md`（dig:9f07...）metadata 含 `source/digestId/narrativeId/tenant/as_of/kind/eventIds/standardVersions/localRef` 且 `supersedes:["dig:2f4ca03de8e58aef"]`。
- digestId 幂等：`POST /api/work-narratives/change:facet-collab-attention/digest` 生成 `dig:abc41f03707df321`，用同一 digest 对象连续 POST writeback 两次：首次两 target 成功，第二次两 target 均 `duplicate:true`，`collab_memory_jobs.attempts` 保持 1（未重复调用适配器），fd-memory 对应页 `steward/notes/97e42f01.md` 仅一条（metadata localRef=memory:collab:default:dig:abc41f03707df321）。
- 同 digestId 冲突拒收：对 `dig:2f4ca03de8e58aef` 提交不同标题/正文 → HTTP 200 `status=failed, retriable=false`，两 target 均 `status=conflict, error=COLLAB_MEMORY_DIGEST_CONFLICT`，未调用适配器、未新增 job/覆盖 active；`collab_memory_entries` active 仍为 `dig:9f07...`。（`COLLAB_MEMORY_DIGEST_CONFLICT` 若作为顶层错误抛出时路由映射 409，已由路由单测覆盖。）
- 适配器失败与重试：隔离租户 `o6-retry-verify` 用 `FACET_COLLAB_MEMORY_URL=http://127.0.0.1:1 node facet/cli/facet.js collab-memory writeback --digest-file ... --targets memory,knowledge --url postgres://.../facet` → `status=partial, retriable=true`，knowledge succeeded/attempts=1，memory failed/attempts=1 且 `last_error=COLLAB_MEMORY_ADAPTER_FAILED: fd-memory memory_write_page 失败：fetch failed`，无 memory active entry；再 POST `/api/collab/memory/retry {tenantId:"o6-retry-verify",digestId:"dig:o6-retry-verify-20261226",targets:"memory"}` → HTTP 200 `status=succeeded`，memory attempts=2 成功回执 `steward/notes/ca96d71e.md`，两 target active（retry 只补失败 target）。
- 真实 degraded 检索（CLI，坏 fd-memory URL + 真实 PG）：`collab-memory search --q "交互 profile" --narrative-id change:facet-collab-profiles` → `descriptor.status=degraded, degraded=true, available=true, reason=memory-unreachable, sources.memory={status:unavailable,reason:memory-unreachable}, sources.knowledge=ok`，仍返回本租户已索引引用 2 条且 `audited=true`；`unavailable`（两源都不可用且无引用）由 core/PG/消费面测试覆盖并在 descriptor 中显式 `available=false/citations=[]`。
- 跨租户隔离：租户 `o6-alpha` 写 knowledge-only digest `dig:o6-alpha-isolation`（含标记文本 AlphaSecretO6）；`GET /api/collab/memory/search?tenantId=o6-alpha&narrativeId=change:facet-collab-profiles&q=隔离验证` → total=1、1 条 knowledge 引用、不回显正文标记；同查询 `tenantId=o6-beta` → total=0、`citations:[]`，响应不含 `AlphaSecretO6`/`o6-alpha`/`o6-alpha` ref；`/retrievals` 两租户各自只见自己审计（beta 2 条全为 o6-beta，alpha 2 条全为 o6-alpha）。本地 owner 为平台管理员可跨租户验证隔离；非管理员跨租户 403 `COLLAB_MEMORY_CROSS_TENANT` 与匿名 401/缺 PG 503 由路由测试覆盖。
- 检索审计与指标：真实 HTTP `search` 返回 `audit:{retrievalId,audited:true}`，`/api/collab/memory/retrievals?tenantId=o6-alpha` 可查到对应 query/status/refs；默认租户 `GET /api/collab/memory/stats` → `entries:{total:6,active:4,superseded:2,memory:3,knowledge:3}`, `jobs:{total:6,succeeded:6,failed:0,pending:0}`, `retrievals:{total:7,ok:6,degraded:1,unavailable:0}`；CLI `collab-memory stats/list/retrievals` 与 HTTP 数值一致。
- Context pack：`GET /api/work-narratives/change:facet-collab-profiles/context?profileId=ops-concise` → `memoryRetrieval.status=ok, sources={memory:ok,knowledge:ok}, counts={memory:0,knowledge:2,total:2}`，与裁剪后 `citations.memory=0, citations.knowledge=2` 一致（修复：trim 后同步 `memoryRetrieval.counts/refs`，新增回归断言）；连续两次请求 pack JSON 与 Markdown 字节一致、version 同为 `ctxv:ec6e340c1584b21b`，`memoryAudit.retrievalId` 不同且不在 pack 内；`?memory=0` → 无 `memoryRetrieval`/`memoryAudit`、citations 为空。
- 看板真实截图（1440×1900，headless Chrome）：
  - `/Users/chengsishi/Doubao/chats/2026-12-25/new-chat-130/work-narratives-memory-panel.png`：`/work-narratives?profileId=ops-concise&narrative=change:facet-collab-profiles`，摘要块显示「回写记忆/文档库」按钮，右侧「长期记忆与知识引用」面板显示 `正常 · 引用 4 已审计 · retr:...`、`memory: ok · knowledge: ok`、knowledge/memory 引用与 `digestId/as_of/来源/event refs`；左侧为 ops-concise@v2 profile。
  - `/Users/chengsishi/Doubao/chats/2026-12-25/new-chat-130/work-narratives-memory-ok.png`：同页无 digest 时的面板正常态截图。
- 回归与校验：`TIDE_ALLOW_PG_IN_TESTS=1 TIDE_PG_HOST=127.0.0.1 TIDE_PG_PORT=5432 TIDE_PG_USER=chengsishi TIDE_PG_DATABASE=facet node --test test/collab-memory-core.test.mjs test/collab-memory-pg.test.mjs test/collab-memory-consumers.test.mjs facet/collab-memory-routes.test.mjs facet/work-narrative-routes.test.mjs test/work-narrative-context.test.mjs facet/collab-profiles-routes.test.mjs facet/collab-attention-routes.test.mjs facet/collab-standards-routes.test.mjs` 全绿（35 项）；`npx biome check` 本次相关文件 0 error；`node scripts/check-product-blueprint.mjs product-blueprints/long-term-collaboration.yaml --strict` 通过（version 6）；`openspec validate facet-collab-memory --strict` 通过。
