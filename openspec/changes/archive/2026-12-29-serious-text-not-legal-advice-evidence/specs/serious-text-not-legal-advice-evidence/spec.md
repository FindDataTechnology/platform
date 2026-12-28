# serious-text-not-legal-advice-evidence Specification

## Purpose

锁定 serious-text 蓝图 `us-st-not-legal-advice`（结果自带「不是法律意见」边界声明）的证据口径：本仓 `lib/legal-text-boundary.js` 提供共享声明 `DISCLAIMER`（「检索结果不是法律意见；引用前需人工复核」）与可机读 `BOUNDARY`（`not_legal_advice` / `requires_human_review` / `disclaimer`），`lib/legal-text-caliber.js` 的 `searchLegalText` 与 `lib/legal-text-similar-case.js` 的 `searchSimilarCases` 在任一次检索的结果信封上带 `disclaimer` 与 `boundary` 字段，`lib/legal-text-citation-export.js` 的 `exportCitationList` 导出信封带 `boundary` 且 markdown/text/csv/json 四种渲染（CSV 每条数据行）均随产物带声明；`scripts/test-serious-text-stories.mjs` 的 `us-st-not-legal-advice.acc-st-nla-1|2` 直接调用上述真实实现取证，并由 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧关联。

## ADDED Requirements

### Requirement: 任一次检索返回的结果信封带可机读边界声明（非法律意见/引用前需人工复核）
检索（`searchLegalText`，含命中、口径零命中与超末页空页）与类案检索（`searchSimilarCases`，含命中与无相似文书空态）的结果信封 MUST 带顶层 `disclaimer` 字段（全文含「不是法律意见」与「人工复核」）与可机读 `boundary` 对象（`not_legal_advice: true`、`requires_human_review: true`、`disclaimer` 与顶层一致）；声明 MUST 出现在机器可读 JSON 信封内并随序列化保留，MUST NOT 只写在文档页。

#### Scenario: 检索与类案检索信封均带 disclaimer 与 boundary 字段
- **WHEN** 运行 `node scripts/test-serious-text-stories.mjs --story us-st-not-legal-advice --scenario acc-st-nla-1`
- **THEN** 输出 `pass us-st-not-legal-advice.acc-st-nla-1: …` 并退出 0；4 类信封（检索命中 ×2 / 零命中 / 类案检索命中）的顶层 `disclaimer` 等于 `DISCLAIMER` 且含「不是法律意见」「人工复核」，`boundary.not_legal_advice === true`、`boundary.requires_human_review === true`、`boundary.disclaimer === DISCLAIMER`，JSON 序列化再解析后边界字段不丢失

### Requirement: 导出为引证清单时边界声明随产物同行，导出后不丢失
`exportCitationList` 的导出信封 MUST 带 `disclaimer` 与可机读 `boundary`（`not_legal_advice: true` / `requires_human_review: true` / `disclaimer`）；`renderCitationList` 的 markdown / text / csv / json 四种渲染产物 MUST 均包含 `DISCLAIMER` 全文；CSV 渲染 MUST 在表头包含「边界声明」列且每条数据行内写入声明；JSON 渲染 MUST 保留 `boundary` 可机读字段。

#### Scenario: 引证清单四种导出格式均随产物带边界声明
- **WHEN** 运行 `node scripts/test-serious-text-stories.mjs --story us-st-not-legal-advice --scenario acc-st-nla-2`
- **THEN** 输出 `pass us-st-not-legal-advice.acc-st-nla-2: …` 并退出 0；导出信封 `disclaimer` 与 `boundary` 字段齐全；markdown / text / csv / json 四种渲染均含 `DISCLAIMER`；CSV 表头含「边界声明」列且每条数据行含 `DISCLAIMER`；JSON 解析后 `boundary.not_legal_advice` / `boundary.requires_human_review` 均为 `true`

### Requirement: 故事场景判据以真实实现的可复跑探针为证据
`scripts/test-serious-text-stories.mjs` SHALL 直接加载并调用本仓真实实现（`lib/legal-text-caliber.js`、`lib/legal-text-similar-case.js`、`lib/legal-text-citation-export.js`、`lib/legal-text-boundary.js`）执行场景判据；任一断言不成立 MUST 具名 fail 非零退出。change `acceptance.yaml` MUST 以 `command-succeeds` 绑定 `acc-st-nla-1` / `acc-st-nla-2`，且与蓝图 `links.changes` 双侧登记。

#### Scenario: 两条场景判据可复跑且声明校验通过
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs serious-text-not-legal-advice-evidence` 与两条探针命令
- **THEN** 声明校验输出 `serious-text-not-legal-advice-evidence: 2 scenario declaration(s) valid`，两条探针均输出 `pass us-st-not-legal-advice.acc-st-nla-1` / `pass us-st-not-legal-advice.acc-st-nla-2` 并退出 0