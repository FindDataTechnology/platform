---
stories: [us-facet-team-knowledge-surface]
---

## Stories

- us-facet-team-knowledge-surface

# knowledge-coverage-for-fleets — 知库接进每个舰队成员的回合上下文

## Why（2026-12-16 用户 goal「知库对智能体团队的覆盖」+ 实测盘点）

用户 goal：知库对智能体团队的覆盖。实测三段断链：

1. **知识库没有 MCP/网关面**：registry 38 个 server 中无 knowledge；
   `/knowledge/mcp` 的 200 是前端 SPA 兜底页。fleet 模板想引用也无从引用
   （37 个模板 0 个引用 knowledge）。
2. **knowledge_profile 覆盖 = 0**：live 2 个舰队（policy-watch / ticket-triage）
   的 `knowledge_profile` 全空、cell 默认未设（cell_settings 0 行）。
   而该 profile 的 collections 只认 `library:<id>` —— **library collections 为 0 个**
   （app.db collections 表 0 行），所以 `fleetDocDigest` 的"资料库命中"通道是空转。
3. **真正的内容在知识库（fd-knowledge），从未接进 fleetContext**：
   `/data/knowledge` 有 139 篇知识页（adr/notes/规范），平台进程内已有
   `fd-knowledge` 的 `createKnowledgeStore`（`server/routes/knowledge.js` 模块级单例），
   检索函数 `searchConcepts(query, {limit, groups})` 现成可用——但 `fleetDocDigest`
   只查 library collections，**知识页检索从未进入成员回合的【记忆与知识】段**。

结论：覆盖缺的不是容量，是**接线**。最短路径（零新基础设施）：
把 knowledge 页检索接进 `fleetDocDigest`——**查询词 = 舰队名 + 成员标题**
（实测：成员标题单独几乎零命中，1/91——标题是业务岗名「核对岗」而知识页是平台
ADR；舰队名「萬星机群运营团队」「识律营销团队」才带得出主题词）。命中 2–3 条带
`id/snippet` 的知识页进 fleetContext，与 memoryDigest/docDigest 同阶梯同预算。
**覆盖诚实性**：业务域舰队（酒店/餐饮）搜不到平台 ADR 是正确行为（不是故障）；
验收判据按「平台域舰队（facet/tide/marketing）必须命中 + 业务域允许 0 命中且不伪造」分档。

## What Changes

- **`server/routes/knowledge.js` 导出 store**（现为模块级单例，无导出）。
- **`server.js` 的 `fleetDocDigest` 增加知识页腿**：collection 腿保留（有 library
  命中时照旧）；新增 knowledge 页腿——`store.searchConcepts(memberTitle, {limit: 3})`，
  每条渲染 `- 【知库】<title>（<id>）：<snippet≤120>`。失败 = 段缺席
  （degrade open，与既有两条腿同姿态）。
- **`fleetKnowledgeProfile` 增加 `knowledge.enabled` 开关**（默认 true）：
  舰队可显式关闭知库腿（`{knowledge: {enabled: false}}`），归一化器
  （`server/knowledge-profile.js`）扩键须同步白名单。
- **知识页检索按岗可见（scope gate）**：成员 knowledge 段按 profile 的
  `knowledge.types`（可选，缺省全部 HOUSE_TYPES）过滤，避免把 ADR/内部决策
  灌进对外岗（如 marketing 发文岗）。

## 判据（每条都有负例）

1. **单测（fleetDocDigest 纯逻辑抽出后）**：命中/零命中/检索抛错三态；
   零命中→null（段缺席，不是空标题）；抛错→null 且有告警日志。负例：搜
   一个不存在的词必须返回 null 而不是伪造条目。
2. **真数据**：对 live 知识库（139 页）跑 `searchConcepts`——查「知识库」
   必须返回 ≥1 条命中且 id 形如 `<type>/<slug>`；查随机乱串必须 0 条。
   正负两侧都在真实数据上求值，不是 fixture。
3. **真回合**：起一个 fleet 成员回合（测试舰队），其 prompt 的
   【记忆与知识】段含 `【知库】` 行且条数 ≤3；同一回合把
   `knowledge.enabled=false` 后重跑，段内不得出现 `【知库】`。
4. **budget 不挤爆**：阶梯预算 1200（与 memory/doc 同一 clamp），知库腿的
   3 条 × ≤120 字在预算内；截断标记存在于超限时。

## 不做

- 不给知识库单独起 MCP pod/注册网关（用户 goal 是「覆盖」，进程内接线
  已足够；MCP 面另行 change，本次不扩基础设施）。
- 不动 library collections（0 个是事实；collection 腿原样保留，供未来资料库使用）。
- 不动 fd-memory 分区与 lane 的 memory scope（归 finddata-39 的
  tide-role-memory-scope；本 change 只碰 fleetContext 的 docDigest 腿）。
- 不在 37 个 fleet 模板里加 mcpServers 引用（网关无此 server；模板侧不动）。
