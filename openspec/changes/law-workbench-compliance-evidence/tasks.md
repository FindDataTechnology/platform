# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/law-workbench.yaml` 为 `us-lw-compliance-selfcheck` 登记 `links.changes: [law-workbench-compliance-evidence]` 并追加蓝图 history v7（不改故事正文与 ready 状态）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/law-workbench-compliance/spec.md`，以真实可跑命令声明覆盖 `acc-lw-comp-1` / `acc-lw-comp-2`
- [x] 1.3 新增 `scripts/test-law-workbench-compliance.mjs` + `scripts/law-workbench-compliance-probe.py`：真实加载兄弟仓 `law-bench-internal` 的 `src/workspace/packs.py` / `src/web/routes/workspace.py`，以最小 FastAPI 应用 + 内存假 DB 经 TestClient 走 `/compliance`、`/compliance/labor`、`/api/workspace/compliance`、`POST /api/workspace/compliance/labor/matters` 真实路由，断言 6 模块、labor 6 项带法条依据、事项 cause=合规自查·劳动用工与预置技能 prompt 含全部清单

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-law-workbench-compliance.mjs --story us-lw-compliance-selfcheck --scenario acc-lw-comp-1` 与 `acc-lw-comp-2`，两条均 `pass`
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs law-workbench-compliance-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/law-workbench.yaml` 与 `node scripts/check-product-blueprint.mjs changes --strict`

## Workflow follow-up

- 归档时合并 `specs/law-workbench-compliance/spec.md` 到 `openspec/specs/law-workbench-compliance/spec.md`，并确认 Goal Loop 扫描不再出现 `us-lw-compliance-selfcheck` 缺口。