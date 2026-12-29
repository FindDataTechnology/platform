# serious-text-citation-validity-evidence Specification

## Purpose

锁定 serious-text 蓝图 `us-st-citation-validity`（引证清单每条可单独验真到源）的证据口径：以本仓引证回访实现 `lib/legal-text-citation-validity.js` 与引证导出/检索实现 `lib/legal-text-citation-export.js`、`lib/legal-text-caliber.js` 为证据源，判定「导出的引证清单逐条回访到达原文页且正文与清单摘要一致，不可回访条目明确标注」与「源站已撤下的条文在清单标注『已撤下』并保留撤下前采集时点，不静默丢失」两条验收场景，并登记 `acceptance.yaml` 场景声明与蓝图 `links.changes` 双侧关联。

## ADDED Requirements

### Requirement: 导出的引证清单逐条回访到原文页并核对摘要，不可回访条目明确标注且不丢条
对一份导出的引证清单（`stable_id`/`authority`/`publish_date` 形态或导出条目）逐条回访原文页时，系统 SHALL 保持清单条数不变（不静默丢条），每条 MUST 保留 `stable_id`、出处 `provenance`（`source`/`stable_id`/`as_of`）与可回访原文的链接，并核对原文正文与清单摘要是否一致（一致 → `verified`）；不可回访（原文找不到、源站不可达、回访校验抛错）的条目 MUST 保留在清单内并显式标注「不可回访」，同时保留出处与原文摘录；声明 `total` 与实传条目数不符时 MUST 拒绝（`INCOMPLETE_CITATION_LIST`）。

#### Scenario: 导出清单逐条回访一致，不可回访条目明确标注
- **WHEN** 运行 `node scripts/test-serious-text-stories.mjs --story us-st-citation-validity --scenario acc-st-cv-1`
- **THEN** 输出 `pass us-st-citation-validity.acc-st-cv-1: …` 并退出 0；3 条导出清单逐条回访 `verified=3/3`、每条 `excerpt_matches=true` 且回访链接与原清单一致、原文正文含清单摘要；移除 1 条原文后回访清单仍为 3/3 条，该条 `revisit_status=unreachable` 且 `revisit_label` 含「不可回访」并保留出处与原文摘录；`stable_id`/`authority`/`publish_date`/`content` 形态条目同样回访验真；Markdown 渲染含 `原文链接：` 与 `回访状态：回访一致`

### Requirement: 源站已撤下的条文在清单标注「已撤下」并保留撤下前采集时点，不静默丢失
回访时遇到源站已撤下的条文，系统 SHALL 将该条标为 `withdrawn` 并在条目状态与渲染产物中 MUST 显式标注「已撤下」，同时 MUST 保留撤下前采集时点（清单 `provenance.as_of` 写入 `collected_at` 且不被改写）与清单摘要；已撤下 MUST NOT 混同为普通「不可回访」，且条目 MUST 保留在清单内。

#### Scenario: 已撤下条文标注「已撤下」并保留撤下前采集时点
- **WHEN** 运行 `node scripts/test-serious-text-stories.mjs --story us-st-citation-validity --scenario acc-st-cv-2`
- **THEN** 输出 `pass us-st-citation-validity.acc-st-cv-2: …` 并退出 0；采集时点 `2026-12-01` 的 `statute:civil-code:577` 在源站撤下后回访，清单仍为 3/3 条，`counts.withdrawn=1`、`counts.unreachable=0`，该条 `revisit_status=withdrawn`、`revisit_label` 含「已撤下」、`collected_at` 与 `provenance.as_of` 均为 `2026-12-01`，保留摘要，Markdown 渲染含「已撤下」与 `2026-12-01`

### Requirement: 故事场景判据以真实实现的可复跑探针为证据
`scripts/test-serious-text-stories.mjs` SHALL 直接加载并调用本仓真实实现（`lib/legal-text-caliber.js`、`lib/legal-text-citation-export.js`、`lib/legal-text-citation-validity.js`）执行场景判据；任一断言不成立 MUST 具名 fail 非零退出。change `acceptance.yaml` MUST 以 `command-succeeds` 绑定 `acc-st-cv-1` / `acc-st-cv-2`，且与蓝图 `links.changes` 双侧登记。

#### Scenario: 两条场景判据可复跑且声明校验通过
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs serious-text-citation-validity-evidence` 与两条探针命令
- **THEN** 声明校验输出 `serious-text-citation-validity-evidence: 2 scenario declaration(s) valid`，两条探针均输出 `pass us-st-citation-validity.acc-st-cv-1` / `pass us-st-citation-validity.acc-st-cv-2` 并退出 0