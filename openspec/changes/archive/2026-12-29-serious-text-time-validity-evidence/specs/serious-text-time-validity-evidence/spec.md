# serious-text-time-validity-evidence Specification

## Purpose

锁定 serious-text 蓝图 `us-st-time-validity`（按时间效力筛选——只取现行有效的条文）的证据口径：本仓 `lib/legal-text-caliber.js` 的 `validateCorpus` / `searchLegalText` 支持同一法条多历史版本（`version_group` / `effective_from` / `effective_to` / `superseded_by` / `version_label`）的解析与筛选，`preset=effective-only`（或 `validity=effective`）只返回现行版本并在命中上显式带效力状态字段，`include_historical=true` 可显式取回历史版本并标注版本生效区间，语料未标注效力状态归一化为 `unknown`（「效力未知」）且不被当作现行有效；`server/routes/legal-text.js` 的 `GET/POST /api/legal-text/search` 透传上述参数；`scripts/test-serious-text-stories.mjs` 的 `us-st-time-validity.acc-st-validity-1|2` 直接调用上述真实实现取证，并由 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧关联。

## ADDED Requirements

### Requirement: 仅现行有效只回现行版本并显式带效力状态，历史版本可 include_historical 取回并标注生效区间
语料含同一法条多历史版本时，系统 SHALL 在「仅现行有效」（`preset=effective-only` / `validity=effective`）下只返回现行版本，命中 MUST 带效力状态字段（`validity_status` / `validity_label` / `caliber.validity`）与 `is_current` / `version_status`；默认 MUST 隐藏历史版本，显式 `include_historical=true` MUST 取回并标注生效区间（`effective_from` / `effective_to` / `effective_interval.label`）；同组多条 `effective` 时取生效起始日最新者；非法 `include_historical` MUST 报 `INVALID_FILTER`。

#### Scenario: 多版本语料仅现行有效只回现行版本，include_historical 取回历史版本并标注生效区间
- **WHEN** 运行 `node scripts/test-serious-text-stories.mjs --story us-st-time-validity --scenario acc-st-validity-1`
- **THEN** 输出 `pass us-st-time-validity.acc-st-validity-1: …` 并退出 0；`preset=effective-only` 检索「合同」只命中现行版本 `statute:demo:1:v2021`（`total=1`），命中带 `validity_status=effective`、`validity_label=现行有效`、`caliber.validity=effective`、`caliber.validity_label=现行有效`、`is_current=true`；`include_historical=true` 取回 2 个版本，历史版本 `statute:demo:1:v1999` 标 `is_historical=true` / `version_status=historical`，带 `effective_from=1999-10-01`、`effective_to=2021-01-01`，`effective_interval.label` 含「1999-10-01」与「2021-01-01」；现行版本区间为 `2021-01-01` 起

### Requirement: 未标注效力状态的条目标为「效力未知」，不默认当作现行有效
语料中某条未标注效力状态（缺 `validity` 字段或为空白）时，系统 SHALL 将其归一化为 `unknown`，命中 MUST 显式标为「效力未知」（`validity_status=unknown`、`validity_label=效力未知`、`caliber.validity=unknown`、`caliber.validity_label=效力未知`、`validity_known=false`、`is_current=false`）；该条 MUST NOT 被默认当作现行有效，也 MUST NOT 出现在「仅现行有效」检索结果中，而 MUST 记入 `excluded_by_caliber`；缺 `validity` 的条目 MUST NOT 在普通检索时被静默丢弃。

#### Scenario: 未标注效力状态条目标为效力未知且不被仅现行有效混入
- **WHEN** 运行 `node scripts/test-serious-text-stories.mjs --story us-st-time-validity --scenario acc-st-validity-2`
- **THEN** 输出 `pass us-st-time-validity.acc-st-validity-2: …` 并退出 0；普通检索返回未标注效力条目且 `validity_status=unknown`、`validity_label=效力未知`、`caliber.validity=unknown`、`caliber.validity_label=效力未知`、`validity_known=false`、`is_current=false`；`preset=effective-only` 检索只命中现行有效条目 `statute:known:2`（`total=1`），不混入效力未知条目且 `excluded_by_caliber>=1`

### Requirement: 故事场景判据以真实实现的可复跑探针为证据
`scripts/test-serious-text-stories.mjs` SHALL 直接加载并调用本仓真实实现（`lib/legal-text-caliber.js` 的 `validateCorpus` 与 `searchLegalText`）执行场景判据；任一断言不成立 MUST 具名 fail 非零退出。change `acceptance.yaml` MUST 以 `command-succeeds` 绑定 `acc-st-validity-1` / `acc-st-validity-2`，且与蓝图 `links.changes` 双侧登记。

#### Scenario: 两条场景判据可复跑且声明校验通过
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs serious-text-time-validity-evidence` 与两条探针命令
- **THEN** 声明校验输出 `serious-text-time-validity-evidence: 2 scenario declaration(s) valid`，两条探针均输出 `pass us-st-time-validity.acc-st-validity-1` / `pass us-st-time-validity.acc-st-validity-2` 并退出 0