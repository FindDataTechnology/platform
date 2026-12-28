---
lane: fix
stories:
  - us-lw-tracked-revision
---

# Change: law-workbench-tracked-revision-evidence

## Why

`us-lw-tracked-revision` 的实现已经落地在兄弟仓 `law-bench-internal`（`src/workspace/revisions.py` 的 `build_tracked_docx` / `pick_review_run` / `pick_material`、`packs/legal/web/workspace.py`（`src/web/routes/workspace.py` 兼容别名）的 `workspace_export` `fmt=docx-rev` 分支，aa6dd68，2026-12-25 随法律域优化上线；2026-12-29 复跑时工作台路由已迁至 `packs/legal/web/workspace.py`，`src/web/routes/workspace.py` 保留兼容别名），但本仓蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 因而持续把它列为 story gap，场景证据链无法闭合。

本 change 只补故事证据载体与可复跑场景判据，不改已经生效的 Word 修订稿导出行为，不改既有故事正文与状态（不把故事标成 verified）。

## Stories

- `us-lw-tracked-revision` — 导出 Word 修订稿（原文+修订+批注+引证核验表）：对选定材料导出 docx 修订稿，保留原文段落，用 w:ins 插入修订（author=良律工作台），首段带批注，并附引证核验表；无审查运行或无材料时 404 说明原因且不输出伪造修订稿。

## What Changes

- 在 `product-blueprints/law-workbench.yaml` 的 `us-lw-tracked-revision` 故事上登记 `links.changes: [law-workbench-tracked-revision-evidence]`，并追加蓝图 history v11（version 10→11，条目置于 history 列表末尾以避免与并行包的顶部插入冲突）。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 将两条验收场景 `acc-lw-docx-1` / `acc-lw-docx-2` 绑定到可复跑探针。
- 新增 `scripts/test-law-workbench-tracked-revision.mjs` + `scripts/law-workbench-tracked-revision-probe.py`：真实加载兄弟仓 `law-bench-internal` 的 `src/workspace/revisions.py`、`store.py`、`run.py` 与 `packs/legal/web/workspace.py`（经 `src/web/routes/workspace.py` 兼容别名），以内存假 DB 驱动真实路由 `api_run` / `workspace_export` 执行 `fmt=docx-rev` 导出（默认选材跳过 unavailable 与指定 `material_id` 选材）与 404 分支，逐条断言原文段落保留、`w:ins` 修订（author=良律工作台、含「【修订·法律依据】」）、`word/comments.xml` 首段批注（含 `commentRangeStart` / `commentReference` 锚点）、引证核验表（引证/判定/状态/说明 + ok/warn 行），以及无审查运行 / 无材料均 404 说明原因且无 docx 输出（不触网、不连库、不调真实 LLM、不编造修订结论）。
- 新增 `specs/law-workbench-tracked-revision/spec.md` 规格增量，锁住 `fmt=docx-rev` 导出内容口径、404 错误分支口径及探针可执行证据。

## Non-goals

- 不改 `law-bench-internal` 的 `build_tracked_docx` / `pick_review_run` / `pick_material` / `workspace_export` 实现；
- 不改 `product-blueprints/law-workbench.yaml` 的既有故事正文与 ready 状态；
- 不在 `paas-tide` 重复实现 Word 修订稿生成逻辑。

## Impact

- 文档：`product-blueprints/law-workbench.yaml`、`openspec/changes/law-workbench-tracked-revision-evidence/*`。
- 测试：`scripts/test-law-workbench-tracked-revision.mjs`、`scripts/law-workbench-tracked-revision-probe.py`（依赖兄弟仓检出或 `LAW_BENCH_INTERNAL_ROOT`，缺失时探针报红而非放绿）。