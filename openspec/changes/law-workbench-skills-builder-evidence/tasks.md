# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/law-workbench.yaml` 为 `us-lw-skills-builder` 登记 `links.changes: [law-workbench-skills-builder-evidence]` 并追加蓝图 history v10（不改故事正文与 ready 状态）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/law-workbench-skills-builder/spec.md`，以真实可跑命令声明覆盖 `acc-lw-skill-1` / `acc-lw-skill-2`
- [x] 1.3 新增 `scripts/test-law-workbench-skills-builder.mjs` + `scripts/law-workbench-skills-builder-probe.py`：真实加载兄弟仓 `law-bench-internal` 的 `src/workspace/packs.py` / `src/workspace/store.py` / `packs/legal/web/workspace.py`（`src/web/routes/workspace.py` 兼容别名）与 `skills.html` 模板，以最小 FastAPI 应用 + 内存假 DB 经 TestClient 走 `/skills`、`GET /api/workspace/skill-templates`、`POST /skills/from-template`（两次）、`POST /skills/{id}/edit`（owner 与非 owner）真实路由，断言 6 模板清单、首次 installed=1 与重复安装幂等跳过（不产生重名技能）、owner 303 `/skills?updated=1` 且编辑持久化、非 owner 303 `/skills?err=forbidden` 且不修改技能

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-law-workbench-skills-builder.mjs --story us-lw-skills-builder --scenario acc-lw-skill-1` 与 `acc-lw-skill-2`，两条均 `pass`
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs law-workbench-skills-builder-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/law-workbench.yaml` 与 `openspec validate law-workbench-skills-builder-evidence --strict`

## Workflow follow-up

- 归档时合并 `specs/law-workbench-skills-builder/spec.md` 到 `openspec/specs/law-workbench-skills-builder/spec.md`，并确认 Goal Loop 扫描不再出现 `us-lw-skills-builder` 缺口。
