# Delta for gov-politics-policy-scope-citation-evidence

## Purpose

锁定 gov-politics 故事 `us-gov-policy-scope-citation`（政策文件作用面解读逐条带原文出处）的两条验收场景口径与可复跑证据边界：以本仓契约形状读取器 `lib/policy-scope-citation.js` 校验 `virtual/zhengxin` 政策文件作用面解读合同描述所约定的条款锚点、原文引用、并排冲突与判断信封形状，用合成契约样例（显式标注 `not_a_receipt`）跑通探针；不伪造 `virtual/zhengxin` 实时调用回执，故事保持 `draft`。

## ADDED Requirements

### Requirement: 逐条解读锚到条/款/段并带原文、解读与出处

`readPolicyScope` SHALL 把政策文件作用面解读响应（含 MCP `content` / `structuredContent` / 嵌套包装）规范化为 `readings[]`：每条 MUST 携带条款级锚点（`anchor.article` / `anchor.paragraph` / `anchor.segment` 至少解析出条/款/段之一且 `anchor.complete=true`）、原文引用 `quote`、解读 `interpretation` 与可核出处 `ref`；缺失任一要素 MUST 记 `stage="citation"`（或 `stage="reading"`）的具名 gap 并保持对应字段为 `null`，不得编造原文或条款出处。`ref` 只能在 `quote` 与完整锚点同时存在时由 `provenance.stable_id` + 锚点派生（`ref_derived=true`）。

#### Scenario: 作用对象与生效期限逐条给出锚点与解读（acc-gov-scope-1）

- **GIVEN** 合成契约样例 `test/fixtures/gov/zhengxin-policy-scope.json`（`_fixture.not_a_receipt=true`）与 `market-catalog.json` 的 fd-zhengxin 合同描述
- **WHEN** 运行 `node scripts/test-gov-politics-stories.mjs --story us-gov-policy-scope-citation --scenario acc-gov-scope-1`
- **THEN** 退出 0；`askPolicyScope` 解析出 `scope` 与 `effective_period` 两个 topic，3 条解读逐条带条/款/段锚点标签、非空 `quote`、非空 `interpretation` 与 `ref`；删除任一原文或锚点时探针 fail-closed 且不编造引用

### Requirement: 判断信封完整、推翻条件可检验、不给行动建议

判断信封 MUST 包含 `conclusion`、非空且逐条带 `ref` 的 `evidence[]`、闭集 `confidence`（`high`/`medium`/`low`）、`may_be_wrong`（我可能错在哪）与 `would_overturn`（什么会推翻它）；`would_overturn` 条件 MUST 逐条校验「条件触发词 + 可观察谓词 + 具体锚点」，模糊或缺失条件 MUST fail-closed（保留条件并标 `testable=false`，不编造替代文本）。解读与信封文本及 `recommendations`/`advice` 等建议字段 MUST 经行动建议守卫扫描，命中时 `no_action_advice.ok=false` 且整体 `ok=false`。

#### Scenario: 信封四字段与依据链完整且行动建议被拦截（acc-gov-scope-1）

- **GIVEN** 合成契约样例的 `judgment` 信封（3 条带 `ref` 的依据链、2 条可检验推翻条件）
- **WHEN** 运行 `readPolicyScope(payload)` 与负例注入
- **THEN** `envelope.complete=true`、`envelope_complete=true`、`overturn_testable=true`、`no_action_advice.ok=true` 且 `ok=true`；在 `may_be_wrong` 注入建议措辞或添加 `recommendations` 字段时 MUST 记 `guard/action_advice_detected` gap 且 `ok=false`；置 `would_overturn="如果有新证据"` 时 MUST 标 `testable=false` 且 fail-closed

### Requirement: 冲突条款并排保留两侧原文与解读，无原文显式返回缺口与 reason

同一问题涉及口径冲突的条款时，`conflicts[]` SHALL 把冲突条款成组并排保留两侧（`readings.length >= 2`、`status="conflict"`、`resolved=false`、`silent_choice=false`），两侧原文与各自解读 MUST 同时留在 `conflicts[].readings[]` 与平铺 `readings[]` 中且内容一致，不得静默择一或改写；缺原文/锚点的侧 MUST 保留条目、标 `incomplete` 并记 `side_citation_missing` gap；无原文可引（`readings` 为空）时 MUST 显式返回 `stage="readings"/reason="missing"` 缺口并透传上游 `reason`/`gaps`，不得编造条款出处。

#### Scenario: 两条冲突条款并排呈现且无原文不编造（acc-gov-scope-2）

- **GIVEN** 合成契约样例中 `cg-term` 冲突组（第二条与第五条关于生效期限的两种读法）
- **WHEN** 运行 `node scripts/test-gov-politics-stories.mjs --story us-gov-policy-scope-citation --scenario acc-gov-scope-2`
- **THEN** 退出 0；冲突组 `status="conflict"`、两侧原文与解读各不相同且都留在平铺解读中；`askPolicyScope` 的 `effective_period` 答案并排呈现两条冲突条款；删除一侧原文/锚点/ref 时返回 `quote_missing` / `anchor_missing` / `ref_missing` 且对应字段为 `null`；`readings` 为空时 `readings.length=0` 且缺口 reason 透传

### Requirement: 故事场景判据以可复跑探针为证据，合成样例不构成实时回执

`us-gov-policy-scope-citation` 的两条场景判据 SHALL 由 `node scripts/test-gov-politics-stories.mjs --story us-gov-policy-scope-citation --scenario acc-gov-scope-1|acc-gov-scope-2` 产出真实读数，并与 `acceptance.yaml` 的 `command-succeeds` 声明对应；`GOV_STORIES_POLICY_SCOPE_FILE` 指向变异副本时判据 MUST 具名报红。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs gov-politics-policy-scope-citation-evidence` 并检视 `product-blueprints/gov-politics.yaml`
- **THEN** 2 条场景声明 valid；`us-gov-policy-scope-citation` 的 `links.changes` 含 `gov-politics-policy-scope-citation-evidence`；样例 `_fixture.not_a_receipt=true` 且故事状态仍为 `draft`（不把合成样例当实时回执标 verified）