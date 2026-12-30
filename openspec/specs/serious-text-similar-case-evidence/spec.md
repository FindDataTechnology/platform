# serious-text-similar-case-evidence Specification

## Purpose
锁定 `us-st-similar-case`（类案检索——按事实要点找相似判决）的故事证据口径：本仓 `lib/legal-text-similar-case.js` 按事实要点词在裁判文书（`doc_type=case`）中检索相似判决，每条命中带相似度依据（命中事实段与要点词）与出处三件套，低分或要点词不足的文书不混入，无相似文书时返回说明候选数/最高分/阈值的空态而不放宽标准；`server/routes/legal-text.js` 暴露 `GET/POST /api/legal-text/similar-cases`；`scripts/test-serious-text-stories.mjs` 的 `us-st-similar-case.acc-st-similar-1|2` 直接调用上述真实实现取证，并由 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧关联。

## Requirements

### Requirement: 按事实描述检索相似裁判文书，每条命中带相似度依据（命中事实段）与出处
以一段事实描述发起类案检索时，系统 SHALL 只在裁判文书（`doc_type=case`）中按事实要点词匹配并返回相似判决列表；每条命中 MUST 带 `similarity` 相似度依据（含 `basis` 与 `matched_segments`：取自语料原文的事实段、1-based 段落号、稳定锚点 `<stable_id>#pN`、命中的要点词）及出处 `provenance` 三件套（`source`/`stable_id`/`as_of`）；相似度低于阈值或命中要点词少于下限的文书 MUST NOT 混入结果凑数，法条/政务文本 MUST NOT 混入类案结果。

#### Scenario: 事实描述检索返回带命中事实段与出处的相似判决，不相似结果不混入
- **WHEN** 运行 `node scripts/test-serious-text-stories.mjs --story us-st-similar-case --scenario acc-st-similar-1`
- **THEN** 输出 `pass us-st-similar-case.acc-st-similar-1: …` 并退出 0；买卖合同违约事实描述命中 `case:sample:contract-breach`（score ≥ 阈值），`total === hits.length`，每条命中为 `doc_type=case`、带 `similarity.basis`、`matched_segments`（原文子串、段落号、锚点、命中词）与出处三件套；不相似的 `case:sample:penalty-review` / `case:sample:old-contract` 与 `statute:civil-code:577` 不出现在响应中；行政处罚事实描述只命中 `case:sample:penalty-review`，法条/政务文本不混入

### Requirement: 语料中无相似文书时明确返回空态并说明依据，不放宽标准硬凑
当语料中没有达到相似度标准的裁判文书（或语料没有裁判文书）时，系统 SHALL 返回 `hits=[]` 与结构化 `empty_state`（`NO_SIMILAR_CASES` / `NO_CASE_DOCUMENTS`），MUST 说明候选数、最高分与阈值等依据并声明未放宽标准硬凑；空态响应 MUST NOT 泄露被排除文书的标识或标题，MUST NOT 用单个泛词或法条/政务文本凑数。

#### Scenario: 无相似文书返回空态与依据，不放宽标准
- **WHEN** 运行 `node scripts/test-serious-text-stories.mjs --story us-st-similar-case --scenario acc-st-similar-2`
- **THEN** 输出 `pass us-st-similar-case.acc-st-similar-2: …` 并退出 0；无关事实描述「交通事故人身损害赔偿」返回 `total=0`、`hits=[]`、`empty_state.code=NO_SIMILAR_CASES`，`message` / `basis` 含阈值、最高分与「未放宽标准硬凑」说明，被排除的 3 篇裁判文书标识/标题不出现在响应中；单个泛词「合同」同样零命中；语料无裁判文书时返回 `NO_CASE_DOCUMENTS`

### Requirement: 故事场景判据以真实实现的可复跑探针为证据
`scripts/test-serious-text-stories.mjs` SHALL 直接加载并调用本仓真实实现（`lib/legal-text-caliber.js`、`lib/legal-text-similar-case.js`）执行场景判据；任一断言不成立 MUST 具名 fail 非零退出。change `acceptance.yaml` MUST 以 `command-succeeds` 绑定 `acc-st-similar-1` / `acc-st-similar-2`，且与蓝图 `links.changes` 双侧登记。

#### Scenario: 两条场景判据可复跑且声明校验通过
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs serious-text-similar-case-evidence` 与两条探针命令
- **THEN** 声明校验输出 `serious-text-similar-case-evidence: 2 scenario declaration(s) valid`，两条探针均输出 `pass us-st-similar-case.acc-st-similar-1` / `pass us-st-similar-case.acc-st-similar-2` 并退出 0
