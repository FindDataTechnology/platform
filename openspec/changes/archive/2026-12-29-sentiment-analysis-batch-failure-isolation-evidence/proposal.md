---
lane: fix
stories:
  - us-ss-batch-failure-isolation
---

# Change: sentiment-analysis-batch-failure-isolation-evidence

## Why

`sentiment-analysis` 蓝图的 `us-ss-batch-failure-isolation`（批量评分里单条失败不拖垮整批，当前 `status: draft`）实现与真跑探针已经落地（`scripts/sentiment-batch-isolation-probe.py` 与 `scripts/test-sentiment-analysis-stories.mjs` 的 `us-ss-batch-failure-isolation.acc-ss-isolation-1` / `acc-ss-isolation-2` 映射均在基线），但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此持续把它列为 story gap。

本 change 只做验收收口：对照两条 Given/When/Then 场景核验当前行为，补齐 story-evidence change、场景声明与蓝图侧 `links.changes` 双侧登记，不重复实现或重构兄弟仓 `fd-sentiment` 的批量打分/重试工具，也不把故事 `status` 手改成 verified。

## Stories

- `us-ss-batch-failure-isolation` — 批量评分里单条失败不拖垮整批（r-analyst / r-agent）。

## What Changes

1. 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明，覆盖 `us-ss-batch-failure-isolation.acc-ss-isolation-1` 与 `us-ss-batch-failure-isolation.acc-ss-isolation-2`，target 指向 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-batch-failure-isolation --scenario <id>`，expect 为 `pass`。
2. 新增 `specs/sentiment-analysis-evidence/spec.md`：补充 `us-ss-batch-failure-isolation` 的证据口径规格增量（两条场景的真跑判据 + 声明与蓝图双侧登记）。
3. `product-blueprints/sentiment-analysis.yaml`：为 `us-ss-batch-failure-isolation` 登记 `links.changes: [sentiment-analysis-batch-failure-isolation-evidence]`，version 8→9 并追加 history 说明；故事正文、acceptance 与 `status: draft` 保持不变。
4. 新增 `tasks.md` / `tasks.yaml`：记录本 change 的收口任务与可执行验证判据。

## 判据口径

- `acc-ss-isolation-1`（一批 100 条含 3 条超长文本与 97 条正常文本 → 提交 `score_batch` → 97 条出分，3 条进 failed 并带各自失败原因，total/ok/failed 计数与实际一致）：`scripts/sentiment-batch-isolation-probe.py` 真跑兄弟仓 `fd-sentiment` 的真实批量打分实现（`score_batch` / `scoring` / `storage.Store` / `tasks.TaskStore`），只以 FakeLLM 替身替换模型客户端；97 条正常文本返回合法 `evidence_spans`（逐字子串），3 条无标点单段超长文本（15000/18000/21000 字符）触发网关 413 拒收并各带不同失败原因（含「超长」与实际字符数）；断言 `total=100`/`ok=97`/`failed=3`/`skipped=0`、逐条状态计数一致、97 条 ok 均带 score/band/confidence/verbatim evidence_spans 与 as_of、3 条 failed 不带分数记录、任务状态如实为 `failed` 且 `counts={pending:0,ok:97,failed:3}`、模型调用 100 次（失败不短路）。
- `acc-ss-isolation-2`（上一步 `task_id` → `retry_failed` 只重跑失败项 → 已 ok 项计入 `skipped_already_ok` 不重复打分；重跑后计数更新且原 ok 结果不变）：经真实 MCP 工具面（`fastmcp.Client` + `build_server`）调用 `retry_failed` 与 `get_task_status`（临时 SQLite 落库、不触网）；断言 `skipped_already_ok=97`、`remaining=[]`、`remaining_counts={failed:0,pending:0}`、`status=completed`，重跑结果仅 3 条失败项且全部 ok（`total=3 ok=3 failed=0`），重试期间模型只被这 3 条调用（`len(retry_llm.calls)==3` 且 doc_id 恰为 `long-1/2/3`），`get_task_status` 更新为 `completed`、`progress=100/100`、`counts={pending:0,ok:100,failed:0}`，分数库共 100 条，原 97 条 ok 的分数记录与任务条目逐条不变。

## 非目标

- 不修改兄弟仓 `fd-sentiment` 的实现、不重写 `scripts/sentiment-batch-isolation-probe.py` 与 `scripts/test-sentiment-analysis-stories.mjs` 的既有判据（只核验并作为证据源引用）。
- 不改 `market-annotations.json` 的 `score_batch` / `retry_failed` 注解文案，不改其他 sentiment-analysis 故事。
- 不改 `product-blueprints/sentiment-analysis.yaml` 的 story 正文、acceptance 与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）。

## Impact

- 文档/规格：`openspec/changes/sentiment-analysis-batch-failure-isolation-evidence/*`、`product-blueprints/sentiment-analysis.yaml`（links + version 9 / history）。
- 验证：沿用既有 `scripts/sentiment-batch-isolation-probe.py` 与 `scripts/test-sentiment-analysis-stories.mjs`（无代码改动）。