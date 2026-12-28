---
lane: fix
stories:
  - us-ss-batch-review
---

# Change: sentiment-analysis-batch-review-evidence

## Why

`sentiment-analysis` 蓝图的 `us-ss-batch-review`（按批次回查历史评分——复核者希望按批次浏览历史评分并翻页回查，一周后复盘某批评论能整批复现，当前 `status: draft`）在蓝图里没有 `links.changes`、没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描持续把它列为 story gap。

按批次回查的实现本体已在兄弟仓 `fd-sentiment` 落地：评分记录落 `batch_id`（`score_batch` 可显式指定 batch_id，未指定时任务/离线批次自动生成；单篇 `score_document` 保持 `batch_id: null`），并新增真实 MCP 工具 `list_score_batches`（按 batch_id 分组、最新在前分页，返回 `count`/`total`/`has_more`/`unbatched_count`）与 `get_score_batch`（一个 batch_id 整批取回成员，分页、每条带 `as_of` 与逐字 `evidence_spans`；批次不存在 `found=false` 不返回空成员）；`list_scores` 支持 `batch_id` 过滤；`/review` 历史评分回查页按批次分组分页浏览、可点进批次详情按页取回整批成员、不存在的批次明示 404。本仓库侧此前缺的是可复跑的验收探针、工具面/能力登记口径与 story-evidence 载体。

本 change 补齐验收证据与登记口径：新增真跑探针与 `test-sentiment-analysis-stories.mjs` 的两条场景映射，在 `market-annotations.json` 登记 `list_score_batches` / `get_score_batch` 并在 `list_scores` 声明「时间窗筛选是独立维度、不冒充按批次回查」，在 `web/public/domains.json` 与镜像副本登记 sentiment 能力的按批次浏览与 `/review` 回查页，补齐 story-evidence change、场景声明与蓝图 `links.changes` 双侧登记；不把故事 `status` 手改成 verified。

## Stories

- `us-ss-batch-review` — 按批次回查历史评分（r-reviewer / r-analyst）。

## What Changes

1. 新增 `scripts/sentiment-batch-review-probe.py`：真跑兄弟仓 `fd-sentiment` 的真实 MCP 工具面与真实 ASGI `/review` 路由（临时 SQLite、不触网、FakeLLM 仅替换模型客户端），覆盖 `acc-ss-review-1`（批次分组/翻页/按 batch_id 整批取回）与 `acc-ss-review-2`（`list_scores` 按 doc_id、prompt_version、since–until 回查返回 count+items 且每条带 as_of 与逐字 evidence_spans；时间窗筛选与批次回查是两个独立维度）。
2. `scripts/test-sentiment-analysis-stories.mjs`：新增 `batchReviewProbe()` 与 `us-ss-batch-review.acc-ss-review-1` / `us-ss-batch-review.acc-ss-review-2` 两条检查映射，同时断言登记口径（market-annotations 声明 + 两份 domains.json 的 sentiment 能力描述）。
3. `market-annotations.json`：在 `fd-sentiment` 注解下新增 `get_score_batch` 与 `list_score_batches` 两个工具注解（五语 + canonical brief），更新 `list_scores` brief/五语摘要（声明 `batch_id` 过滤、时间窗筛选独立且不冒充按批次回查），并在服务 canonical brief 中登记批次回查工具。
4. `web/public/domains.json` 与 `facet/web/public/domains.json`：同步更新 `capabilities[sentiment]` 的 `description` / `description_en`，登记批量评分记录落 `batch_id`、结果可在 `/review` 回查页按批次分组分页浏览并用一个 `batch_id` 整批取回、`list_scores` 的筛选维度独立不冒充按批次回查。
5. 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明，覆盖 `us-ss-batch-review.acc-ss-review-1` 与 `us-ss-batch-review.acc-ss-review-2`。
6. 新增 `specs/sentiment-analysis-evidence/spec.md`：补充 `us-ss-batch-review` 的证据口径规格增量（两条场景的真跑判据 + 声明与蓝图双侧登记）。
7. `product-blueprints/sentiment-analysis.yaml`：为 `us-ss-batch-review` 登记 `links.changes: [sentiment-analysis-batch-review-evidence]`，version 10→11 并追加 history 说明；故事正文、acceptance 与 `status: draft` 保持不变。
8. 新增 `tasks.md` / `tasks.yaml`：记录本 change 的收口任务与可执行验证判据。

