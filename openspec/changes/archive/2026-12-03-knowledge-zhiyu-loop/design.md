# Design

## Context

知识库有两套读面共用一份 bundle：`documents-search.js` 把文档 chunk 与 OKF 概念用 RRF 合并，MCP `search_library` 是 agent 的唯一入口；`knowledge-store.js::searchConcepts` 已实现受众过滤、deprecated 解析、stale/trust 提示与一跳扩展（默认关闭）。`dsh-profile.js` 已能把 library 条目按成员集合改写（`applyMemberOverrides` 的 `library:` 前缀），`knowledge-sharing-acl` 已定义 audience 与 groups 的判定。

智语房间的席位调用各自部署/团队的 agent 端点；`gateway/zhiyu/room-router.js` 已有 memoryBlock 缝（2.5s degrade-open）、回合事件行、seq 游标和结算留痕，`gateway/zhiyu/index.js` 已有决策/审批两条写路径与 SSE/轮询共用的 `readWindow` 可见性门。网关的 activeRuns、限流桶、IM 去重在进程内——单副本是当前部署契约。

## Goals / Non-Goals

**Goals:**

- 让房间席位在回合中按需取到**其受众可见**的概念，出处能被读者点开核对。
- 让人在 `/knowledge` 直接检索概念，看到的字段与 agent 得到的同形。
- 让房间结论能够以显式人工动作成为带 provenance 的草稿，不绕过审核队列。
- 让已经承诺的失败留痕（投递失败、结算失败）在账号绑定与非缺键路径上同样可达。

**Non-Goals:**

- 不新建 MCP server、不改工具名、不改 `mcp__library__*` 的事件形状。
- 不引入向量档、不做 rerank/查询改写；基线证明瓶颈不在那里。
- 不把 agent 回合自动写入知识库；不自动给概念人审标记。
- 不改计费顺序、不并行席位、不做多副本协调、不重排房间页面布局。

## Decisions

**D1 — 房间席位取知识：复用 library MCP + 现有受众门，不新造工具。**
席位仍调 `mcp__library__search_library` / `read_page`。房间配置项只决定该席位可挂哪些集合/受众；服务端铸造 profile 时沿用 `applyMemberOverrides` 的集合裁剪，并把调用者的 groups 传给 `searchConcepts`。访客席位只能读共享 bundle 中 audience 允许的概念；私有概念对访客按不存在处理。
*备选*：给房间另写一个 `knowledge_search` 工具——会复制权限逻辑并制造第二套检索语义，否决。
*备选*：把概念正文整体塞进回合上下文——违反既有「按需检索」契约且放大 token，否决。

**D2 — 出处回显：在回合事件 meta 上带 concept 引用，不改写模型正文。**
library 工具命中已返回 concept id；桥接层把本回合实际用过的 id 去重后写到 agent 消息行的 `meta.knowledgeRefs`，房间渲染成可点的 concept 链接。没有命中就不带字段（与 semantic rung 关闭态同样的「无信息即省略」纪律）。
*备选*：在流式文本里插入 `[1]` 脚注并事后替换——会与 Markdown/代码块冲突，且破坏现有 tool 事件链，否决。

**D3 — 人的搜索面：一条 REST 包装既有函数，不新建索引。**
`GET /api/knowledge/search?q=...` 直接调 `searchConcepts`，响应字段与 MCP concept hit 一致（含 `trust`/`stale`/`supersededBy`/`scope`），受众过滤由调用者 groups 决定。KnowledgeWorkspace 用同一份结果渲染列表，点击进现有编辑器。
*备选*：前端直接读 bundle 文件——绕过受众与信任计算，否决。
*备选*：接 `/api/library/search` 全文路由——会把文档 chunk 语义混进概念搜索，否决。

**D4 — 房间结论提升：镜像 memory-knowledge-promotion 的形状。**
一次显式动作（房间事件上的「沉淀为知识」）把指定事件行的正文写成 `status: draft` 概念，`generated.by = agent:zhiyu-promotion/1`，无 `verified` 事件；`sources[].resource = zhiyu:<roomId>/<seq>`，正文注明房间与参与者。同一来源重复提升返回既有 id；正文变化时原地更新并刷新 `generated.at`，无变化时文件字节不变。来源不可读时报错且不写文件。
*备选*：回合结束自动提升——会产生未经人看的草稿洪水，否决。

**D5 — 两条断线按既有契约的最小补丁修。**
投递失败：复用 IM 桥在同一次入站已经解析出的 `activeRoomFor` roomId 发事件，账号绑定与绑房路径同形；无解析房间时如实记「无归属房间」而不是 404 后静默。结算失败：在 `settleTurn` 的 catch 里统一落一条带 `code` 的 `settle_failed` 事件，`NO_BILLING_KEY` 继续沿用既有展示模式/配置缺口口径，其他 code 只作如实记录，不改变预算与熔断。
*备选*：为账号 bot 增加房屋路由——把每个群固化成房间，违背团队号的按需开房语义，否决。

## Risks / Trade-offs

- **受众裁剪漏判导致跨房可见** → 在 `searchConcepts` 的 groups 参数处做唯一收口，并用 guest + team + private 三种概念各一条断言；不依赖前端隐藏。
- **出处引用放大房间事件** → 只在 agent 消息行 meta 带去重后的 id，单回合上限 10；没有命中就省略字段。
- **提升动作写出重复草稿** → 以 `zhiyu:<roomId>/<seq>` 为稳定来源 id 做幂等，重复动作校验返回同一 concept。
- **结算事件误报为欠费** → `NO_BILLING_KEY` 与其余 code 分开判定，展示模式豁免范围保持原样；用现有结算脚本回归。
- **多副本下进程内 activeRuns/限流态分叉** → 本设计不解决；在 DEPLOY 文档标注单副本契约，若将来多副本另立变更。

## Migration Plan

1. 先合入不触及现有事件形状的 REST 搜索与两条诊断修复，各带单测；可独立回滚。
2. 再接席位知识工具与出处 meta，先在一个自建房间用真身份跑一回合，确认 guest 只看到 audience 允许的页面。
3. 最后开放房间结论提升动作；旧房间无该事件则完全无变化。
4. 回滚：逐项回退代码即可，bundle 里的草稿概念保留为普通 draft，不影响索引与检索；无 schema 变更、无数据迁移。

## Open Questions

无。出处在房间流中的具体视觉位置属于实现细节，不改行为契约。
