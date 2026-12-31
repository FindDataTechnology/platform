# artifact-ledger Specification

## Purpose
把 Artifact（产出物）提升为人可读、可评、可追溯、可复用的一等成果对象：定义 artifact 契约/版本/revision/评审/发布门禁/新鲜度，经共享 PG 存储、HTTP/CLI 与 `/artifacts` 看板管理，并提供架构产出物技能包。

## Requirements

### Requirement: Artifact 契约与版本规则
系统 SHALL 在 `lib/artifact-ledger.js` 提供 `work-artifact/1` 契约、kind/audience/status 枚举与渲染器注册表（`markdown/diagram/html/image/evidence/json/pdf/code/link`），并按内容指纹维护 `revision/version`。

#### Scenario: 内容变更自动递增 revision 并使旧审批失效
- **Given** 一份已登记且当前版本已 `approve` 的产出物
- **When** 以相同 id 重新登记且语义内容发生变化
- **Then** `revision + 1`、`version` 默认为 `rN`、状态回到 `draft`、`publishedAt` 清空；旧 revision 的审批不参与当前评审状态，`canPublishArtifact` 返回 `ARTIFACT_APPROVAL_REQUIRED`

#### Scenario: 内容未变保持版本与状态
- **Given** 一份已通过评审的产出物
- **When** 以相同 id 重复登记且语义内容未变
- **Then** `revision` 与 `status` 保持不变，不产生虚假新版本

### Requirement: PG 存储与租户隔离
系统 SHALL 提供 `lib/artifact-ledger-store.js`，仅连接共享 PostgreSQL 5432，维护 `work_artifacts`、`work_artifact_reviews`、`work_artifact_events` 三表；所有查询按 `tenant_id` 隔离；缺失 PG 时报 `ARTIFACT_PG_REQUIRED`，不降级到 SQLite/本地文件。

#### Scenario: 评审绑定当前 revision 且同毫秒有序
- **Given** 针对同一产出物当前 revision 连续提交多条评审（时间戳可能相同）
- **When** 计算评审状态与发布门禁
- **Then** 按插入顺序（PG `seq` / 稳定顺序）取最新非 comment 决定；提交旧 revision 或错误 version 的评审返回 `ARTIFACT_REVISION_STALE`；`reject/request_change` 置 `changes_requested` 并清除已发布时间

#### Scenario: 发布门禁与归档
- **Given** 当前 revision 尚未通过评审，或产出物已归档
- **When** 调用发布
- **Then** 分别返回 `ARTIFACT_APPROVAL_REQUIRED` / `ARTIFACT_ARCHIVED`（HTTP 409），不得发布

### Requirement: HTTP API 与 CLI 可见面
系统 SHALL 提供 `artifact-api/1` 路由 `/api/artifacts*` 与 `facet artifact register|list|show|review|publish|archive|stats` 命令，匿名 401、跨租户 403、缺 PG 503、校验 400、不存在 404、冲突 409。

#### Scenario: 文件登记与新鲜度
- **Given** 一份存在的 HTML 架构文件
- **When** 通过 CLI `register --file` 登记并读取详情
- **Then** renderer 推断为 `html`，内容内联入账本，`freshness.state = ok`；文件被删除或变更后分别报告 `missing` / `modified`

### Requirement: 人侧产出物看板
系统 SHALL 提供 `/artifacts` 静态看板，展示统计、筛选、按 renderer 的成果预览（HTML 在 sandbox iframe 中可滚动）、来源/证据/新鲜度、评审按钮、发布/归档门禁、评审记录与事件血缘；观测看板与内置 dashboard 目录提供入口。

#### Scenario: 登记→评审→发布→修订→重审可见
- **Given** 一份真实登记的架构产出物
- **When** 在 API/界面通过评审并发布，随后内容更新为 v4 重新登记
- **Then** 看板显示新 revision 回到 draft、旧通过失效；重审发布后事件血缘含 created/reviewed/published 记录且可预览架构图

### Requirement: 架构产出物技能包
系统 SHALL 提供 `packs/architecture-artifacts`，包含 `architecture-artifact`、`diagram-as-code`、`artifact-review` 三个技能，覆盖 arc42-lite/C4/ADR/图即代码范式与评审检查表，并通过技能结构闸与 pack manifest 校验。

#### Scenario: 结构与 manifest 校验
- **Given** `packs/architecture-artifacts` 与三个 `SKILL.md`
- **When** 运行 `node scripts/check-skill-structure.mjs --pack packs/architecture-artifacts --strict` 并以 SKILL.md 水合 manifest 后调用 `validatePackManifest`
- **Then** 退出码 0、无结构债务、manifest 校验 0 错误；每个技能引用的 `references/*.md` 均真实存在
