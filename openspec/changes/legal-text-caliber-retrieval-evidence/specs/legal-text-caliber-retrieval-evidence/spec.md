# legal-text-caliber-retrieval-evidence Specification

## Purpose

为 `us-lt-caliber-retrieval`（按文书口径检索，结果带口径维度）故事提供契约：法律文本检索 SHALL 支持按文书类型（`doc_type`）、层级（`level`）与时效（`validity` / 「仅现行有效」预设）收窄，命中条目 MUST 显式携带这些口径维度字段（代码 + 中文标签）；口径过滤后零命中 MUST 返回空态说明该口径下无结果且不得把放宽口径后的结果混入；场景判据以直接调用真实实现的可复跑探针 `scripts/test-legal-text-stories.mjs`（A1/A2）与 change `acceptance.yaml`、蓝图 `links.changes` 双侧登记为证据。

## ADDED Requirements

### Requirement: 检索支持按文书类型/层级/时效口径收窄，命中逐条显式携带口径维度
法律文本检索 SHALL 接受 `doc_type`、`level`、`validity`（含「仅现行有效」预设 `effective-only` 与中文别名）作为口径过滤条件，过滤后的每条命中 MUST 显式携带 `caliber.doc_type` / `caliber.doc_type_label` / `caliber.level` / `caliber.level_label` / `caliber.validity` / `caliber.validity_label` 与 `provenance`（`source` / `stable_id` / `as_of`），响应 MUST 回显生效口径并被口径挡掉的命中计数 `excluded_by_caliber`；按「仅现行有效」过滤时结果 MUST 只含现行有效文书。

#### Scenario: 跨类型查询按「仅现行有效」过滤后结果全为现行有效且逐条带口径维度
- **WHEN** 运行 `node scripts/test-legal-text-stories.mjs --story us-lt-caliber-retrieval --scenario A1`
- **THEN** 输出 `pass us-lt-caliber-retrieval.A1: …` 并退出 0；内置语料含 `statute` / `case` / `govdoc` 三种文书类型，跨类型查询「合同」命中 3 类；`GET /api/legal-text/search?q=合同&preset=effective-only` 返回 3 条，全部 `caliber.validity=effective` 且逐条携带 `doc_type` / `doc_type_label` / `level` / `level_label` / `validity` / `validity_label`（覆盖 `case,govdoc,statute` 三类）与 provenance 三件套；响应回显 `caliber.validity=effective`、`caliber.preset=effective-only`，`excluded_by_caliber=3` 等于放宽口径全量命中数减过滤后命中数；按 `doc_type` 收窄（`罚款` + `case`）结果全为 `case/判例`，按 `doc_type`+`level` 收窄（`罚款` + `govdoc` + `provincial`）恰好 1 条且口径维度为 `govdoc` / `provincial` / 「省级」

### Requirement: 口径过滤后零命中返回空态并说明该口径下无结果，不混入放宽口径结果
当检索在生效口径下零命中时，系统 SHALL 返回 `total=0`、`hits=[]` 与 `empty_state.code=NO_RESULTS_UNDER_CALIBER` 空态，`empty_state.message` MUST 说明「当前口径下无结果」并带上生效口径；`excluded_by_caliber` MUST 记录被口径挡掉的命中计数；响应 MUST NOT 包含被口径挡掉的放宽口径命中内容。

#### Scenario: 口径过滤后零命中返回空态且不放宽口径回填
- **WHEN** 运行 `node scripts/test-legal-text-stories.mjs --story us-lt-caliber-retrieval --scenario A2`
- **THEN** 输出 `pass us-lt-caliber-retrieval.A2: …` 并退出 0；宽松查询「第一百零七条」本身命中已废止文书（对照成立）；`POST /api/legal-text/search`（`validity: effective`）返回 200、`total=0`、`hits=[]`、`empty_state.code=NO_RESULTS_UNDER_CALIBER`，message 同时含「当前口径下无结果」与「现行有效」，`excluded_by_caliber >= 1`，响应全文不含 `statute:contract-law:107` 与「中华人民共和国合同法」

### Requirement: 故事场景判据以真实实现的可复跑探针为证据
`scripts/test-legal-text-stories.mjs` SHALL 直接加载并调用本仓真实实现（`lib/legal-text-caliber.js` 与 `server/routes/legal-text.js`）执行场景判据；任一断言不成立 MUST 具名 fail 非零退出。change `acceptance.yaml` MUST 以 `command-succeeds` 绑定 A1/A2，且与蓝图 `links.changes` 双侧登记。

#### Scenario: 两条场景判据可复跑且声明校验通过
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs legal-text-caliber-retrieval-evidence` 与两条探针命令
- **THEN** 声明校验输出 `legal-text-caliber-retrieval-evidence: 2 scenario declaration(s) valid`，两条探针均输出 `pass us-lt-caliber-retrieval.A1` / `pass us-lt-caliber-retrieval.A2` 并退出 0