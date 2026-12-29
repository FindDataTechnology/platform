# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/law-workbench.yaml` 为 `us-lw-matter-workspace` 登记 `links.changes: [law-workbench-matter-workspace-evidence]` 并追加蓝图 history v12（不改故事正文与 ready 状态）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/law-workbench-matter-workspace/spec.md`，以真实可跑命令声明覆盖 `acc-lw-matter-1` / `acc-lw-matter-2`
- [x] 1.3 新增 `scripts/test-law-workbench-matter-workspace.mjs` + `scripts/law-workbench-matter-workspace-probe.py`：真实加载兄弟仓 `law-bench-internal` 的 `src/workspace/store.py` / `extract.py` / `run.py`、`packs/legal/web/workspace.py`（`src/web/routes/workspace.py` 兼容别名）与 `workspace_list.html` / `workspace_detail.html` 模板，以最小 FastAPI 应用 + 内存假 DB 经 TestClient 走 `/workspace`、`POST /workspace/matters`、`POST /workspace/{id}/materials`（多选 `files` 一次传 2 份）、`POST /workspace/{id}/runs`（`kind=review_table` + `skill_id`）、`GET /workspace/{id}`、`GET /api/workspace/matters/{id}` 真实路由，断言事项/材料/运行落库、详情页 200 展示逐条问题/结论审查表与摘要，以及空文本材料零次模型调用、`unavailable` + `answer=null` + 如实说明不编造审查条目

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-law-workbench-matter-workspace.mjs --story us-lw-matter-workspace --scenario acc-lw-matter-1` 与 `acc-lw-matter-2`，两条均 `pass`
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs law-workbench-matter-workspace-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/law-workbench.yaml` 与 `openspec validate law-workbench-matter-workspace-evidence --strict`

## Workflow follow-up

- 归档时合并 `specs/law-workbench-matter-workspace/spec.md` 到 `openspec/specs/law-workbench-matter-workspace/spec.md`，并确认 Goal Loop 扫描不再出现 `us-lw-matter-workspace` 缺口。