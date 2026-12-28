# serious-text-saved-search-evidence Specification

## Purpose

锁定 serious-text 蓝图 `us-st-saved-search`（检索式可保存复用并分享给同事）的证据口径：本仓 `lib/legal-text-saved-search.js` 的 `normalizeSavedSearchConditions` 归一化检索词/文书口径（`doc_type` / `level` / `validity` / `preset`）/历史版本开关/分页并生成条件指纹，`saveSavedSearch` 按名称全局唯一保存并命名，`replaySavedSearch` 用保存时归一化条件原样调用 `searchLegalText` 实现按名重放同口径，`shareSavedSearch` / `unshareSavedSearch` 仅 owner 可把检索式共享给同事或收回；无权限账号调用（`replaySavedSearch` / `getSavedSearch` / `authorizeSavedSearchAccess`）抛 403 `SAVED_SEARCH_FORBIDDEN`，不返回结果也不泄露检索条件全文；`server/routes/legal-text.js` 暴露 `/api/legal-text/saved-searches` 系列只读/写入 REST 面；`scripts/test-serious-text-stories.mjs` 的 `us-st-saved-search.acc-st-saved-1|2` 直接调用上述真实实现取证，并由 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧关联。

## ADDED Requirements

### Requirement: 已调好的检索保存并命名后，以名字可重放完全相同的检索且同口径
保存检索式时系统 SHALL 归一化检索词、文书口径（`doc_type` / `level` / `validity` / `preset`，别名与代码归一为同一条件指纹）、历史版本开关（`include_historical`）与分页（`page` / `page_size`），按名称保存并可命名；`replaySavedSearch` MUST 用保存时归一化条件原样调用 `searchLegalText`，返回的 `query` / `caliber` / `include_historical` / `total` / 命中 `stable_id` 列表 / 摘录 / `provenance` MUST 与保存时 baseline 逐条一致，且 `replay.exact_conditions` MUST 为 `true`；owner 共享给同事后，同事按名重放 MUST 得到与保存时相同口径的结果。

#### Scenario: 保存命名后按名重放与保存时逐条一致，共享给同事同口径
- **WHEN** 运行 `node scripts/test-serious-text-stories.mjs --story us-st-saved-search --scenario acc-st-saved-1`
- **THEN** 输出 `pass us-st-saved-search.acc-st-saved-1: …` 并退出 0；保存「合同-法条-现行有效」后条件归一为 `statute` / `national` / `effective` / `effective-only` 且 `include_historical=true`；按名重放 `query` / `caliber` / `include_historical` / `total` / `stable_id` 列表 / 每条摘录与 `provenance` 与 baseline 逐条一致且 `replay.exact_conditions === true`；共享给 `lawyer-b@firm` 后同事按名重放得到相同 `stable_id` 与口径

### Requirement: 无权限账号调用他人保存的检索式被明确拒绝，不返回结果也不泄露检索条件全文
无权限账号（既非 owner 也不在 `shared_with`）调用他人保存的检索式时，系统 MUST 明确拒绝为 `SAVED_SEARCH_FORBIDDEN`（status 403），MUST NOT 返回 `hits` / `saved_search` / `conditions` 等结果或条件对象，错误响应与拒绝事件 MUST NOT 包含检索词、文书口径等条件全文；列表 MUST NOT 出现他人未共享的检索式；共享后再收回时，该账号按名调用 MUST 立即再次被 403 拒绝。

#### Scenario: 无权限账号调用被 403 拒绝且不泄露条件全文
- **WHEN** 运行 `node scripts/test-serious-text-stories.mjs --story us-st-saved-search --scenario acc-st-saved-2`
- **THEN** 输出 `pass us-st-saved-search.acc-st-saved-2: …` 并退出 0；`intern-c@firm` 调用他人检索式「团队合同口径」被 `SAVED_SEARCH_FORBIDDEN`（status 403，message 含「无权调用该检索式」）拒绝，序列化响应不含检索词「商业合同违约金调整口径」/`statute`/`effective`/`法条`/`现行有效`，不带 `hits` / `saved_search` / `conditions`；`getSavedSearch` / `authorizeSavedSearchAccess` 同样拒绝且不泄露条件；该账号列表 `total=0`；拒绝事件可查且不含条件字段；收回共享后按名调用再次被 403 拒绝

### Requirement: 故事场景判据以真实实现的可复跑探针为证据
`scripts/test-serious-text-stories.mjs` SHALL 直接加载并调用本仓真实实现（`lib/legal-text-saved-search.js`、`lib/legal-text-caliber.js`）执行场景判据；任一断言不成立 MUST 具名 fail 非零退出。change `acceptance.yaml` MUST 以 `command-succeeds` 绑定 `acc-st-saved-1` / `acc-st-saved-2`，且与蓝图 `links.changes` 双侧登记。

#### Scenario: 两条场景判据可复跑且声明校验通过
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs serious-text-saved-search-evidence` 与两条探针命令
- **THEN** 声明校验输出 `serious-text-saved-search-evidence: 2 scenario declaration(s) valid`，两条探针均输出 `pass us-st-saved-search.acc-st-saved-1` / `pass us-st-saved-search.acc-st-saved-2` 并退出 0