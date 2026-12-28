---
lane: fix
stories:
  - us-ss-economy-online-revoke
---

# Change: sentiment-analysis-online-revoke-evidence

## Why

`sentiment-analysis` 蓝图的 `us-ss-economy-online-revoke`（在线吊销一条评分记录：复核者确认某条已落库评分判错后，按 `doc_id` 附理由在线撤回，下游回查立刻看到撤回态而不是旧分，当前 `status: draft`）在蓝图里没有 `links.changes`、没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描持续把它列为 story gap（acceptance 2 条：`acc-ss-revoke-1`、`acc-ss-revoke-2`）。

在线撤回的实现本体已在兄弟仓 `fd-sentiment` 落地：`fd_sentiment/revocations.py` 与 MCP 工具 `revoke_score`（按 `doc_id` 或 `score_id` 附必填 `reason` 撤回，记录落 `score_revocations` 表并保留 `original_json` 原始分快照，返回 `revoked=true` / `status=revoked` / `revocation_id` / `revoked_at` / `original_score` / `history` 两条记录 `["score","revocation"]` / `score_record_modified=false`；重复撤回幂等）、`list_scores`（默认隐藏已撤回记录，`include_revoked=true` 时回查并带撤回态/时间/理由/标识）、`get_score`（对已撤回记录返回 `found=true`、`status=revoked`、`revoked_at`、`score_withdrawn=true`，顶层不返回 `score`/`band`/`confidence`，旧分只在 `original_score` / `history` 中）。本仓库侧的真跑探针 `scripts/sentiment-revoke-probe.py`、`scripts/test-sentiment-analysis-stories.mjs` 的两条场景映射与 `market-annotations.json` 的工具注解已在前序落地中进入基线；此前缺的是 story-evidence 载体 change 与蓝图 `links.changes` 双侧登记。

本 change 只补齐收口证据载体与双侧登记：新增 `acceptance.yaml` 声明 2 条 `command-succeeds` 场景、规格增量与提案/任务记录，并在 `product-blueprints/sentiment-analysis.yaml` 为故事登记 `links.changes: [sentiment-analysis-online-revoke-evidence]`（version 12→13）；不重复实现撤回能力、不改动兄弟仓、不把故事 `status` 手改成 verified。

## Stories

- `us-ss-economy-online-revoke` — 在线吊销一条评分记录：复核后结论可撤回（r-reviewer / r-analyst）。

## What Changes

1. 新增 `openspec/changes/sentiment-analysis-online-revoke-evidence/acceptance.yaml`：2 条 `command-succeeds` 场景声明，覆盖 `us-ss-economy-online-revoke.acc-ss-revoke-1` 与 `us-ss-economy-online-revoke.acc-ss-revoke-2`，`target` 指向 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-economy-online-revoke --scenario <id>`，`expect: "pass"`。
2. 新增 `specs/sentiment-analysis-evidence/spec.md`：补充 `us-ss-economy-online-revoke` 的证据口径规格增量（两条场景的真跑判据 + 声明与蓝图双侧登记）。
3. `product-blueprints/sentiment-analysis.yaml`：为 `us-ss-economy-online-revoke` 登记 `links.changes: [sentiment-analysis-online-revoke-evidence]`，version 12→13 并追加 history 说明；故事正文、acceptance 与 `status: draft` 保持不变。
4. 新增 `tasks.md` / `tasks.yaml`：记录本 change 的收口任务与可执行验证判据。
5. 复核（不改动）既有真跑资产：`scripts/sentiment-revoke-probe.py`、`scripts/test-sentiment-analysis-stories.mjs` 的 `revokeProbe()` 与两条场景映射、`market-annotations.json` 的 `revoke_score` / `list_scores` / `get_score` 注解口径，以及 `score_document` → `revoke_score` → `list_scores` → `get_score` 的真实 MCP 工具面行为。

## 判据口径

- `acc-ss-revoke-1`（一条已有 `as_of` 与 `evidence_spans` 的评分记录 → 复核者以该 `doc_id` 提交撤回并附理由 → 进入撤回态并保留原始分与撤回理由两条历史；`list_scores` 默认不返回撤回记录，显式 `include_revoked` 时可回查）：探针经真实 `score_document` 在临时 SQLite 落一条评分并直连 SQLite 取 `scores` 原始行作为基线；经 `revoke_score(doc_id, reason, reviewer)` 撤回，断言 `revoked=true` / `status=revoked` / `created=true` / `already_revoked=false`、`doc_id` 与 `score_id` 对应、理由与复核者原样保留、`revoked_at` 非空、`revocation_id` 形如 `rev-*`、`score_record_modified=false`、`original_score` 冻结原分/档位/置信度/`evidence_spans`/`as_of`、`history` 顺序为 `["score","revocation"]`（前一条为原始分快照，后一条为带 `reason`/`recorded_at`/`revocation_id` 的撤回记录）；直连 SQLite 逐列比对 `scores` 原始行不变且评分条数不变、`score_revocations` 仅追加 1 条且保留 `reason`/`reviewer`/`revoked_at`/`original_json` 快照；`list_scores(doc_id)` 与 `list_scores({})` 默认 count/total 均为 0，`list_scores(doc_id, include_revoked=true)` 回查 1 条并带 `revoked=true`/`status=revoked`/`revoked_at`/`revocation_reason`/`revocation_id` 与原始 `evidence_spans`/`as_of`；重复撤回幂等返回既有 `revocation_id` 且不再新增行；全程模型调用保持 1 次。
- `acc-ss-revoke-2`（一条已被撤回的记录 → 下游再次按 `doc_id` 取回 → 明示撤销态与撤回时间，不回退成「查无此记录」，也不把旧分当现行分返回）：探针落两条评分（`rev-doc-2` 被撤回、`active-doc-2` 保持现行），`get_score(doc_id=rev-doc-2)` 断言 `found=true`、`status=revoked`、`revoked=true`、`score_withdrawn=true`、`revoked_at` 等于撤回返回时间、`revocation_reason`/`reason`/`revocation_id` 保留；顶层不出现 `score`/`band`/`confidence` 且 `current_score=null`；旧分只在 `original_score`（含原 `evidence_spans` 与 `as_of`）与 `history` 中可见；再次取回结果一致；未撤回的 `active-doc-2` 仍返回现行分且 `revoked=false`/`status=active`；真不存在的 `doc_id` 仍返回 `found=false`（不与撤回态混淆）；`list_scores` 默认只剩 `active-doc-2`、`include_revoked=true` 两条都能回查；撤回与回查不调用模型（模型调用保持 2 次）。

## 非目标

- 不在本包内重写兄弟仓 `fd-sentiment` 的撤回实现或 MCP 工具（探针只真跑并核验其行为）。
- 不在本包改动 `scripts/sentiment-revoke-probe.py`、`scripts/test-sentiment-analysis-stories.mjs`、`market-annotations.json`（前序已落基线且复跑通过）。
- 不改 `product-blueprints/sentiment-analysis.yaml` 的 story 正文、acceptance 与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；仅登记 `links.changes` 与 version/history。

## Impact

- 文档/规格：`openspec/changes/sentiment-analysis-online-revoke-evidence/*`、`product-blueprints/sentiment-analysis.yaml`（links + version 13 / history）。
- 验证：复用既有 `scripts/sentiment-revoke-probe.py` 与 `scripts/test-sentiment-analysis-stories.mjs` 两条场景映射，无需新增可执行文件。