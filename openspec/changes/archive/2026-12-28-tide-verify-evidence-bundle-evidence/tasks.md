# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/tide.yaml` 为 `us-tide-verify-evidence-bundle` 登记 `links.changes: [tide-verify-evidence-bundle-evidence]` 并追加蓝图 history v59（不改故事正文与 ready 状态）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/tide-verify-evidence-bundle-evidence/spec.md`，以真实可跑命令声明覆盖 `us-tide-verify-evidence-bundle.A1/A2/A3`
- [x] 1.3 在 `scripts/test-tide-stories.mjs` 固化三条场景真跑判据（临时 SQLite 台账真跑 `tide-regate.mjs --dry-run --json`；真实 express 路由 + 样板包 HTTP 面 + PNG 头尺寸；CLI validate + `node --test` 全绿）

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-tide-stories.mjs --story us-tide-verify-evidence-bundle --scenario A1` / `A2` / `A3`，三条均 `pass`
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs tide-verify-evidence-bundle-evidence`、`node scripts/check-product-blueprint.mjs --strict`、`node scripts/check-product-blueprint.mjs changes --strict`
- [x] 2.3 复跑 `node --test lib/verify-evidence-bundle.test.mjs facet/verify-evidence-bundle-route.test.mjs` 24 tests 全绿，`node scripts/verify-evidence-bundle.mjs validate docs/verify-evidence-bundles/zhiyu-mobile-recording-minutes-20261226/bundle.json` verdict=pass
- [x] 2.4 独立 Facet 实例实测看板 `#/tide?view=evidence`：4 张 390×844 截图 naturalWidth=390 且无 pageerror，刷新/深链重现

## Workflow follow-up

- 已归档到 `openspec/changes/archive/2026-12-28-tide-verify-evidence-bundle-evidence/`，delta spec 已合并进 living spec `openspec/specs/tide-verify-evidence-bundle-evidence/spec.md`（带 Purpose）；Goal Loop 扫描不再出现该 change 缺口；故事保持 `ready`，由 Tide gate/verdict 按证据判定是否 `verified`。