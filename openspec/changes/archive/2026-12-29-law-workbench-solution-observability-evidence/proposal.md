---
lane: fix
stories:
  - us-lw-solution-observability
---

# Change: law-workbench-solution-observability-evidence

## Why

`us-lw-solution-observability` 的实现已经落地在兄弟仓 `law-bench-internal`（`src/solution/legal.py` 的只读指标聚合/状态映射/KPI/验证清单，`packs/legal/web/solution.py`（`src/web/routes/solution.py` 兼容别名）的 `GET /solution` 与 `GET /api/solution/legal/metrics` 路由，`src/web/templates/solution_legal.html` 管理看板模板，以及 `scripts/verify_legal_solution.py` 可复跑验证脚本，1f6aa96 + fea5396，2026-12-26 随法律域优化上线），但本仓蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，场景证据链无法闭合。

本 change 只补故事证据载体与可复跑场景判据，不改已经生效的指标聚合/看板/验证脚本行为，不改既有故事正文与状态（不把故事标成 verified）。

## Stories

- `us-lw-solution-observability` — 法律领域解决方案监控指标、验证清单与管理看板：在 `/solution` 一页看到服务健康、工作台运行、法律域质量指标、检索评测快照与可复跑验证清单，并用同一把 API key 取得 `/api/solution/legal/metrics` JSON。

## What Changes

- 在 `product-blueprints/law-workbench.yaml` 的 `us-lw-solution-observability` 故事上登记 `links.changes: [law-workbench-solution-observability-evidence]`，并追加蓝图 history v10（version 9→10；与当前 main 上并行已合的 pkt-054 `us-lw-skills-builder` 证据载体同版本，本包 history v10 条目追加在 history 列表末尾，避开 `history:` 顶部同一 hunk，合并 main 时两侧变更可自动并集无冲突）。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 将两条验收场景 `acc-lw-obs-1` / `acc-lw-obs-2` 绑定到可复跑探针。
- 新增 `scripts/test-law-workbench-solution-observability.mjs` + `scripts/law-workbench-solution-observability-probe.py`：真实加载兄弟仓 `law-bench-internal` 的 `src/solution/legal.py`、`packs/legal/web/solution.py`（经 `src/web/routes/solution.py` 兼容别名）、`src/web/templates/solution_legal.html` 与 `scripts/verify_legal_solution.py`，以最小 FastAPI 应用 + 内存假 DB + 固定离线观测经 TestClient 走真实 X-API-Key 鉴权通道（匿名 401、无 `content:read` 403），请求 `GET /solution` 与 `GET /api/solution/legal/metrics`，并由验证脚本经本机 uvicorn 真实 HTTP 复跑同一份检查、输出证据 JSON（不触网、不连库、不调真实 LLM）。
- 新增 `specs/law-workbench-solution-observability/spec.md` 规格增量，锁住 `legal-solution-metrics/v1` 契约字段、看板五区块、unknown/blocked/warn 不折算为通过，以及 `scripts/verify_legal_solution.py` 可复跑并输出 `legal-solution-verification/v1` 证据 JSON。

## Non-goals

- 不改 `law-bench-internal` 的 `src/solution/legal.py` / `packs/legal/web/solution.py` / `solution_legal.html` / `scripts/verify_legal_solution.py` 实现；
- 不改 `product-blueprints/law-workbench.yaml` 的既有故事正文与 ready 状态；
- 不在 `paas-tide` 重复实现法律领域指标聚合、看板渲染或验证脚本逻辑。

## Impact

- 文档：`product-blueprints/law-workbench.yaml`、`openspec/changes/law-workbench-solution-observability-evidence/*`。
- 测试：`scripts/test-law-workbench-solution-observability.mjs`、`scripts/law-workbench-solution-observability-probe.py`（依赖兄弟仓检出或 `LAW_BENCH_INTERNAL_ROOT`，缺失时探针报红而非放绿）。