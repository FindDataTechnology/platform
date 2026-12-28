# sentiment-analysis-evidence Specification

## Purpose

sentiment-analysis 蓝图 `us-ss-batch-review`（按批次回查历史评分——复核者希望按批次浏览历史评分并翻页回查，一周后复盘某批评论能整批复现）的验收证据契约：以 `scripts/sentiment-batch-review-probe.py`（经 `scripts/test-sentiment-analysis-stories.mjs` 调用）真跑兄弟仓 `fd-sentiment` 的真实 MCP 工具面与 `/review` 回查页（临时 SQLite、不触网、FakeLLM 仅替换模型客户端）；批次列表按批次分组分页、未分批单列，每个批次可用一个 `batch_id` 整批取回成员且 `/review` 页可翻页整批查看；`list_scores` 按 `doc_id`、`prompt_version`、`since/until` 回查返回 `count` 与 `items` 且每条带 `as_of` 与逐字 `evidence_spans`，时间窗筛选与批次回查是两个独立维度不互相冒充；`acceptance.yaml` 声明 2 条 dotted 场景并与蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`。

## ADDED Requirements

### Requirement: 历史评分按批次分组、可翻页且可用一个 batch_id 整批取回
sentiment-analysis 蓝图的 `us-ss-batch-review` SHALL 以 `scripts/sentiment-batch-review-probe.py` 真跑兄弟仓 `fd-sentiment` 的真实 MCP 工具面与 `/review` 回查页（临时 SQLite、不触网、FakeLLM 仅替换模型客户端）为证据：评分记录落 `batch_id`，批次列表按批次分组分页、未分批单列，每个批次可用一个 `batch_id` 整批取回成员且 `/review` 页可翻页整批查看。

#### Scenario: 两个批次加一条未分批记录：批次列表分页、batch_id 整批取回、/review 页可翻页
- **GIVEN** 经真实 `score_batch` 建两个显式 batch_id 的批次（`review-batch-a` 2 条、`review-batch-b` 3 条，as_of 跨日/跨月）并经 `score_document` 建 1 条未分批记录
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-batch-review --scenario acc-ss-review-1`
- **THEN** 退出 0 并输出 `pass us-ss-batch-review.acc-ss-review-1`：`list_score_batches(limit/offset)` 返回 `total=2`、`unbatched_count=1`、最新批次在前，`limit=1` 两页覆盖两个不同批次且 `has_more` 正确；`get_score_batch(batch_id=...)` 与 `list_scores(batch_id=...)` 整批取回成员且每条带 `as_of` 与逐字 `evidence_spans`，不存在批次 `found=false` 不返回成员；真实 ASGI 应用 `GET /review?page=1&per_page=1` / `page=2` 按批次分组分页（`data-total="2"`、`data-total-pages="2"`、next/prev 链接、未分批单列），沿 `batch-open` 链接取到该批全部 3 条成员，批次成员 2 条/页两页合计等于整批 3 条，不存在批次 404 明示缺失

### Requirement: list_scores 按 doc_id、prompt_version、since/until 回查且时间窗不冒充按批次回查
sentiment-analysis 蓝图的 `us-ss-batch-review` SHALL 以真实 `list_scores` 输出证明筛选维度：`doc_id`/`prompt_version`/`since`/`until` 过滤返回 `count` 与 `items`，每条带 `as_of` 与逐字 `evidence_spans`；`market-annotations.json` MUST 登记批次工具并声明时间窗筛选是独立维度。

#### Scenario: 按 doc_id、prompt_version、since/until 回查返回 count 与 items 且每条带 as_of 与 evidence_spans
- **GIVEN** 两个批次的 5 条记录与 1 条未分批记录（as_of 分别为 2026-12-01、2026-11-20、2026-12-15×2、2026-12-28、2026-12-10）
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-batch-review --scenario acc-ss-review-2`
- **THEN** 退出 0 并输出 `pass us-ss-batch-review.acc-ss-review-2`：`list_scores` 按 `doc_id`、`prompt_version`、`since/until` 过滤均返回 `count` 与 `items`，每条带 `as_of` 与逐字 `evidence_spans`（`quote` 等于原文切片且带 `char_start`/`char_end`），不存在的 `doc_id`/`prompt_version` 返回 0 条空集合；时间窗结果跨 2 个批次且混入未分批记录、顶层无批次分组字段，12-15 窗口只截到批次 B 的 2/3 条、12-01 窗口只截到批次 A 的 1/2 条，而同 `batch_id` 的 `get_score_batch` 整批取回 2/3 条，`batch_id × 时间窗` 取交集得到 2 条——时间窗筛选与批次回查是两个独立维度；零模型调用

### Requirement: us-ss-batch-review 场景声明与蓝图双侧登记
`sentiment-analysis-batch-review-evidence` SHALL 在 `acceptance.yaml` 声明 `us-ss-batch-review` 的 2 条 dotted 场景，并在蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`；`market-annotations.json` 与两份 `domains.json` 的 sentiment 能力描述 MUST 登记批次标识与 `/review` 按批次浏览口径。

#### Scenario: us-ss-batch-review 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs sentiment-analysis-batch-review-evidence`
- **THEN** 退出 0，2 条 dotted 场景声明（`us-ss-batch-review.acc-ss-review-1`、`us-ss-batch-review.acc-ss-review-2`）valid；`product-blueprints/sentiment-analysis.yaml` 的 `us-ss-batch-review` 的 `links.changes` 含 `sentiment-analysis-batch-review-evidence`，且 `status` 仍为 draft