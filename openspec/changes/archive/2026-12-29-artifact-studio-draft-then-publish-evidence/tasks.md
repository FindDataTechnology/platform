# Tasks

## 1. 故事证据载体与双侧登记

- [x] 1.1 复核既有实现与验收场景对应关系：`lib/artifact-ledger.js`（`validateArtifactSpec` / `canPublishArtifact` / `summarizeArtifact`、`ARTIFACT_SPEC_INVALID` 字段级 `fields/errors`、`publishedVersion` / `hasUnpublishedChanges`）、`lib/artifact-ledger-store.js`（`work_artifacts` 草稿行与 `work_artifact_published` 线上快照分离）、`facet/artifact-routes.js`（`/draft` / `/published` / `reviews` / `publish`）与 `facet/cli/artifact-commands.mjs`（`facet artifact preview/publish`）
- [x] 1.2 扩展 `scripts/test-artifact-studio-stories.mjs`：新增 `us-as-draft-then-publish.A1` / `.A2` 两条可执行场景判据（真实调用路由处理器 + 账本核心，内存 artifact store）
- [x] 1.3 新增归档 change `openspec/changes/archive/2026-12-29-artifact-studio-draft-then-publish-evidence/`：`.openspec.yaml`、`proposal.md`、`acceptance.yaml`、`tasks.md`、`tasks.yaml`、`specs/artifact-studio-draft-then-publish-evidence/spec.md`，并同步主规格 `openspec/specs/artifact-studio-draft-then-publish-evidence/spec.md`
- [x] 1.4 `product-blueprints/artifact-studio.yaml` 为 `us-as-draft-then-publish` 追加 `links.changes: [artifact-studio-draft-then-publish-evidence]`（version 2→3、updated 2026-12-29、history 追 v3；status 保持 ready，不改故事正文与验收场景）

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-artifact-studio-stories.mjs --story us-as-draft-then-publish --scenario A1` 与 `--scenario A2`（两条均 pass，exit 0；`--all` 四条均 pass）
- [x] 2.2 复跑既有 `node --test lib/artifact-ledger.test.mjs facet/artifact-routes.test.mjs facet/cli/artifact-commands.test.mjs`
- [x] 2.3 实跑 `TIDE_ALLOW_PG_IN_TESTS=1 node --test test/artifact-draft-publish-pg.test.mjs`（真实本地 PostgreSQL 临时库 2/2 pass）
- [x] 2.4 实测归档 acceptance.yaml 的 `readAcceptanceDecl` + `validateAcceptanceDecl` 2 条声明有效；`node scripts/check-product-blueprint.mjs product-blueprints/artifact-studio.yaml --strict` 通过；复跑 `changes --strict` 确认无新增 artifact-studio 违反
- [x] 2.5 实跑 `node scripts/check-story-acceptance-decl.mjs artifact-studio-draft-then-publish-evidence`、`git diff --check`，并用 `lib/goal-loop-scanner.js` 复核蓝图 story 不再命中缺口