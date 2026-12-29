---
lane: fix
stories:
  - us-lw-matter-workspace
---

# Change: law-workbench-matter-workspace-evidence

## Why

`us-lw-matter-workspace` 的实现已经落地在兄弟仓 `law-bench-internal`（`src/workspace/store.py` 的事项/材料/运行/技能数据层、`extract.py` 的材料文本抽取、`run.py` 的 `execute_run`（`review_table`），以及 `packs/legal/web/workspace.py`（`src/web/routes/workspace.py` 兼容别名）的 `/workspace` 页面、`POST /workspace/matters`、`POST /workspace/{id}/materials`（多选 `files`）、`POST /workspace/{id}/runs` 与 `workspace_list.html` / `workspace_detail.html` 模板，aa6dd68，2026-12-25 随法律域优化上线），但本仓蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 因而持续把它列为 story gap，场景证据链无法闭合。

本 change 只补故事证据载体与可复跑场景判据，不改已经生效的事项/材料上传/审查表运行行为，不改既有故事正文与状态（不把故事标成 verified）。

## Stories

- `us-lw-matter-workspace` — 在一个事项里收材料并跑审查表：建事项、上传一份或多份材料、选技能跑 review_table，并在事项详情页回看审查结果。

## What Changes

- 在 `product-blueprints/law-workbench.yaml` 的 `us-lw-matter-workspace` 故事上登记 `links.changes: [law-workbench-matter-workspace-evidence]`，并追加蓝图 history（version 11→12，条目置于 history 列表末尾以避免与并行包的顶部插入冲突）。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 将两条验收场景 `acc-lw-matter-1` / `acc-lw-matter-2` 绑定到可复跑探针。
- 新增 `scripts/test-law-workbench-matter-workspace.mjs` + `scripts/law-workbench-matter-workspace-probe.py`：真实加载兄弟仓 `law-bench-internal` 的 `store.py` / `extract.py` / `run.py`、`packs/legal/web/workspace.py`（`src/web/routes/workspace.py` 兼容别名）与 `workspace_list.html` / `workspace_detail.html` 模板，以最小 FastAPI 应用 + 内存假 DB 经 TestClient 走真实 HTTP 路由（`GET /workspace`、`POST /workspace/matters`、`POST /workspace/{id}/materials` 多选 `files` 一次传 2 份材料、`POST /workspace/{id}/runs`（`kind=review_table` + `skill_id`）、`GET /workspace/{id}`、`GET /api/workspace/matters/{id}`），对事项与材料落库（sha256/size/文本抽取）、选技能运行落库（2 行 × 3 格 + 技能 prompt 注入 + 引证核验）、详情页 200 展示逐条问题/结论审查表与摘要，以及空文本材料零次模型调用、`unavailable` + `answer=null` + 如实说明不编造审查条目逐条断言（不触网、不连库、不调真实 LLM）。
- 新增 `specs/law-workbench-matter-workspace/spec.md` 规格增量，锁住 /workspace 新建事项与多选 files 上传、选技能 review_table 运行落库与详情页审查表/摘要、空文本材料如实说明不编造，以及探针可执行证据。

## Non-goals

- 不改 `law-bench-internal` 的 `store.py` / `extract.py` / `run.py` / `packs/legal/web/workspace.py` / 模板实现；
- 不改 `product-blueprints/law-workbench.yaml` 的既有故事正文与 ready 状态；
- 不在 `paas-tide` 重复实现事项工作台、材料抽取或审查表运行逻辑。

## Impact

- 文档：`product-blueprints/law-workbench.yaml`、`openspec/changes/law-workbench-matter-workspace-evidence/*`。
- 测试：`scripts/test-law-workbench-matter-workspace.mjs`、`scripts/law-workbench-matter-workspace-probe.py`（依赖兄弟仓检出或 `LAW_BENCH_INTERNAL_ROOT`，缺失时探针报红而非放绿）。