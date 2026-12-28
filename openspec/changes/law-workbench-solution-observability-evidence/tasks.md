# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/law-workbench.yaml` 为 `us-lw-solution-observability` 登记 `links.changes: [law-workbench-solution-observability-evidence]`，追加 history v10（version 9→10；history 条目置于 history 列表末尾以避开 main 上 pkt-054 顶部插入的同一 hunk，合并 main 无冲突），不改故事正文与 ready 状态
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/law-workbench-solution-observability/spec.md`，以真实可跑命令声明覆盖 `acc-lw-obs-1` / `acc-lw-obs-2`
- [x] 1.3 新增 `scripts/test-law-workbench-solution-observability.mjs` + `scripts/law-workbench-solution-observability-probe.py`：真实加载兄弟仓 `law-bench-internal` 的 `src/solution/legal.py`、`packs/legal/web/solution.py`（`src/web/routes/solution.py` 兼容别名）、`src/web/templates/solution_legal.html` 模板与 `scripts/verify_legal_solution.py`，以最小 FastAPI 应用 + 内存假 DB + 固定离线观测经 TestClient 走 `/solution`、`GET /api/solution/legal/metrics` 真实路由与 X-API-Key 鉴权，并起本机 uvicorn 让验证脚本走真实 HTTP 复跑证据 JSON；断言 `legal-solution-metrics/v1` 契约字段、看板五区块、CronJob unknown，以及 judge 未实探 unknown（KPI 6/7）、统一模型网关 503 blocked、评测快照超 30 天 warn、CronJob 不可读/空工作台 warn 且逐项说明原因、不折算为通过
- [x] 1.4 补全 `docs/tide/sprints/sprint-20261229-000715/pkt-070-change-summary/instance.json`（status=review，blocks 按 `doc-change-summary@1.0.0` schema 填写）

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-law-workbench-solution-observability.mjs --story us-lw-solution-observability --scenario acc-lw-obs-1` 与 `--scenario acc-lw-obs-2`，两条均 `pass`
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs law-workbench-solution-observability-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/law-workbench.yaml` 与 `openspec validate law-workbench-solution-observability-evidence --strict`

## Workflow follow-up

- 归档时合并 `specs/law-workbench-solution-observability/spec.md` 到 `openspec/specs/law-workbench-solution-observability/spec.md`，并确认 Goal Loop 扫描不再出现 `us-lw-solution-observability` 缺口。