---
lane: fix
stories:
  - us-lw-industry-packs
---

# Change: law-workbench-industry-packs-evidence

## Why

`us-lw-industry-packs` 的实现已经落地在兄弟仓 `law-bench-internal`（`src/workspace/packs.py` 的 `INDUSTRY_PACKS`（6 个垂直行业包 construction/ecommerce/education/medical/hr/finance）、`install_pack`、`create_pack_matter`，`src/web/routes/workspace.py` 的 `/packs` / `/packs/{key}` 页面与 `/api/workspace/packs`、`POST /api/workspace/packs/{key}/install|matters` 路由，aa6dd68，2026-12-25 随法律域优化上线），但本仓蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，场景证据链无法闭合。

本 change 只补故事证据载体与可复跑场景判据，不改已经生效的行业包清单 / 技能安装 / 建事项行为，不改既有故事正文与状态（不把故事标成 verified）。

## Stories

- `us-lw-industry-packs` — 垂直行业包一键安装并建事项：从 6 个垂直行业包（construction/ecommerce/education/medical/hr/finance）安装对应技能，并一键建带行业技能的事项。

## What Changes

- 在 `product-blueprints/law-workbench.yaml` 的 `us-lw-industry-packs` 故事上登记 `links.changes: [law-workbench-industry-packs-evidence]`，并追加蓝图 history v9。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 将两条验收场景 `acc-lw-indpack-1` / `acc-lw-indpack-2` 绑定到可复跑探针。
- 新增 `scripts/test-law-workbench-industry-packs.mjs` + `scripts/law-workbench-industry-packs-probe.py`：真实加载兄弟仓 `law-bench-internal` 的 `src/workspace/packs.py` 与 `src/web/routes/workspace.py`，以最小 FastAPI 应用 + 内存假 DB 经 TestClient 走真实 HTTP 路由（`GET /packs`、`GET /packs/construction`、`GET /api/workspace/packs`、`POST /api/workspace/packs/construction/install` 两次、`POST /api/workspace/packs/construction/matters`、表单入口 `POST /packs/construction/matters`），对 6 包清单、安装幂等（不重复建同名技能）、建事项与预置行业技能、页面渲染逐条断言（不触网、不连库、不调真实 LLM）。
- 新增 `specs/law-workbench-industry-packs/spec.md` 规格增量，锁住 6 包 key 顺序 / 各包技能与案由 / construction 安装幂等 installed=3→0 skipped=0→3 / 建事项 cause 与预置行业技能 / 页面 200 口径及探针可执行证据。

## Non-goals

- 不改 `law-bench-internal` 的 `INDUSTRY_PACKS` / `install_pack` / `create_pack_matter` / 行业包路由实现；
- 不改 `product-blueprints/law-workbench.yaml` 的既有故事正文与 ready 状态；
- 不在 `paas-tide` 重复实现行业包数据、技能安装或事项创建。

## Impact

- 文档：`product-blueprints/law-workbench.yaml`、`openspec/changes/law-workbench-industry-packs-evidence/*`。
- 测试：`scripts/test-law-workbench-industry-packs.mjs`、`scripts/law-workbench-industry-packs-probe.py`（依赖兄弟仓检出或 `LAW_BENCH_INTERNAL_ROOT`，缺失时探针报红而非放绿）。