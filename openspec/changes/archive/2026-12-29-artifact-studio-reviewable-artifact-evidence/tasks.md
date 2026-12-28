# Tasks

## 1. 故事证据载体与双侧登记

- [x] 1.1 复核既有实现与验收场景对应关系：`lib/artifact-ledger.js`（`artifact-panel-freshness/1`、`buildPanelFreshness` / `annotateArtifactPanels` / `extractArtifactPanels`、`PANEL_TIME_UNKNOWN_LABEL="时间未知"`、`PANEL_STALE_LABEL="陈旧"`）、`facet/artifact-routes.js`（`/api/artifacts*` 登记/详情/列表/评审/发布读面经 `summarizeArtifact` 携带 `panelFreshness`）与 `facet/web/public/artifacts.html`（`previewPanels`、`panelBadges`、`panelSummaryBadges`、取数时间/陈旧/时间未知渲染）
- [x] 1.2 新增 `scripts/test-artifact-studio-stories.mjs`：`us-as-reviewable-artifact.A1` / `.A2` 两条可执行场景判据（真实调用路由处理器 + 账本核心，并核对页面接线）
- [x] 1.3 新增 `openspec/changes/artifact-studio-reviewable-artifact-evidence/`：`.openspec.yaml`、`proposal.md`、`acceptance.yaml`、`tasks.md`、`tasks.yaml`、`specs/artifact-studio-reviewable-artifact-evidence/spec.md`
- [x] 1.4 `product-blueprints/artifact-studio.yaml` 为 `us-as-reviewable-artifact` 追加 `links.changes: [artifact-studio-reviewable-artifact-evidence]`（version 1→2、updated 2026-12-29、history 追 v2；status 保持 ready，不改故事正文与验收场景）

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-artifact-studio-stories.mjs --story us-as-reviewable-artifact --scenario A1` 与 `--scenario A2`（两条均 pass，exit 0；`--all` 亦 pass）
- [x] 2.2 复跑既有 `node --test lib/artifact-ledger.test.mjs facet/artifact-routes.test.mjs`
- [x] 2.3 实跑 `node scripts/check-story-acceptance-decl.mjs artifact-studio-reviewable-artifact-evidence` 与 `node scripts/check-product-blueprint.mjs product-blueprints/artifact-studio.yaml --strict`
- [x] 2.4 实跑 `openspec validate artifact-studio-reviewable-artifact-evidence --strict` 与 `git diff --check`
- [x] 2.5 归档后复跑主规格 `openspec validate artifact-studio-reviewable-artifact-evidence --strict` 与蓝图 strict，确认故事仍保持 ready 且 links.changes 指向已归档 change

## Workflow follow-up

- 归档时用 `openspec archive artifact-studio-reviewable-artifact-evidence --yes --json` 合并 `specs/artifact-studio-reviewable-artifact-evidence/spec.md` 到 `openspec/specs/artifact-studio-reviewable-artifact-evidence/spec.md`。
- 故事保持 `ready`，由 Tide gate/verdict 按归档证据结算是否 verified；不手改蓝图 story 的 status。