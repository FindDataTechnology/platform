---
lane: fix
stories:
  - us-ss-correction-feedback
---

# Change: sentiment-analysis-correction-feedback-evidence

## Why

`sentiment-analysis` 蓝图的 `us-ss-correction-feedback`（错分可提交纠错，进复核队列而不是直接改分——复核者希望把判错的条目连同理由提交为纠错样本，让纠错沉淀为口径改进的输入，历史评分不被静默改写，当前 `status: draft`）在蓝图里没有 `links.changes`、没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描持续把它列为 story gap。

错分纠错队列的实现本体已在兄弟仓 `fd-sentiment` 落地：`corrections.py` 与 MCP 工具 `submit_correction`（按 `score_id` 或 `doc_id` 提交必填 `reason` 与 `expected_caliber`，进 `queue=corrections`、`status=pending`，返回 `correction_id`、原评分快照 `original_score` 与 `score_record_modified=false`）、`list_corrections`（按 `doc_id`/`score_id`/`status` 过滤查看复核队列）、`review_correction`（`accepted`/`rejected` 处置只更新纠错状态、备注与处理时间）、以及 `get_score` 带回关联纠错记录 `corrections` 与 `correction_count`；提交与处理纠错都不写 `scores` 表、不重打分。本仓库侧此前缺的是可复跑的验收探针、工具面/能力登记口径与 story-evidence 载体。

本 change 补齐验收证据与登记口径：新增真跑探针与 `test-sentiment-analysis-stories.mjs` 的两条场景映射，在 `market-annotations.json` 登记 `submit_correction` / `list_corrections` / `review_correction` 并补全 `get_score` 注解（带回关联纠错与处理状态），补齐 story-evidence change、场景声明与蓝图 `links.changes` 双侧登记；不把故事 `status` 手改成 verified。

## Stories

- `us-ss-correction-feedback` — 错分可提交纠错，进复核队列而不是直接改分（r-reviewer / r-eval）。

## What Changes

1. 新增 `scripts/sentiment-correction-feedback-probe.py`：真跑兄弟仓 `fd-sentiment` 的真实 MCP 工具面（`score_document` / `submit_correction` / `list_corrections` / `review_correction` / `get_score`，临时 SQLite、不触网、FakeLLM 仅替换模型客户端），覆盖 `acc-ss-corr-1`（提交错分纠错样本进复核队列 pending 且原评分记录不被改写）与 `acc-ss-corr-2`（查看某条历史评分能找到关联纠错记录与处理状态）。
2. `scripts/test-sentiment-analysis-stories.mjs`：新增 `sentToolBrief()` 与 `correctionProbe()` 以及 `us-ss-correction-feedback.acc-ss-corr-1` / `us-ss-correction-feedback.acc-ss-corr-2` 两条检查映射，同时断言 `market-annotations.json` 的 `submit_correction` / `list_corrections` / `review_correction` / `get_score` 注解口径。
3. `market-annotations.json`：在 `fd-sentiment` 注解下新增 `submit_correction`、`list_corrections`、`review_correction` 三个工具注解（五语 + canonical brief），并更新 `get_score` 注解（带回关联纠错 `corrections` / `correction_count` 与处理状态）。
4. 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明，覆盖 `us-ss-correction-feedback.acc-ss-corr-1` 与 `us-ss-correction-feedback.acc-ss-corr-2`。
5. 新增 `specs/sentiment-analysis-evidence/spec.md`：补充 `us-ss-correction-feedback` 的证据口径规格增量（两条场景的真跑判据 + 声明与蓝图双侧登记）。
6. `product-blueprints/sentiment-analysis.yaml`：为 `us-ss-correction-feedback` 登记 `links.changes: [sentiment-analysis-correction-feedback-evidence]`，version 11→12 并追加 history 说明；故事正文、acceptance 与 `status: draft` 保持不变。
7. 新增 `tasks.md` / `tasks.yaml`：记录本 change 的收口任务与可执行验证判据。

## 判据口径

- `acc-ss-corr-1`（某条评分被复核者判为错分 → 提交纠错（条目 id + 理由 + 期望口径）→ 进复核队列，原评分记录不被改写）：探针经真实 `score_document` 落一条评分（临时 SQLite），直连 SQLite 取 `scores` 原始行作为基线；经 `submit_correction(score_id, reason, expected_caliber)` 提交纠错，断言响应 `created=true`、`queue=corrections`、`status=pending`、`correction_id` 形如 `corr-*`、`score_id`/`doc_id` 绑定正确、理由与期望口径原样保存、`score_record_modified=false` 且 `original_score` 冻结原分/档位/逐字证据；`list_corrections(status=pending)` 能查到该队列项；不存在的 `score_id` 报 `not_found`、空理由报 `invalid_input` 且不落队列行；全程直连 SQLite 逐列比对 `scores` 原始行、评分条数与模型调用次数均不变。
- `acc-ss-corr-2`（纠错队列里有待处理与已处理样本 → 查看某条历史评分 → 能找到关联的纠错记录与处理状态）：探针先落两条历史评分，在同一评分上提交两条纠错（一条按 `score_id`、一条按 `doc_id`）、另一条评分提交一条；经 `review_correction` 处置 `accepted` 与 `rejected`，断言只更新纠错状态、备注与 `resolved_at`，`pending` 队列只剩待处理项；`get_score(doc_id)` 找回原评分且原字段（`score`/`band`/`confidence`/`evidence_spans`/`as_of`/`scored_at`/`prompt_version`/`model`）不变，`correction_count=2`，关联纠错记录带处理状态（`accepted`、`pending`）与理由/期望口径；另一条评分带回 `rejected` 的关联纠错；提交/处理/回查全程未改写任何 `scores` 原始行、未新增评分、未触发模型调用；不存在评分返回 `found=false`。

## 非目标

- 不在本包内重写兄弟仓 `fd-sentiment` 的纠错队列实现或 MCP 工具（探针只真跑并核验其行为）。
- 不改 `server.js` / `lib/rbac-host-routes.js` / `rbac/services/facet-host.json` 等热点或生成文件（上一次落地因与最新 main 在这些文件冲突而失败；本包不改这些文件，按 MCP 工具面完成验收）。
- 不改 `product-blueprints/sentiment-analysis.yaml` 的 story 正文、acceptance 与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；仅登记 `links.changes` 与 version/history。

## Impact

- 文档/规格：`openspec/changes/sentiment-analysis-correction-feedback-evidence/*`、`product-blueprints/sentiment-analysis.yaml`（links + version 12 / history）。
- 声明面：`market-annotations.json`（fd-sentiment 纠错队列三个工具注解 + `get_score` 注解更新）。
- 验证：`scripts/sentiment-correction-feedback-probe.py`（新增）、`scripts/test-sentiment-analysis-stories.mjs`（新增两条场景映射）。