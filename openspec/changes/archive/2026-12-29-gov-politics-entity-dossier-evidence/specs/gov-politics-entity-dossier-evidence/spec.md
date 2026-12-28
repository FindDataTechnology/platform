# Delta for gov-politics-entity-dossier-evidence

## Purpose

锁定 gov-politics 故事 `us-gov-entity-dossier`（实体档案经同一工具面取用）的两条验收场景口径与可复跑证据边界：以本仓契约形状读取器 `lib/entity-dossier.js` 校验 `virtual/zhengxin` `entity_dossier` 合同描述所约定的档案/谱系/判断信封形状，用合成契约样例（显式标注 `not_a_receipt`）跑通探针；不伪造 `virtual/zhengxin` 实时调用回执，故事保持 `draft`。

## ADDED Requirements

### Requirement: 实体档案规范化身份、出处与逐条带 ref 的出入谱系

`readEntityDossier` SHALL 将 `virtual/zhengxin` `entity_dossier` 响应（含 MCP `content` / `structuredContent` / 嵌套包装与 `judgment.layers` 形态）规范化为实体档案：身份 `ref`/`label`、`resolution.status`、`coverage.status`、出处 `provenance`（`source`/`stable_id`/`as_of`/`attribution`），以及出入关系边 `genealogy.out`/`in` 与条数核对。

#### Scenario: 出入边保留并核对出处与条数

- **GIVEN** 合成契约样例的 3 条关系边（出 2 / 入 1）且 `relation_count=3`
- **WHEN** 调用 `readEntityDossier(payload)`
- **THEN** 每条边携带非空 `ref` 且 `provenance_missing=false`，`count_matches=true`；缺 `ref` 的边 MUST 保留在谱系中并标 `provenance_missing: true`，同时记 `genealogy/edge_missing_ref` gap，不得静默丢弃
- **AND** 事件记录沿用 `expandDossierTimeline` 展开；缺 `provenance`、`resolution`、`coverage` 时记 gap 而不编造默认值

### Requirement: 判断信封字段完整且 fail-closed 校验

判断信封 MUST 包含 `conclusion`、非空且逐条带 `ref` 的 `evidence[]`、闭集 `confidence`（`high`/`medium`/`low`）、`may_be_wrong`（我可能错在哪）与 `would_overturn`（什么会推翻它）；缺任一字段或值非法时 MUST fail-closed 记 gap，不得填默认值。

#### Scenario: 信封四字段与依据链完整

- **GIVEN** 合成契约样例带 1 个 `judgment` 信封
- **WHEN** 调用 `readEntityDossier(payload)`
- **THEN** `envelope.complete=true`、`envelope_complete=true`，`conclusion`/`confidence`/`may_be_wrong`/`would_overturn` 均在位，2 条 `evidence[]` 逐条带 `ref`
- **AND** 删除 `may_be_wrong`、置 `confidence="0.8"`、清空 `evidence` 或置非法 `layer` 时，MUST 分别产出对应 gap 且 `ok=false`

### Requirement: 档案与判断文本不给行动建议

实体档案文本与判断信封文本 MUST 经行动建议守卫扫描；命中建议措辞或 `recommendations`/`advice` 等建议字段时，MUST 判 `no_action_advice.ok=false` 且整体 `ok=false`。

#### Scenario: 契约样例无行动建议，注入建议措辞会红

- **GIVEN** 合成契约样例
- **WHEN** 运行 `readEntityDossier` 与 `findActionAdvice`
- **THEN** 样例 `no_action_advice.ok=true`、`matches=[]`；注入「建议你支持该候选人。」或 `recommendations` 字段时 MUST 命中并记 `guard/action_advice_detected` gap

### Requirement: 追问「什么会推翻这条判断」只从信封取可检验条件

`askWhatWouldOverturn` SHALL 只从信封 `would_overturn` 取推翻条件并校验可检验性（条件触发词 + 可观察谓词 + 具体锚点）；全部可检验时返回 `ok=true`、`source="envelope.would_overturn"` 与 `answer`。

#### Scenario: 可检验条件有回答，模糊或缺失条件 fail-closed

- **GIVEN** 任一档案结果及其判断信封
- **WHEN** 追问「什么会推翻这条判断」
- **THEN** 样例返回 2 条 `testable=true` 条件并给出锚回 `envelope.would_overturn` 的回答；`would_overturn="如果有新证据"` MUST 返回 `reason="overturn_not_testable"`、原样保留条件标 `testable=false` 且 `answer=undefined`；空值 MUST 返回 `reason="would_overturn_missing"`、`conditions=[]` 且不编造替代文本

### Requirement: 故事场景判据以可复跑探针为证据，合成样例不构成实时回执

`us-gov-entity-dossier` 的两条场景判据 SHALL 由 `node scripts/test-gov-politics-stories.mjs --story us-gov-entity-dossier --scenario acc-gov-9|acc-gov-10` 产出真实读数，并与 `acceptance.yaml` 的 `command-succeeds` 声明对应。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs gov-politics-entity-dossier-evidence` 并检视 `product-blueprints/gov-politics.yaml`
- **THEN** 2 条场景声明 valid；`us-gov-entity-dossier` 的 `links.changes` 含 `gov-politics-entity-dossier-evidence`；样例 `_fixture.not_a_receipt=true` 且故事状态仍为 `draft`（不把合成样例当实时回执标 verified）