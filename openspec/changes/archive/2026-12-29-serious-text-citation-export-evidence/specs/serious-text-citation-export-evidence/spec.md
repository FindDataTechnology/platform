# serious-text-citation-export-evidence Specification

## Purpose

锁定 serious-text 蓝图 `us-st-citation-export`（检索结果可整批导出为可引用的引证清单）的证据口径：以本仓引证导出实现 `lib/legal-text-citation-export.js` 与检索口径实现 `lib/legal-text-caliber.js` 为证据源，判定「多条带出处的检索结果整批导出为引证清单（不丢条）」与「出处不可达的条目保留在清单内并明示『出处不可达』」两条验收场景，并登记 `acceptance.yaml` 场景声明与蓝图 `links.changes` 双侧关联。

## ADDED Requirements

### Requirement: 一次检索命中的多条结果可整批导出为引证清单，逐条含出处、原文摘录与检索口径
对一次检索返回的结果集发起导出时，系统 SHALL 输出与命中数一致的引证清单（不静默丢条）；清单每条 MUST 含 `provenance`（`source` / `stable_id` / `as_of`）、原文摘录 `excerpt` 与检索口径 `search_caliber`（查询词 + 文书类型/层级/时效/预设），条目顺序与 `stable_id` MUST 与命中逐一对应，且声明 `total` 与实传 `hits` 数不符时 MUST 拒绝导出（`INCOMPLETE_RESULT_SET`）。

#### Scenario: 多条带出处的检索结果整批导出为引证清单
- **WHEN** 运行 `node scripts/test-serious-text-stories.mjs --story us-st-citation-export --scenario acc-st-export-1`
- **THEN** 输出 `pass us-st-citation-export.acc-st-export-1: …` 并退出 0；「合同」+ `preset=effective-only` 检索返回 3 条命中，整批导出 `total=3`、`items.length=3`、`complete=true`，逐条含出处三件套 + 原文摘录 + 检索口径（query=合同、validity=effective、描述含「查询「合同」」），Markdown 渲染含 `出处：` / `原文摘录：` / `检索口径：` 与每条 stable_id + 原文摘录

### Requirement: 出处不可达的条目保留在清单内并明示「出处不可达」，不静默剔除冒充完整
当某条结果的出处不可达（可达性判据返回不可达、抛错、或 provenance 缺件）时，系统 SHALL 保留该条在清单内，并在条目状态、告警与渲染产物中 MUST 显式标注「出处不可达」，同时保留该条的出处与原文摘录，不剔除条目、不冒充完整清单。

#### Scenario: 某条结果出处不可达仍保留在清单内并明示「出处不可达」
- **WHEN** 运行 `node scripts/test-serious-text-stories.mjs --story us-st-citation-export --scenario acc-st-export-2`
- **THEN** 输出 `pass us-st-citation-export.acc-st-export-2: …` 并退出 0；3 条命中中 1 条判为不可达时导出仍为 3 条（3/3 不剔除），`unreachable_count=1`，该条 `source_status.reachable=false` 且 `label` 含「出处不可达」，仍保留出处与原文摘录；Markdown 渲染产物含「出处不可达」并保留该条 stable_id

### Requirement: 故事场景判据以真实实现的可复跑探针为证据
`scripts/test-serious-text-stories.mjs` SHALL 直接加载并调用本仓真实实现（`lib/legal-text-caliber.js`、`lib/legal-text-citation-export.js`）执行场景判据；任一断言不成立 MUST 具名 fail 非零退出。change `acceptance.yaml` MUST 以 `command-succeeds` 绑定 `acc-st-export-1` / `acc-st-export-2`，且与蓝图 `links.changes` 双侧登记。

#### Scenario: 两条场景判据可复跑且声明校验通过
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs serious-text-citation-export-evidence` 与两条探针命令
- **THEN** 声明校验输出 `serious-text-citation-export-evidence: 2 scenario declaration(s) valid`，两条探针均输出 `pass us-st-citation-export.acc-st-export-1` / `pass us-st-citation-export.acc-st-export-2` 并退出 0