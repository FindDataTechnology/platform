# Tasks — facet-collab-standards

> 机器可读计划见 `tasks.yaml`。本轮无 token 不开波次，由 MainAgent 走 Tide 特殊流程自实现自验。

## 1. 标准目录核心与 PG 存储

- [x] 1.1 实现 `lib/collab-standards.js` 确定性扫描、内容寻址版本、id 去重、审批权限与草稿归一化
- [x] 1.2 实现 `lib/collab-standards-store.js` 四表 DDL、目录刷新幂等/新版本、事件账本与修订生命周期（propose/reject/resubmit/approve）
- [x] 1.3 扩展 Work Narrative `standard` kind + 既有 `work_narratives.kind` CHECK 兼容迁移；刷新与修订写入标准叙事及审批引用事件

## 2. 上下文包、入口与看板

- [x] 2.1 上下文包接入 `standardsCatalog` / `standardsStore` 生效版本解析；CLI context / HTTP context / MCP context 接入目录
- [x] 2.2 新增 `facet/collab-standards-routes.js` 并挂载 `/api/collab/standards*`；新增 `facet/cli/collab-standards-commands.mjs` 与 `facet standards` 命令
- [x] 2.3 `/work-narratives` 看板支持 `standard` 类型与筛选项；MCP 列表枚举支持 `standard`

## 3. 测试、文档与收口

- [x] 3.1 新增 `test/collab-standards-core.test.mjs`、`test/collab-standards-pg.test.mjs`、`facet/collab-standards-routes.test.mjs` 并跑通长期协作/叙事回归基线
- [x] 3.2 更新 `product-blueprints/long-term-collaboration.yaml`（故事挂 change、version 3）、`openspec/specs`、`docs/work-narrative.md`
- [x] 3.3 `node scripts/check-product-blueprint.mjs product-blueprints/long-term-collaboration.yaml --strict` 与 `openspec validate facet-collab-standards --strict` 通过
- [x] 3.4 同步运行树 `paas-tide-local-wt`，重启 `cloud.finddata.facet-broker`，真实入口刷新真实标准目录、验证列表/详情/修订审批/上下文解析与看板，记录真实输出
- [x] 3.5 归档 change、写入 `tide.changes` 归档行、提交并推送 `gitee main`（推送前 fetch/rebase）

## 真实运行面证据（2026-12-26）

- 运行树：`/Users/chengsishi/finddata/paas-tide-local-wt`，broker `cloud.finddata.facet-broker`（`http://127.0.0.1:3155`）。
- 真实入口刷新：`POST /api/collab/standards/refresh` 扫描真实 `product-blueprints`/`openspec/specs`/`../constraints`/`skills`/`packs`/`rubrics`：首次 `scanned=675, created=675, unchanged=0, durationMs≈19812`；再次刷新 `scanned=675, created=0, changed=0, unchanged=675, durationMs≈1888`（幂等）。
- 修订流（真实标准 `spec:collab-standards`）：propose（`rev:spec:collab-standards:0433a69d`, baseVersion `sha256:27ea357593086e6a`, proposedVersion `runtime-smoke-v2`）→ 未授权审批 `HTTP 403 COLLAB_STANDARD_APPROVAL_FORBIDDEN` → owner `spec-owner` 拒绝 → resubmit（`rev:spec:collab-standards:9b4944b4`）→ owner 批准，activeVersion 切到 `runtime-smoke-v2`；批准前 `GET /api/work-narratives/standard:spec:collab-standards/context` 解析到旧生效版本，批准后解析到 `runtime-smoke-v2`（`versionSource=registry`）；`standard:spec:collab-standards` 叙事 kind=`standard`，批准事件含 `previousVersion/version/revisionId/approval` 与前后版本 refs。
- 运行面恢复与版本变更：再次批准 `runtime-smoke-v3` 后 `POST /api/collab/standards/refresh` 返回 `changed=1, versionsAdded=0`，activeVersion 恢复为真实文件版本 `sha256:27ea357593086e6a`，产生 `standard_version_changed(runtime-smoke-v3 → sha256:27ea357593086e6a)` 事件；`GET context` 只含 `('spec:collab-standards','sha256:27ea357593086e6a','registry')` 一条生效标准。
- CLI：`facet standards list --kind spec --q collab --limit 10` 返回 `spec:collab-standards`；`facet narrative context --id standard:spec:collab-standards` 返回 `standards=[('spec:collab-standards','sha256:27ea357593086e6a','registry')]`、`estimatedTokens=949`。
- 看板：`/work-narratives` 顶部出现 675 条 `标准` 类型叙事（facets.total=723，byKind.standard=675），详情时间线展示入目录、修订提交、拒绝、再次提交、批准事件与前后版本/审批引用；真实截图 `work-narratives-standards.png`。