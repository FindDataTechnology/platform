---
lane: fix
stories:
  - us-lw-compliance-selfcheck
---

# Change: law-workbench-compliance-evidence

## Why

`us-lw-compliance-selfcheck` 的实现已经落地在兄弟仓 `law-bench-internal`（`src/workspace/packs.py` 的 `COMPLIANCE_MODULES`（6 个合规模块，每项带 `requirement` 与 `basis`）与 `create_compliance_matter`，`src/web/routes/workspace.py` 的 `/compliance` / `/compliance/{key}` 页面与 `/api/workspace/compliance`、`POST /api/workspace/compliance/{key}/matters` 路由，aa6dd68，2026-12-25 随法律域优化上线），但本仓蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，场景证据链无法闭合。

本 change 只补故事证据载体与可复跑场景判据，不改已经生效的合规清单 / 建事项 / 预置技能行为，不改既有故事正文与状态（不把故事标成 verified）。

## Stories

- `us-lw-compliance-selfcheck` — 企业合规自查清单与事项：按 6 个合规模块（labor/data/contract/anticorruption/ip/advertising）查看带法条依据的自查清单，并一键建事项 + 预置自查技能。

## What Changes

- 在 `product-blueprints/law-workbench.yaml` 的 `us-lw-compliance-selfcheck` 故事上登记 `links.changes: [law-workbench-compliance-evidence]`，并追加蓝图 history v7。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 将两条验收场景 `acc-lw-comp-1` / `acc-lw-comp-2` 绑定到可复跑探针。
- 新增 `scripts/test-law-workbench-compliance.mjs` + `scripts/law-workbench-compliance-probe.py`：真实加载兄弟仓 `law-bench-internal` 的 `src/workspace/packs.py` 与 `src/web/routes/workspace.py`，以最小 FastAPI 应用 + 内存假 DB 经 TestClient 走真实 HTTP 路由（`GET /compliance`、`GET /compliance/labor`、`GET /api/workspace/compliance`、`POST /api/workspace/compliance/labor/matters`、表单入口 `POST /compliance/labor/matters`），对页面渲染、API 返回体与落库形状逐条断言（不触网、不连库、不调真实 LLM）。
- 新增 `specs/law-workbench-compliance/spec.md` 规格增量，锁住 6 模块 / labor 6 项带法条依据 / 建事项 cause 与预置技能 prompt 含模块清单的口径与探针可执行证据。

## Non-goals

- 不改 `law-bench-internal` 的 `COMPLIANCE_MODULES` / `create_compliance_matter` / 合规路由实现；
- 不改 `product-blueprints/law-workbench.yaml` 的既有故事正文与 ready 状态；
- 不在 `paas-tide` 重复实现合规清单数据或自查事项创建。

## Impact

- 文档：`product-blueprints/law-workbench.yaml`、`openspec/changes/law-workbench-compliance-evidence/*`。
- 测试：`scripts/test-law-workbench-compliance.mjs`、`scripts/law-workbench-compliance-probe.py`（依赖兄弟仓检出或 `LAW_BENCH_INTERNAL_ROOT`，缺失时探针报红而非放绿）。