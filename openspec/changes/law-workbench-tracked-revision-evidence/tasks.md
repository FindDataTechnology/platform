# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/law-workbench.yaml` 为 `us-lw-tracked-revision` 登记 `links.changes: [law-workbench-tracked-revision-evidence]` 并追加蓝图 history v11（version 10→11，不改故事正文与 ready 状态）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/law-workbench-tracked-revision/spec.md`，以真实可跑命令声明覆盖 `acc-lw-docx-1` / `acc-lw-docx-2`
- [x] 1.3 新增 `scripts/test-law-workbench-tracked-revision.mjs` + `scripts/law-workbench-tracked-revision-probe.py`：真实加载兄弟仓 `law-bench-internal` 的 `src/workspace/revisions.py` / `store.py` / `run.py` 与 `packs/legal/web/workspace.py`（`src/web/routes/workspace.py` 兼容别名），以内存假 DB 驱动真实路由 `api_run` / `workspace_export`，断言 `fmt=docx-rev` 200 docx 保留原文段落、`w:ins` 修订（author=良律工作台，含【修订·法律依据】）、`word/comments.xml` 首段批注与「引证核验」表，默认选材跳过 unavailable 且 `material_id` 可选定材料，无审查运行 / 无材料均 404 说明原因且不输出伪造修订稿

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-law-workbench-tracked-revision.mjs --story us-lw-tracked-revision --scenario acc-lw-docx-1` 与 `acc-lw-docx-2`，两条均 `pass`
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs law-workbench-tracked-revision-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/law-workbench.yaml` 与 `openspec validate law-workbench-tracked-revision-evidence --strict`

## Workflow follow-up

- 归档时合并 `specs/law-workbench-tracked-revision/spec.md` 到 `openspec/specs/law-workbench-tracked-revision/spec.md`，并确认 Goal Loop 扫描不再出现 `us-lw-tracked-revision` 缺口。