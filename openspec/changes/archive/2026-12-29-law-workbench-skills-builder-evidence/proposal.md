---
lane: fix
stories:
  - us-lw-skills-builder
---

# Change: law-workbench-skills-builder-evidence

## Why

`us-lw-skills-builder` 的实现已经落地在兄弟仓 `law-bench-internal`（`src/workspace/packs.py` 的 `SKILL_TEMPLATES`（6 个技能模板 contract_risk/liquidated_damages/labor_contract/privacy_compliance/loan_review/evidence_check）与 `install_skill_template`，`src/workspace/store.py` 的 skills 读写 `list_skills` / `get_skill` / `create_skill` / `update_skill`，`packs/legal/web/workspace.py`（`src/web/routes/workspace.py` 兼容别名）的 `/skills` 页面、`POST /skills/from-template`、`POST /skills/{id}/edit`、`GET /api/workspace/skill-templates` 路由与 `skills.html` 模板，aa6dd68，2026-12-25 随法律域优化上线），但本仓蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，场景证据链无法闭合。

本 change 只补故事证据载体与可复跑场景判据，不改已经生效的模板安装 / 技能编辑行为，不改既有故事正文与状态（不把故事标成 verified）。

## Stories

- `us-lw-skills-builder` — Skills 模板安装与编辑：从 6 个技能模板安装技能、编辑自己名下的技能并持久化，团队常用审查口径沉淀为可复用技能。

## What Changes

- 在 `product-blueprints/law-workbench.yaml` 的 `us-lw-skills-builder` 故事上登记 `links.changes: [law-workbench-skills-builder-evidence]`，并追加蓝图 history v10（version 9→10）。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 将两条验收场景 `acc-lw-skill-1` / `acc-lw-skill-2` 绑定到可复跑探针。
- 新增 `scripts/test-law-workbench-skills-builder.mjs` + `scripts/law-workbench-skills-builder-probe.py`：真实加载兄弟仓 `law-bench-internal` 的 `src/workspace/packs.py`、`src/workspace/store.py`、`packs/legal/web/workspace.py`（经 `src/web/routes/workspace.py` 兼容别名）与 `skills.html` 模板，以最小 FastAPI 应用 + 内存假 DB 经 TestClient 走真实 HTTP 路由（`GET /skills`、`GET /api/workspace/skill-templates`、`POST /skills/from-template` 两次、`POST /skills`、`POST /skills/{id}/edit`（owner=alice 与非 owner=bob）、`GET /api/workspace/skills`、`GET /skills?updated=1`），对 6 模板清单、模板安装幂等（不产生重名技能）、owner 编辑持久化与非 owner 拒绝逐条断言（不触网、不连库、不调真实 LLM）。
- 新增 `specs/law-workbench-skills-builder/spec.md` 规格增量，锁住 6 个模板 key/name 顺序与页面/API 口径、模板安装幂等 installed=1→0 skipped=0→1、owner 编辑持久化 303 /skills?updated=1 与非 owner 拒绝 303 ?err=forbidden 不改技能，以及探针可执行证据。

## Non-goals

- 不改 `law-bench-internal` 的 `SKILL_TEMPLATES` / `install_skill_template` / `store.py` skills 读写 / 路由与模板实现；
- 不改 `product-blueprints/law-workbench.yaml` 的既有故事正文与 ready 状态；
- 不在 `paas-tide` 重复实现技能模板数据、模板安装或技能编辑逻辑。

## Impact

- 文档：`product-blueprints/law-workbench.yaml`、`openspec/changes/law-workbench-skills-builder-evidence/*`。
- 测试：`scripts/test-law-workbench-skills-builder.mjs`、`scripts/law-workbench-skills-builder-probe.py`（依赖兄弟仓检出或 `LAW_BENCH_INTERNAL_ROOT`，缺失时探针报红而非放绿）。
