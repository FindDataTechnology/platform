# Change: add-artifact-ledger

## Why

长期迭代里，人消费的不是调度卡片而是成果：架构图、规范、报告、证据包、交互页。此前这些成果散落在工作区文件与会话输出里，没有稳定 id、版本/revision、评审记录、发布门禁与新鲜度，也无法回答“人现在应该看什么、信什么、批什么”。本 change 将 **Artifact（产出物）** 提升为一等对象，与执行态 Card 分层：Card 负责执行，Artifact 负责人可读、可评、可追溯、可复用的成果载体。

## What Changes

- **纯核心 `lib/artifact-ledger.js`**：`work-artifact/1`、`work-artifact-review/1`、`work-artifact-event/1`、`artifact-ledger/1`；kind/audience/status/review decision 枚举；渲染器注册表与自动推断；内容指纹变化自动 revision+1 并使旧审批失效；`canPublishArtifact` 发布门禁；新鲜度探测；摘要与统计。
- **PG 存储 `lib/artifact-ledger-store.js`**：共享 5432（PG-only，缺 PG 报 `ARTIFACT_PG_REQUIRED`）；表 `work_artifacts`、`work_artifact_reviews`、`work_artifact_events`（`seq BIGSERIAL` 保证同毫秒顺序）；事务 + `FOR UPDATE`，严格租户隔离。
- **HTTP `facet/artifact-routes.js`**：`GET/POST /api/artifacts`、`GET /api/artifacts/:id`、`POST :id/reviews|publish|archive`；401/403/404/409/503 与错误码映射。
- **CLI `facet artifact`**：`register|list|show|review|publish|archive|stats`，支持文件/描述 JSON/显式 flags，单行 JSON 输出。
- **人侧看板 `facet/web/public/artifacts.html`（`/artifacts`）**：列表与筛选、统计、按 renderer 预览（Markdown/HTML sandbox/SVG/证据 JSON/链接）、评审与发布/归档、评审记录与事件血缘；观测看板入口与 `BUILTIN_DASHBOARDS` 登记。
- **架构产出物 skills 包 `packs/architecture-artifacts`**：`architecture-artifact`、`diagram-as-code`、`artifact-review`，吸收 arc42-lite / C4 / ADR / Mermaid / PlantUML C4 / D2 / Structurizr / Backstage TechDocs 范式。
- **RBAC**：重新生成 `lib/rbac-host-routes.js`、`rbac/services/facet-host.json` 收编 `/api/artifacts*`。
- **测试**：纯核心、路由、CLI 测试（含新鲜度、同毫秒评审顺序、旧审批失效、发布门禁、归档）。
- **文档**：`docs/artifact-ledger.md`。

## Impacts

- 代码：`lib/artifact-ledger.js`、`lib/artifact-ledger-store.js`、`facet/artifact-routes.js`、`facet/cli/artifact-commands.mjs`、`facet/cli/facet.js`、`facet/index.js`、`facet/dashboard-catalog.js`、`facet/web/public/artifacts.html`、`facet/web/public/observability.html`、`packs/architecture-artifacts/*`、RBAC 生成文件。
- 数据：共享 PG `facet` 库新增 3 张表；不触碰其他 lane 已用表。
- 测试：`lib/artifact-ledger.test.mjs`、`facet/artifact-routes.test.mjs`、`facet/cli/artifact-commands.test.mjs`、`test/artifact-memory-store.mjs`。
- 不改变 Card/执行计划契约，不替代既有 Card 台账；后续可在 Card 完成时投影/登记 Artifact 血缘。