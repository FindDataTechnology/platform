# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/law-workbench.yaml` 为 `us-lw-industry-packs` 登记 `links.changes: [law-workbench-industry-packs-evidence]` 并追加蓝图 history v9（不改故事正文与 ready 状态）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/law-workbench-industry-packs/spec.md`，以真实可跑命令声明覆盖 `acc-lw-indpack-1` / `acc-lw-indpack-2`
- [x] 1.3 新增 `scripts/test-law-workbench-industry-packs.mjs` + `scripts/law-workbench-industry-packs-probe.py`：真实加载兄弟仓 `law-bench-internal` 的 `src/workspace/packs.py` / `src/web/routes/workspace.py`，以最小 FastAPI 应用 + 内存假 DB 经 TestClient 走 `/packs`、`/packs/construction`、`/api/workspace/packs`、`POST /api/workspace/packs/construction/install`（两次）、`POST /api/workspace/packs/construction/matters` 真实路由，断言 6 包清单、construction 首次 installed=3 skipped=0 与第二次 installed=0 skipped=3（不重复建同名技能）、建事项 cause=建设工程施工合同纠纷 + 预置 3 个行业技能、页面 200 展示行业专属技能

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-law-workbench-industry-packs.mjs --story us-lw-industry-packs --scenario acc-lw-indpack-1` 与 `acc-lw-indpack-2`，两条均 `pass`
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs law-workbench-industry-packs-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/law-workbench.yaml` 与 `node scripts/check-product-blueprint.mjs changes --strict`

## Workflow follow-up

- 归档时合并 `specs/law-workbench-industry-packs/spec.md` 到 `openspec/specs/law-workbench-industry-packs/spec.md`，并确认 Goal Loop 扫描不再出现 `us-lw-industry-packs` 缺口。