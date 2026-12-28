---
lane: fix
stories:
  - us-as-reviewable-artifact
---

# Change: artifact-studio-reviewable-artifact-evidence

## Stories

- `us-as-reviewable-artifact` — 产物可评审，时间戳可核：作为评审者，希望打开就是一件可评审的产物体，数据带取数时间，以便分享出去的产物不会把旧数据冒充成刚刷新。

## Why

`product-blueprints/artifact-studio.yaml` 的 `us-as-reviewable-artifact`（A1/A2）所需行为已由本仓既有实现落地（基线 `66aa4e32f1d191f5a7c95e0820b17c7277d39094`）：

- `lib/artifact-ledger.js`：看板面板新鲜度 `artifact-panel-freshness/1`（`extractArtifactPanels` / `buildPanelFreshness` / `annotateArtifactPanels`，常量 `PANEL_TIME_UNKNOWN_LABEL="时间未知"`、`PANEL_STALE_LABEL="陈旧"`）；无取数时间判 `unknown` 且 `fresh=false`，刷新后取数时间未前进（或早于刷新边界）的面板判 `stale` 并保留真实旧取数时间；`summarizeArtifact` 把 `panelFreshness` 附到产物读面。
- `facet/artifact-routes.js`：`/api/artifacts` 登记/列表、`/api/artifacts/:artifactId` 详情、`POST /api/artifacts/:artifactId/reviews` 评审、`publish` 发布与草稿刷新读面都经由 `summarizeArtifact` 携带逐面板 `panelFreshness`。
- `facet/web/public/artifacts.html`：列表/详情渲染 `panelSummaryBadges(a.panelFreshness)`，`previewPanels` 面板卡渲染「取数时间：<label>」、陈旧徽章与「时间未知」徽章/回落文案。
- 既有单测 `lib/artifact-ledger.test.mjs`（A1/A2 核心断言）与路由测 `facet/artifact-routes.test.mjs`（A1/A2 路由读面与页面接线）已覆盖核心行为。

但蓝图故事 `us-as-reviewable-artifact` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此持续把这条 story 判定为缺口，场景证据链无法闭合。本 change 只做验收收口：对照 Given/When/Then 核验当前行为、补齐可复跑场景探针与 story-evidence 载体、按仓库规范双侧登记，不改已经生效的实现，也不把故事 `status: ready` 手改为 `verified`。

## What Changes

1. 新增 `scripts/test-artifact-studio-stories.mjs`：`us-as-reviewable-artifact.A1` / `.A2` 两条可执行场景判据（参数化探针 `--story us-as-reviewable-artifact --scenario A1|A2` 或 `--all`）。真实调用 `facet/artifact-routes.js` 注册的 `/api/artifacts*` 路由处理器（内存 artifact store）+ `lib/artifact-ledger.js` 面板新鲜度核心，并核对 `facet/web/public/artifacts.html` 的面板卡渲染接线；任一断言不成立具名 fail 非零退出。
2. 新增 `openspec/changes/artifact-studio-reviewable-artifact-evidence/`：`.openspec.yaml`、`proposal.md`（frontmatter `stories:` + `## Stories`）、`acceptance.yaml`（2 条 `command-succeeds` 场景声明）、`tasks.md`、`tasks.yaml`、`specs/artifact-studio-reviewable-artifact-evidence/spec.md`。
3. `product-blueprints/artifact-studio.yaml`：为 `us-as-reviewable-artifact` 追加 `links.changes: [artifact-studio-reviewable-artifact-evidence]`（双侧登记；蓝图 version 1→2、updated 置 2026-12-29 并追加 history v2）；故事正文、验收场景与 `status: ready` 保持不变。

## 判据口径

- A1：登记含看板面板（revenue / orders，均带 `fetchedAt=t1`）的产物 → 登记、详情、评审响应与发布快照每个面板都带取数时间 `t1`；发布后刷新草稿（revenue 取数时间前进到 `t2`，orders 仍为 `t1` 且不带 kept 标记）→ `revenue` 新鲜 `t2`，`orders` 状态 `stale`、带「陈旧」徽章且保留真实旧取数时间 `t1`；详情/列表/纯账本 `annotateArtifactPanels` 对比与 `buildPanelFreshness` 刷新边界一致；`/artifacts` 页面按 `panelFreshness` 渲染「取数时间」与陈旧徽章。
- A2：面板快照缺失/非法/空白取数时间（以及 spec-only 面板）→ `state=unknown`、`fresh=false`、`timeUnknown=true`、`fetchedAt`/`fetchedAtIso=null`，`timeLabel`/`fetchedAtLabel`/`badges` 明示「时间未知」且不编造时间；详情/列表/纯账本一致；`/artifacts` 页面保留「时间未知」徽章与取数时间回落文案。

## Non-goals

- 不改 `lib/artifact-ledger.js`、`facet/artifact-routes.js`、`facet/web/public/artifacts.html` 的运行时行为，不重实现面板新鲜度；
- 不改 `product-blueprints/artifact-studio.yaml` 的故事正文、验收场景与 `status`（保持 `ready`，verified 由 Tide gate/verdict 按场景证据判定）；
- 不改历史归档 change，不联网、不接触生产凭据。

## Impact

- 文档/规格：`openspec/changes/artifact-studio-reviewable-artifact-evidence/*`、`product-blueprints/artifact-studio.yaml`。
- 测试：新增可复跑探针 `scripts/test-artifact-studio-stories.mjs`；既有 `lib/artifact-ledger.test.mjs`、`facet/artifact-routes.test.mjs` 复跑佐证。