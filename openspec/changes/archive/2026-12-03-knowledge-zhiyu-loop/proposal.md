# Proposal

## Why

知识库和智语各自已经做到可用，但彼此不通，且一个最基础的能力缺失：

- 检索只服务 agent：`searchConcepts` / `search_library` 只挂在 MCP（`documents-search.js:187`），REST 没有搜索路由、`/knowledge` 页面没有搜索框——人要查一条概念只能去聊天里问 agent。
- 知识库自评基线（`docs/knowledge-baseline.md`）52 题 recall@5 = 0.4423、citation = 0.4038、`structuralRecall = 0`，全部命中为 `unverified`；`knowledge_vectors` 表建了却无写入方。瓶颈在措辞/链接覆盖，不在向量。
- 智语房间的 agent 席位不带知识库工具；房间里的拍板结论、报数摘要没有回到知识库的路径。roadmap §5a 想通的「团队/记忆 ↔ 智语」目前只通了记忆与团队订阅那一半。
- 两条已承诺的「如实」在代码里断线：账号绑定 bot 的投递失败 POST 打到不存在的房间路由（`server/zhiyu-im-bridge.js:407` 对 `gateway/zhiyu/im-bridge.js:159`），结算失败除 `NO_BILLING_KEY` 外只有 console warn（`gateway/zhiyu/room-router.js:418-456`）。

现在做，是因为两边的表面工程都已收口（12-01/12-02 的知识库 authoring/ACL/公开面、智语按角色重排/对话视图/拆 monolith/AG-UI 审批），接缝稳定，不必在重排中的页面上动刀。

## What Changes

- 新增房间席位对知识库的按需检索：复用现有 library MCP 与成员集合绑定，按房间受众裁剪可见概念；回答携带可点开的 concept 出处，不改写 agent 正文。
- 新增面向人的知识搜索：`GET /api/knowledge/search` 包装既有 `searchConcepts`（保留 trust/stale/deprecated 提示与受众过滤），在 `KnowledgeWorkspace` 顶部给一个搜索结果面板。不新建索引、不引入向量档。
- 新增一次显式人工动作：把房间的一条拍板结论/报数摘要升为 `draft` 概念，provenance 记 `zhiyu:<roomId>/<seq>` 与参与者，按来源幂等；不自动写入。
- 修两条诊断断线：账号绑定 bot 的投递失败事件落到它当次解析出的房间；所有结算失败都在房间事件流留下带 code 的行，展示/样机房的「预期未计费」口径不变。
- 不改动计费顺序、不并行化席位、不改现有工具名与事件契约。无 breaking change。

## Capabilities

### New Capabilities

- `room-knowledge-bridge`: 智语房间与知识库的双向接缝——席位按受众检索概念并回带出处，房间结论经显式动作升为草稿概念。

### Modified Capabilities

- `knowledge-wiki`: 新增人直接检索概念的读面；结果继续遵守信任档/过期/替代页为提示而非权限的约定。
- `zhiyu-room`: 结算失败（不只缺计费键）必须在房间事件流如实留痕，且不改变展示模式的既有豁免边界。
- `zhiyu-im-bridge`: 账号绑定 bot 的投递失败事件必须可达当次会话所在房间，同因收敛与文案纪律不变。

## Impact

- 代码：`server/routes/knowledge.js`、`web/src/components/knowledge/KnowledgeWorkspace.tsx`、`server/library-mcp.js` 的调用面、`dsh-profile.js` 的 library 成员绑定、`gateway/zhiyu/index.js` / `room-router.js` / `im-bridge.js`、`server/zhiyu-im-bridge.js`。
- API：新增 `GET /api/knowledge/search` 与一条房间结论提升动作；不删除或改形既有路由。
- 数据：只通过既有 Markdown bundle 写 concept；不改 SQLite schema（`knowledge_vectors` 继续闲置）。
- 测试：新增知识搜索、受众裁剪、出处回显、幂等提升、账号 bot 投递失败、非缺键结算失败各一条断言；现有 46 条 zhiyu 脚本与知识库脚本不得回归。
- 部署：单进程网关是当前契约（进程内 activeRuns/限流/去重态），本变更不引入分布式协调依赖。
