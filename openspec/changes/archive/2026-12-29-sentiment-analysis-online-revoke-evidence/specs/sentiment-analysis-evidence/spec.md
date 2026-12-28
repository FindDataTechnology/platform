# sentiment-analysis-evidence Specification

## Purpose

sentiment-analysis 蓝图的 `us-ss-economy-online-revoke`（在线吊销一条评分记录：复核者确认某条已落库评分判错后，按 `doc_id` 附理由在线撤回，下游回查立刻看到撤回态而不是旧分）的场景证据契约：以 `scripts/sentiment-revoke-probe.py` 真跑兄弟仓 `fd-sentiment` 的真实 MCP 工具面为证据，约束撤回保留原始分与撤回理由两条历史且不改写原评分行、`list_scores` 默认隐藏撤回记录并在 `include_revoked=true` 时可按原样回查、已撤回记录按 `doc_id` 取回时明示撤销态与撤回时间且不把旧分当现行分，并由 `acceptance.yaml` 场景声明与蓝图 `links.changes` 双侧登记；故事 `status` 保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定。

## ADDED Requirements

### Requirement: 在线撤回评分保留原始分与撤回理由两条历史且原评分记录不被改写
sentiment-analysis 蓝图的 `us-ss-economy-online-revoke` SHALL 以 `scripts/sentiment-revoke-probe.py` 真跑兄弟仓 `fd-sentiment` 的真实 MCP 工具面（`score_document` / `revoke_score` / `list_scores`，临时 SQLite、不触网、FakeLLM 仅替换模型客户端）为证据：复核者以 `doc_id` 附理由撤回一条已落库评分后，记录 MUST 进入撤回态并保留原始分与撤回理由两条历史，原 `scores` 行 MUST NOT 被改写，`list_scores` MUST 默认隐藏撤回记录并在 `include_revoked=true` 时可回查。

#### Scenario: 按 doc_id 附理由撤回后进入撤回态且 list_scores 默认隐藏
- **GIVEN** 一条经真实 `score_document` 落库的评分记录（带 `id`、`score`/`band`/`confidence`、`evidence_spans`、`as_of`），直连临时 SQLite 取 `scores` 原始行作为基线
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-economy-online-revoke --scenario acc-ss-revoke-1`
- **THEN** 退出 0 并输出 `pass us-ss-economy-online-revoke.acc-ss-revoke-1`：`revoke_score(doc_id, reason, reviewer)` 返回 `revoked=true`、`status=revoked`、`created=true`、`revocation_id` 形如 `rev-*`、`revoked_at` 非空、`score_record_modified=false`，`original_score` 冻结原分/档位/置信度/逐字证据/`as_of`，`history` 两条为 `["score","revocation"]`（原始分快照 + 带理由与撤回时间的撤回记录）；`scores` 原始行逐列不变、评分条数不变、`score_revocations` 仅追加 1 条并保留理由/复核者/`original_json` 快照；`list_scores(doc_id)` 与全量默认查询 count/total 均为 0，`include_revoked=true` 回查到 1 条且带撤回态/时间/理由/标识与原始 `evidence_spans`/`as_of`；重复撤回幂等且不再新增行；全程模型调用保持 1 次

### Requirement: 已撤回记录按 doc_id 取回明示撤销态且不把旧分当现行分
sentiment-analysis 蓝图的 `us-ss-economy-online-revoke` SHALL 以真实 `get_score` / `list_scores` MCP 输出证明已撤回记录的取回语义：下游再次按 `doc_id` 取回 MUST 明示撤销态与撤回时间，MUST NOT 回退成 `found=false`，也 MUST NOT 把旧分当作现行分返回。

#### Scenario: 已撤回记录再次取回明示撤销态与撤回时间
- **GIVEN** 临时 SQLite 中两条评分：`rev-doc-2` 已被 `revoke_score` 撤回，`active-doc-2` 保持现行
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-economy-online-revoke --scenario acc-ss-revoke-2`
- **THEN** 退出 0 并输出 `pass us-ss-economy-online-revoke.acc-ss-revoke-2`：`get_score(doc_id=rev-doc-2)` 返回 `found=true`、`status=revoked`、`revoked=true`、`score_withdrawn=true`、`revoked_at` 与撤回返回一致、`revocation_reason`/`reason`/`revocation_id` 保留；顶层无 `score`/`band`/`confidence` 且 `current_score=null`，旧分只在 `original_score`（含原 `evidence_spans` 与 `as_of`）与 `history` 两条记录中可回查；再次取回结果一致；未撤回的 `active-doc-2` 仍返回现行分（`revoked=false`、`status=active`）；真不存在的 `doc_id` 仍返回 `found=false`；`list_scores` 默认只剩现行记录、`include_revoked=true` 可回查两条；撤回与回查不调用模型（模型调用保持 2 次）

### Requirement: 场景声明与蓝图双侧登记
`sentiment-analysis-online-revoke-evidence` SHALL 在 `acceptance.yaml` 声明 `us-ss-economy-online-revoke` 的 2 条 dotted 场景，并在蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`；`market-annotations.json` MUST 登记 `revoke_score` 注解并声明 `list_scores` 的 `include_revoked` 与 `get_score` 的撤销态/撤回时间/不把旧分当现行分口径。

#### Scenario: 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs sentiment-analysis-online-revoke-evidence`
- **THEN** 退出 0，2 条 dotted 场景声明（`us-ss-economy-online-revoke.acc-ss-revoke-1`、`us-ss-economy-online-revoke.acc-ss-revoke-2`）valid；`product-blueprints/sentiment-analysis.yaml` 的 `us-ss-economy-online-revoke` 的 `links.changes` 含 `sentiment-analysis-online-revoke-evidence`，且 `status` 仍为 draft