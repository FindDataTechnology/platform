# knowledge-coverage-for-fleets Specification

## Purpose
TBD - created by archiving change knowledge-coverage-for-fleets. Update Purpose after archive.

## Requirements

### Requirement: 成员回合上下文的知库腿

`fleetDocDigest`（server.js）SHALL 在既有的 library-collection 腿之外，检索平台内嵌知识库（fd-knowledge store，`server/routes/knowledge.js` 模块级单例）并把命中渲染进 fleetContext 的【记忆与知识】段。命中查询词 = 成员标题（memberTitle），上限 3 条，每条形如 `- 【知库】<title>（<id>）：<snippet≤120>`。

#### Scenario: 命中进段

- **WHEN** 成员标题与知识库中至少一页相关，且 knowledge profile 未关闭该腿
- **THEN** 【记忆与知识】段含 ≥1 条 `【知库】` 行，条数 ≤3，id 可在 `/api/knowledge/pages` 找到

#### Scenario: 零命中断言缺席

- **WHEN** 成员标题与任何知识页都无关（检索 0 命中）
- **THEN** 段内无 `【知库】` 行（不是空标题行），其余腿不受影响

### Requirement: 知库腿可被舰队显式关闭

knowledge_profile SHALL 接受 `knowledge.enabled: false`（归一化白名单扩键），关闭后该舰队的成员回合不得出现 `【知库】` 行。

#### Scenario: 关闭即缺席

- **WHEN** 舰队 profile 含 `knowledge: { enabled: false }`
- **THEN** 该舰队成员回合的段内无 `【知库】` 行

### Requirement: 知库腿失败降级

知识库检索抛错、索引未就绪、或 store 不可用时，fleetDocDigest SHALL 让知库腿缺席并留告警，MUST NOT 让回合失败或产出伪条目。

#### Scenario: 检索抛错

- **WHEN** store.searchConcepts 抛异常
- **THEN** digest 返回不含 `【知库】` 的结果，回合继续，日志含告警

#### Scenario: 不伪造

- **WHEN** 知识库为空（0 页）或索引未就绪
- **THEN** 知库腿缺席，MUST NOT 返回占位或臆造条目
