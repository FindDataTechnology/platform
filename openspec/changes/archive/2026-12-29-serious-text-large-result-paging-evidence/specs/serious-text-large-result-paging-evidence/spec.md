# serious-text-large-result-paging-evidence Specification

## Purpose

锁定 serious-text 蓝图 `us-st-large-result-paging`（大结果集分页可翻，总量可见）的证据口径：本仓 `lib/legal-text-caliber.js` 的 `searchLegalText` 在口径过滤结果上按 `page`/`page_size` 分页，`total` 恒为全部命中数，每页条目数稳定于生效的单页上限（默认 20、硬上限 `MAX_PAGE_SIZE=100`），页间不重复 `stable_id`；请求超出末页的页码返回空页且不报错、不改总量且不伪装成口径零命中 `empty_state`；`server/routes/legal-text.js` 的 `GET/POST /api/legal-text/search` 透传分页参数并把 `INVALID_PAGINATION` 映射 400；`scripts/test-serious-text-stories.mjs` 的 `us-st-large-result-paging.acc-st-pg-1|2` 直接调用上述真实实现取证，并由 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧关联。

## ADDED Requirements

### Requirement: 命中数超过单页上限时分页逐页取回，每页条目数稳定于上限、总量字段不变、页间无重复 stable_id
检索命中数超过请求的单页上限时，系统 SHALL 按 `page`（从 1 起）/ `page_size` 分页返回，响应 MUST 带 `page`、`page_size`、`total_pages`、`has_more` 与 `total`；`total` MUST 恒为口径过滤后的全部命中数且不随页变化；每页 `hits`（以及等长的 `conclusions`）条目数 MUST 稳定于生效的单页上限（请求 `page_size` 超过 `MAX_PAGE_SIZE` 时封顶）；逐页取回的 `stable_id` MUST 无重复且合起来覆盖全部命中。

#### Scenario: 12 条命中按单页上限 4 逐页取回三页
- **WHEN** 运行 `node scripts/test-serious-text-stories.mjs --story us-st-large-result-paging --scenario acc-st-pg-1`
- **THEN** 输出 `pass us-st-large-result-paging.acc-st-pg-1: …` 并退出 0；`searchLegalText` 在 12 条命中语料上以 `page_size=4` 取第 1–3 页，每页 `hits.length=4`、`conclusions.length=4`、`total` 恒为 12、`page/page_size/total_pages` 为请求页/4/3、`has_more` 为 true/true/false，三页合计 12 条且 `stable_id` 无重复、覆盖全部命中

### Requirement: 请求超出末页的页码返回空页且不报错、不改总量，不伪装成口径零命中空态
当请求的 `page` 超出 `total_pages`（末页之后）时，系统 SHALL 返回空页（`hits=[]`、`conclusions=[]`）且 MUST NOT 抛错；响应 MUST 保持 `total` 与 `total_pages` 不变、`has_more=false`，并原样带回请求的 `page` 与 `page_size`；`empty_state` MUST 保持 `null`，MUST NOT 把超出末页伪装成口径过滤后的零命中空态。

#### Scenario: 请求第 8 页（超出 3 页末页）返回空页且总量不变
- **WHEN** 运行 `node scripts/test-serious-text-stories.mjs --story us-st-large-result-paging --scenario acc-st-pg-2`
- **THEN** 输出 `pass us-st-large-result-paging.acc-st-pg-2: …` 并退出 0；同一 12 条语料 `page_size=4` 下请求第 8 页不抛错，`hits=[]`、`conclusions=[]`、`total=12`、`total_pages=3`、`page=8`、`page_size=4`、`has_more=false`、`empty_state=null`

### Requirement: 故事场景判据以真实实现的可复跑探针为证据
`scripts/test-serious-text-stories.mjs` SHALL 直接加载并调用本仓真实实现（`lib/legal-text-caliber.js` 的 `searchLegalText`）执行场景判据；任一断言不成立 MUST 具名 fail 非零退出。change `acceptance.yaml` MUST 以 `command-succeeds` 绑定 `acc-st-pg-1` / `acc-st-pg-2`，且与蓝图 `links.changes` 双侧登记。

#### Scenario: 两条场景判据可复跑且声明校验通过
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs serious-text-large-result-paging-evidence` 与两条探针命令
- **THEN** 声明校验输出 `serious-text-large-result-paging-evidence: 2 scenario declaration(s) valid`，两条探针均输出 `pass us-st-large-result-paging.acc-st-pg-1` / `pass us-st-large-result-paging.acc-st-pg-2` 并退出 0