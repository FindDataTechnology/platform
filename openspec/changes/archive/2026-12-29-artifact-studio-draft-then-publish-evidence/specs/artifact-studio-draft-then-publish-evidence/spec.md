# artifact-studio-draft-then-publish-evidence Specification

## Purpose
锁定 artifact-studio 蓝图故事 `us-as-draft-then-publish`（草稿随便改，发布是独立一步）的证据口径：已发布产物连续改草稿但不发布时线上版本不变且草稿可预览（A1）；草稿结构不合服务端 spec 时发布被拒并指出不合规字段，线上保持旧版（A2）。证据以 `lib/artifact-ledger.js` 的 `artifact-spec/1` 校验与发布门禁、`lib/artifact-ledger-store.js` 的草稿行/线上快照分离和 `facet/artifact-routes.js` 的 `/api/artifacts*` 路由为准，由 `scripts/test-artifact-studio-stories.mjs` 直接调用真实实现复跑验证（场景 A1 / A2）。

## ADDED Requirements

### Requirement: 已发布产物连续改草稿不影响线上版本，草稿可预览

`lib/artifact-ledger-store.js` 的草稿工作行（`work_artifacts`）与线上快照（`work_artifact_published`）SHALL 分离：`saveArtifact` / `POST /api/artifacts` 改草稿只递增 revision 并失效旧审批，MUST NOT 改写线上快照；`facet/artifact-routes.js` 的 `GET /api/artifacts/:artifactId/draft` MUST 返回最新工作副本并标 `previewable: true`，`GET /api/artifacts/:artifactId/published`、详情与列表读面 MUST 保持旧版快照，直到当前 revision 重新通过评审并显式调用 `POST /api/artifacts/:artifactId/publish`。

#### Scenario: 已发布产物改草稿若干次但不发布时线上版本不变、草稿可预览（A1）

- **WHEN** 运行 `node scripts/test-artifact-studio-stories.mjs --story us-as-draft-then-publish --scenario A1`
- **THEN** 退出 0 并输出 `pass us-as-draft-then-publish.A1: …`；已发布 r1 的产物连续两次改草稿（r2/r3）不发布后，每次响应、`/published` 端点、详情与列表读面线上版本始终为 r1 且内容不变，`hasUnpublishedChanges=true`、`publishedVersion=r1`、旧审批失效（`publishGate.reason=ARTIFACT_APPROVAL_REQUIRED`）
- **AND** `GET /api/artifacts/:artifactId/draft` 返回最新 r3 草稿内容且 `previewable=true`；仅当当前 revision 重新 approve 并显式 publish 后线上才推进到 r3

### Requirement: 草稿结构不合服务端 spec 时发布被拒并指出不合规字段，线上保持旧版

`lib/artifact-ledger.js` 的 `validateArtifactSpec`（`artifact-spec/1`）与 `canPublishArtifact` MUST 在发布时校验草稿结构，不合规时返回 `ARTIFACT_SPEC_INVALID` 并在 `fields` / `errors` 指出每个不合规字段（字段级说明）；`POST /api/artifacts/:artifactId/publish` MUST 以 400 拒绝且 MUST NOT 更新线上快照；草稿保存本身 MUST NOT 被 spec 校验拦截（草稿随便改）。

#### Scenario: 草稿结构不合服务端 spec 时尝试发布被拒并指出不合规字段，线上保持旧版（A2）

- **WHEN** 运行 `node scripts/test-artifact-studio-stories.mjs --story us-as-draft-then-publish --scenario A2`
- **THEN** 退出 0 并输出 `pass us-as-draft-then-publish.A2: …`；已发布 r1 的 dashboard 产物保存缺 `title` 面板的不合规草稿成功（draft r2），`publishGate.reason=ARTIFACT_SPEC_INVALID` 且 `fields` 含 `content.panels[0].title`
- **AND** 尝试发布（无论是否已 approve 当前 revision）均返回 400，`error=ARTIFACT_SPEC_INVALID`、`fields` 含 `content.panels[0].title`、`errors` 带字段级 `ARTIFACT_SPEC_FIELD_REQUIRED`，线上/详情仍为 r1 旧内容；修正草稿结构后重新 approve + 显式 publish 成功，线上推进到 r3

### Requirement: 故事场景判据以真实实现的可复跑探针为证据并双侧登记

`scripts/test-artifact-studio-stories.mjs` SHALL 直接加载并调用本仓真实实现（`facet/artifact-routes.js` 的 `/api/artifacts*` 路由处理器与 `lib/artifact-ledger.js` 的 spec/发布门禁与草稿/线上分离逻辑）执行场景判据；任一断言不成立 MUST 具名 fail 非零退出。change `acceptance.yaml` MUST 以 `command-succeeds` 绑定 `us-as-draft-then-publish.A1` / `.A2`，并与蓝图 `links.changes` 双侧登记。

#### Scenario: 两条场景判据可复跑且声明校验通过

- **WHEN** 运行 `node scripts/test-artifact-studio-stories.mjs --story us-as-draft-then-publish --scenario A1`、`--scenario A2` 与 `node scripts/check-product-blueprint.mjs product-blueprints/artifact-studio.yaml --strict`
- **THEN** 两条探针分别输出 `pass us-as-draft-then-publish.A1` / `pass us-as-draft-then-publish.A2` 并退出 0；蓝图 strict 通过且故事 `links.changes` 含 `artifact-studio-draft-then-publish-evidence`