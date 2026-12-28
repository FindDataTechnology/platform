# serious-text-cite-graph-evidence Specification

## Purpose

锁定 serious-text 蓝图 `us-st-cite-graph`（条文之间的引证关系可追溯）的证据口径：本仓 `lib/legal-text-cite-graph.js` 的 `queryCitationGraph` 从一条条文出发返回正向 `cites`（被引条文列表，每条带出处三件套）与反向 `cited_by`（引用它的条文），被引目标不在语料时保留引用并标「目标不在语料」且 `complete=false`，`server/routes/legal-text.js` 暴露只读 `GET /api/legal-text/citations/graph`；`scripts/test-serious-text-stories.mjs` 的 `us-st-cite-graph.acc-st-graph-1|2` 直接调用上述真实实现取证，并由 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧关联。

## ADDED Requirements

### Requirement: 从一条条文出发查询引证关系，正向返回带出处的被引条文、反向列出引用它的条文
查询一条在语料中的条文的引证关系时，系统 SHALL 返回正向 `cites`（该条文引用或被引的条文，每条带 `provenance` 三件套：`source` / `stable_id` / `as_of`）与反向 `cited_by`（引用该条文的条文列表，每条引用方同样带出处三件套）；引证边 MUST 来自语料显式声明（`citations` / `cites` / `references` / `cited_provisions`）或正文可定位的《法规名》第X条引用，并合并去重（显式声明优先）；无缺失目标时 MUST 置 `complete=true`。

#### Scenario: 正向返回被引条文与出处，反向列出引用方
- **WHEN** 运行 `node scripts/test-serious-text-stories.mjs --story us-st-cite-graph --scenario acc-st-graph-1`
- **THEN** 输出 `pass us-st-cite-graph.acc-st-graph-1: …` 并退出 0；`queryCitationGraph` 查询 `statute:admin-penalty-law:32` 正向 `cites` 恰好 1 条 `statute:civil-code:577`（`label=在语料`、`provenance` 三件套齐全、`complete=true`）；反向查询 `statute:civil-code:577` 的 `cited_by` 同时列出 `statute:admin-penalty-law:32`（显式声明）与 `case:sample:contract-breach`（正文《中华人民共和国民法典》第五百七十七条引用），每条引用方带出处三件套

### Requirement: 被引条文不在语料时标为「目标不在语料」并保留在结果内，不回退成「无引用」冒充完整图
当被引条文不在语料中时，系统 SHALL 保留该引用条目在 `cites` 内并 MUST 标注 `label=目标不在语料`、`target_missing=true`、`found_in_corpus=false`、`status=target_missing`；响应 MUST 置 `complete=false`，并在 `missing_targets` 与 `warnings` 中列出该缺失目标；MUST NOT 静默丢弃该引用或返回空 `cites` 冒充完整引证图。

#### Scenario: 缺失目标标「目标不在语料」且 complete=false
- **WHEN** 运行 `node scripts/test-serious-text-stories.mjs --story us-st-cite-graph --scenario acc-st-graph-2`
- **THEN** 输出 `pass us-st-cite-graph.acc-st-graph-2: …` 并退出 0；对引用 `statute:absent:999` 的 `case:sample:penalty-review` 查询引证关系时，`cites` 保留 1 条且该条 `label=目标不在语料`、`target_missing=true`、`found_in_corpus=false`，`complete=false`，`missing_targets` 恰为 1 条，`warnings` 含「目标不在语料」

### Requirement: 故事场景判据以真实实现的可复跑探针为证据
`scripts/test-serious-text-stories.mjs` SHALL 直接加载并调用本仓真实实现（`lib/legal-text-caliber.js`、`lib/legal-text-cite-graph.js`）执行场景判据；任一断言不成立 MUST 具名 fail 非零退出。change `acceptance.yaml` MUST 以 `command-succeeds` 绑定 `acc-st-graph-1` / `acc-st-graph-2`，且与蓝图 `links.changes` 双侧登记。

#### Scenario: 两条场景判据可复跑且声明校验通过
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs serious-text-cite-graph-evidence` 与两条探针命令
- **THEN** 声明校验输出 `serious-text-cite-graph-evidence: 2 scenario declaration(s) valid`，两条探针均输出 `pass us-st-cite-graph.acc-st-graph-1` / `pass us-st-cite-graph.acc-st-graph-2` 并退出 0