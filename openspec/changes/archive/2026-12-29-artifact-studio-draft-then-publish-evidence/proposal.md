---
lane: fix
stories:
  - us-as-draft-then-publish
---

# Change: artifact-studio-draft-then-publish-evidence

## Stories

- `us-as-draft-then-publish` — 草稿随便改，发布是独立一步：作为产物作者，希望 对一件产物连续改草稿，线上保持旧版直到我显式发布，以便 试验不污染线上。

## Why

`product-blueprints/artifact-studio.yaml` 的 `us-as-draft-then-publish`（A1/A2）所需行为已由本仓既有实现落地（基线 `72ae7b53c09801e91778fb2160cd51adf8ff9b2c`）：

- `lib/artifact-ledger.js`：`validateArtifactSpec`（`artifact-spec/1`）校验 dashboard 面板等结构并回报字段级 `fields/errors`；`canPublishArtifact` 先校验 spec 再要求当前 revision 最新非 comment 评审为 `approve`（`ARTIFACT_SPEC_INVALID` / `ARTIFACT_APPROVAL_REQUIRED`）；`summarizeArtifact` 输出 `published` 快照、`publishedVersion` 与 `hasUnpublishedChanges`，草稿改内容递增 revision 但不改写线上快照。
- `lib/artifact-ledger-store.js`：`work_artifacts`（草稿工作行）与 `work_artifact_published`（线上快照）分离；`saveArtifact` 只改草稿，`publishArtifact` 成功才更新线上快照，旧版已发布行首次读/改前先回填线上快照。
- `facet/artifact-routes.js`：`GET /api/artifacts/:artifactId/draft`（最新草稿预览，`previewable: true`）、`GET /api/artifacts/:artifactId/published`（线上快照）、`POST /api/artifacts`（登记/改草稿）、`POST /api/artifacts/:artifactId/reviews`（当前 revision 评审）与 `POST /api/artifacts/:artifactId/publish`（显式发布，spec/评审失败返回字段级错误且线上保持旧版）。
- 既有测试 `facet/artifact-routes.test.mjs`（A1/A2 路由读面）、`lib/artifact-ledger.test.mjs` 与真 PG 端到端 `test/artifact-draft-publish-pg.test.mjs` 已覆盖核心行为。

但蓝图故事 `us-as-draft-then-publish` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此持续命中 `no-carrier`。本 change 只做验收收口：对照 Given/When/Then 核验当前行为、补齐可复跑场景探针与 story-evidence 载体、按仓库规范双侧登记，不改已经生效的实现，也不把故事 `status: ready` 手改为 `verified`。

## What Changes

1. 扩展 `scripts/test-artifact-studio-stories.mjs`：在既有 `us-as-reviewable-artifact` 探针之外新增 `us-as-draft-then-publish.A1` / `.A2` 场景判据（`--story us-as-draft-then-publish --scenario A1|A2` 或 `--all`）。真实调用 `facet/artifact-routes.js` 注册的 `/api/artifacts*` 路由处理器（内存 artifact store）与 `lib/artifact-ledger.js` 的 spec/发布门禁与草稿/线上分离逻辑；任一断言不成立具名 fail 非零退出。
2. 新增 `openspec/changes/archive/2026-12-29-artifact-studio-draft-then-publish-evidence/`：`.openspec.yaml`、`proposal.md`（frontmatter `stories:` + `## Stories`）、`acceptance.yaml`（2 条 `command-succeeds` 场景声明）、`tasks.md`、`tasks.yaml`、`specs/artifact-studio-draft-then-publish-evidence/spec.md`，并同步主规格 `openspec/specs/artifact-studio-draft-then-publish-evidence/spec.md`。
3. `product-blueprints/artifact-studio.yaml`：为 `us-as-draft-then-publish` 追加 `links.changes: [artifact-studio-draft-then-publish-evidence]`（双侧登记；蓝图 version 2→3、updated 置 2026-12-29 并追加 history v3）；故事正文、验收场景与 `status: ready` 保持不变。

## 判据口径

- A1：登记 dashboard 产物 → approve + publish 得线上 r1（`published.version=r1`、内容=线上 v1、`hasUnpublishedChanges=false`）；随后连续两次改草稿（r2/r3）不发布：每次响应里线上仍为 r1 且内容不变、`hasUnpublishedChanges=true`、`publishedVersion=r1`、旧审批失效（`publishGate.reason=ARTIFACT_APPROVAL_REQUIRED`）；`GET .../draft` 返回最新 r3 草稿内容且 `previewable=true`、`publishedVersion=r1`；`GET .../published`、详情与列表读面线上一致保持 r1；仅当当前 revision 重新 approve 并显式 publish 后线上才推进到 r3。
- A2：已发布 r1 的 dashboard 产物改草稿为缺 `title` 的面板（不合服务端 spec）→ 草稿可自由保存（200、draft r2），`publishGate.reason=ARTIFACT_SPEC_INVALID` 且 `fields` 含 `content.panels[0].title`；`POST .../publish` 无论是否已 approve 当前 revision 均 400 拒绝，响应 `error=ARTIFACT_SPEC_INVALID`、`fields` 含 `content.panels[0].title`、`errors` 带字段级 `ARTIFACT_SPEC_FIELD_REQUIRED`，线上/详情仍为 r1 旧内容；修正草稿结构（补齐 title）→ 重新 approve + 显式 publish 成功，线上推进到 r3。

## Non-goals

- 不改 `lib/artifact-ledger.js`、`lib/artifact-ledger-store.js`、`lib/artifact-spec.js`、`facet/artifact-routes.js`、`facet/cli/artifact-commands.mjs`、`facet/web/public/artifacts.html` 的运行时行为，不重实现草稿/发布分离或 spec 校验；
- 不改 `product-blueprints/artifact-studio.yaml` 的故事正文、验收场景与 `status`（保持 `ready`，verified 由 Tide gate/verdict 按场景证据判定）；
- 不改历史归档 change、不联网、不接触生产凭据；真 PG 验证用既有 `test/artifact-draft-publish-pg.test.mjs` 复跑记录，不作为跨环境门禁依赖。

## Impact

- 文档/规格：`openspec/changes/archive/2026-12-29-artifact-studio-draft-then-publish-evidence/*`、`openspec/specs/artifact-studio-draft-then-publish-evidence/spec.md`、`product-blueprints/artifact-studio.yaml`。
- 测试：扩展可复跑探针 `scripts/test-artifact-studio-stories.mjs`；既有 `lib/artifact-ledger.test.mjs`、`facet/artifact-routes.test.mjs`、`facet/cli/artifact-commands.test.mjs` 与真 PG `test/artifact-draft-publish-pg.test.mjs` 复跑佐证。