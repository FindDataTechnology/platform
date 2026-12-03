# Proposal

## Why

蓝图把知识当作团队共享的资产（L4「teams 之间共享信息」）。但舰队成员的 turn 上下文里，**知识页从未被注入**：

- `server/fleet-context.js:596-620` 组装三类来源：`memoryDigest`（永忆）、`docDigest`（资料库**文档**命中）、`knowledgeProfile`（边界画像）。
- `server.js:2949` 的 `ctx.fleetDocDigest` 只调 `searchLibrary(q, {collectionId})`——它检索的是**文档**，不是知识页。
- 知识页的检索函数 `searchConcepts(query, { groups })` 在 `fd-knowledge/src/core/knowledge-store.js:649` 已存在，但没有任何舰队上下文路径调用它。

后果：团队知识（包括 L 刚接通的「团队记忆→团队知识」晋升产物）只有当 agent 主动调知识 MCP 工具时才可见；按节奏自动跑的岗位（巡检/报数/核对）默认拿不到本队知识。这让「知识是组织的能力」在自动执行链上落空。

## What Changes

- **舰队上下文增加一个知识页 digest 段**：为成员组装上下文时，按成员的团队知识空间（project/collections/groups）检索知识页，取少量命中（标题 + 简短摘录 + 引用标识）加入上下文，与 memory/doc 段并列。
- **严格预算与降级**：命中数上限（如 3-5 条）、字符预算与既有 memory/doc 段同级；检索失败/无命中 = 该段缺席，MUST NOT 让 turn 失败，MUST NOT 渲染空块。
- **边界与授权**：检索 MUST 遵守成员的知识边界（project/collections）与知识 audience/groups；MUST NOT 跨团队、MUST NOT 因注入而扩大可见范围。
- **可观测**：上下文段落注明来源与命中数（供排障），不把「没注入」伪装成「没有知识」。
- **不改**：文档 digest 的既有行为、memory digest、知识页的检索排序与信任档。

## Capabilities

### New Capabilities

- `fleet-knowledge-digest`：舰队成员的自动 turn 上下文 SHALL 包含其团队知识空间的少量知识页命中；预算受限、边界受限、失败降级为缺席；无命中不渲染空块。

### Modified Capabilities

（无。）

## Impact

- **paas**：`server.js` 新增 `fleetKnowledgeDigest` provider（复用 `knowledge.searchConcepts`）；`server/fleet-context.js` 在 memory/doc 段旁并行组装该段；上下文预算与标签。
- **fd-knowledge**：搜索 API 已存在；若需要按 project/space 过滤，补一个可选参数（不改默认行为）。
- **测试**：有命中时出现知识段且带引用；无命中无空块；跨团队页不出现；检索失败不影响 turn。
- 无数据迁移。

## Assumptions

- 成员的知识边界由 `scope-team-knowledge-boundary` 提供的空间/画像决定；该变更未落地前，先用现有 knowledge profile 的 collections 与默认空间，行为不扩大。
- 注入的是「少量高相关命中」，不是全量知识；避免上下文膨胀与成本失控。