## 判据口径

- `acc-ss-review-1`（打开回查页查看历史评分列表 → 列表按批次分组、可翻页，且每个批次成员可用一个批次标识整批取回）：探针先经真实 `score_batch` 建两个显式批次（`review-batch-a` 2 条、`review-batch-b` 3 条，as_of 跨月/跨日）并经 `score_document` 建 1 条未分批记录；`list_score_batches` 分页返回 `total=2`/`count`/`has_more`/`unbatched_count=1`，批次最新在前且每个批次带 `score_count`/首末评分时间/`prompt_versions`/`models` 且不塞成员明细；`get_score_batch` 与 `list_scores(batch_id=...)` 用同一个 `batch_id` 整批取回全部成员，每条带 `as_of` 与逐字 `evidence_spans`，不存在批次 `found=false` 且不返回 `items`/`count`；真实 ASGI 应用上 `GET /review?page=1&per_page=1`、`page=2` 按批次分组分页（`data-total="2"`、`data-total-pages="2"`、next/prev 链接、未分批单列），沿第 1 页批次卡片的 `batch-open` 链接请求 `/review?batch_id=review-batch-b&member_page=1&member_per_page=20` 得到该批全部 3 条成员与 `evidence-span`；批次成员 2 条/页翻页两页合计等于整批 3 条；不存在批次 404 且明示缺失；全程只读零模型调用。
- `acc-ss-review-2`（用 `list_scores` 按 doc_id、prompt_version、since/until 回查 → 返回 count 与 items，每条带 as_of 与 evidence_spans；时间窗筛选不冒充按批次回查）：`list_scores(doc_id)`、`list_scores(prompt_version)`、`list_scores(since, until)` 均返回 `count` 与 `items`，每条含 `as_of` 与逐字 `evidence_spans`（`quote` 等于原文切片且带 `char_start`/`char_end`），不存在的 doc_id / prompt_version 返回 0 条空集合；同时断言时间窗结果跨 2 个批次且混入未分批记录、顶层无批次分组字段（分组只由 `list_score_batches` 承担），12-15 窗口只截到批次 B 的 2/3 条、12-01 窗口只截到批次 A 的 1/2 条，而同 `batch_id` 的 `get_score_batch` 仍整批取回全部 3/2 条，`batch_id × 时间窗` 取交集得到 2 条——时间窗筛选与批次回查是两个独立维度。

## 非目标

- 不在本包内重写兄弟仓 `fd-sentiment` 的 `batch_id` 落库、`list_score_batches` / `get_score_batch` 工具或 `/review` 页面实现；探针只真跑并核验其行为。
- 不改 `server.js` / `lib/rbac-host-routes.js` / `rbac/services/facet-host.json` 等热点或生成文件（上一次落地因与最新 main 在这些文件冲突而失败；本包不改这些文件，按能力页 `/review` 与 MCP 工具面完成验收）。
- 不改 `product-blueprints/sentiment-analysis.yaml` 的 story 正文、acceptance 与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）。

## Impact

- 文档/规格：`openspec/changes/sentiment-analysis-batch-review-evidence/*`、`product-blueprints/sentiment-analysis.yaml`（links + version 11 / history）。
- 声明面：`market-annotations.json`（fd-sentiment 工具注解）、`web/public/domains.json` 与 `facet/web/public/domains.json` 的 sentiment 能力描述（两副本保持一致）。
- 验证：`scripts/sentiment-batch-review-probe.py`（新增）、`scripts/test-sentiment-analysis-stories.mjs`（新增两条场景映射）。