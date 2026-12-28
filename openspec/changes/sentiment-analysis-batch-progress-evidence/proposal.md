---
lane: fix
stories:
  - us-ss-batch-progress
---

# Change: sentiment-analysis-batch-progress-evidence

## Why

`sentiment-analysis` 蓝图的 `us-ss-batch-progress`（批量队列的进度可见——排队、进行、完成计数不是盲盒，当前 `status: draft`）实现与真跑探针已经落地（`scripts/sentiment-batch-progress-probe.py` 与 `scripts/test-sentiment-analysis-stories.mjs` 的 `us-ss-batch-progress.acc-ss-prog-1` / `acc-ss-prog-2` 映射，sprint-20261227-222603 pkt-063 落地），但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此持续把它列为 story gap。

本 change 只做验收收口：对照两条 Given/When/Then 场景核验当前行为，补齐 story-evidence change、场景声明与蓝图侧 `links.changes` 双侧登记，不重复实现或重构兄弟仓 `fd-sentiment` 的批量任务队列与进度查询工具，也不把故事 `status` 手改成 verified。

## Stories

- `us-ss-batch-progress` — 批量队列的进度可见——排队、进行、完成计数不是盲盒（r-analyst / r-agent）。

## What Changes

1. 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明，覆盖 `us-ss-batch-progress.acc-ss-prog-1` 与 `us-ss-batch-progress.acc-ss-prog-2`，target 指向 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-batch-progress --scenario <id>`，expect 为 `pass`。
2. 新增 `specs/sentiment-analysis-evidence/spec.md`：补充 `us-ss-batch-progress` 的证据口径规格增量（两条场景的真跑判据 + 声明与蓝图双侧登记）。
3. `product-blueprints/sentiment-analysis.yaml`：为 `us-ss-batch-progress` 登记 `links.changes: [sentiment-analysis-batch-progress-evidence]`，version 9→10 并追加 history 说明；故事正文、acceptance 与 `status: draft` 保持不变。
4. 新增 `tasks.md` / `tasks.yaml`：记录本 change 的收口任务与可执行验证判据。

## 判据口径

- `acc-ss-prog-1`（一批 100 条文本已提交、任务句柄已返回 → 轮询批次状态 → 返回已完成/总数/失败数三个计数，单调递增不回退）：`scripts/sentiment-batch-progress-probe.py` 真跑兄弟仓 `fd-sentiment` 的真实批量队列实现（`score_batch` / `get_task_status` 走真实 MCP 工具面，临时 SQLite、不触网，仅以 FakeLLM 替身替换模型客户端并逐条计时/超长失败）；100 条 = 97 条正常文本 + 3 条无标点单段超长文本（15000/18000/21000 字符，触发网关 413 逐条失败）。提交在后台线程推进的同时主线程持续轮询，断言每次轮询都含 `processed` / `total` / `counts.ok` / `counts.failed`（`pending+ok+failed==total`，`progress == "<processed>/<total>"`），全程 `total` 恒为 100 且 `processed`/`ok`/`failed` 单调递增不回退，确实观察到中间进度且失败数运行中即可见，终态 `100/100`（`ok=97`、`failed=3`）、任务状态如实为 `failed`，提交返回 `task_id` 与任务表一致。
- `acc-ss-prog-2`（批次全部完成 → 再轮询一次 → 状态为完成且计数稳定；轮询本身不产生新评分）：先以 100 条正常文本跑完 `score_batch`（返回 `task_id`，`total=ok=100`、`skipped=0`、`failed=0`），再连续 3 次调用真实 MCP 工具面 `get_task_status`；断言每次状态均为 `completed`、`processed=100`、`ok=100`、`failed=0`、`pending=0`、`progress=100/100` 且带 `finished_at`，3 次返回体逐字段一致；同时断言轮询前后模型调用次数保持 100 次、临时 SQLite 分数记录条数保持 100 条且 `list_scores` 记录逐条不变——轮询只读、零新增评分。

## 非目标

- 不修改兄弟仓 `fd-sentiment` 的实现、不重写 `scripts/sentiment-batch-progress-probe.py` 与 `scripts/test-sentiment-analysis-stories.mjs` 的既有判据（只核验并作为证据源引用）。
- 不改 `market-annotations.json` 的 `get_task_status` 注解文案，不改其他 sentiment-analysis 故事。
- 不改 `product-blueprints/sentiment-analysis.yaml` 的 story 正文、acceptance 与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）。

## Impact

- 文档/规格：`openspec/changes/sentiment-analysis-batch-progress-evidence/*`、`product-blueprints/sentiment-analysis.yaml`（links + version 10 / history）。
- 验证：沿用既有 `scripts/sentiment-batch-progress-probe.py` 与 `scripts/test-sentiment-analysis-stories.mjs`（无代码改动）。