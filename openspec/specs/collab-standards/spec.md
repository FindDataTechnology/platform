# collab-standards Specification

## Purpose

长期标准目录（collab-standards/1）：把产品蓝图、OpenSpec 规范、工作区约束、skills/rubrics 编目为带内容寻址版本、owner、appliesTo、来源与审批引用的目录，通过显式修订审批切换生效版本，并把标准入目录/变更/修订事件写入 Work Narrative 与上下文包。

## Requirements

### Requirement: 长期标准目录扫描与内容寻址版本

系统 SHALL 提供确定性标准扫描：来源覆盖仓库内 `product-blueprints`（YAML）、`openspec/specs`（spec.md）、工作区约束（`constraints/*.md`，默认 sibling `../constraints` 或 `FACET_COLLAB_CONSTRAINTS_DIR`）、`skills/*/SKILL.md`、`packs/*/skills/*/SKILL.md` 与可选 `rubrics/**/*.md`。每项标准 MUST 具有稳定 `id`、`kind`、`title`、`owner`、`appliesTo`、`status`、`sourceRef`、`contentHash` 与由内容哈希派生的 `version`（`sha256:<16 hex>`）；重复 id MUST 以 `COLLAB_STANDARD_DUPLICATE` 具名拒收。未变化文件重复刷新 MUST 幂等不新增版本；内容变化 MUST 生成新版本并记录变更事件，旧版本内容 MUST 保留且标记 `superseded`。

#### Scenario: 标准扫描确定性、刷新幂等与内容变更生成新版本
- **WHEN** 对真实标准文件执行两次扫描/刷新，随后修改某份标准内容再刷新一次
- **THEN** 两次未变化扫描描述符字节一致且刷新 `changed=0`；每项标准有 id/kind/version/contentHash/sourceRef/owner/appliesTo/status；修改后刷新 `versionsAdded=1` 并追加 `standard_version_changed` 事件，旧版本仍可读取且状态为 `superseded`，新版本状态为 `effective`

### Requirement: 标准目录 PostgreSQL 持久化与不可覆盖版本历史

系统 SHALL 在共享 PostgreSQL 5432 实例（默认 `facet` 库，与其他长期协作表逻辑隔离）持久化 `collab_standards`、`collab_standard_versions`、`collab_standard_revisions` 与 `collab_standard_events`。`collab_standards.active_version` MUST 指向当前生效版本；版本行 MUST 保存完整内容、内容哈希、来源、owner、appliesTo、审批引用与状态，且同一 `(standard_id, version)` 一旦存在 MUST NOT 被覆盖；事件账本 MUST append-only 记录入目录、版本变更、修订提交/拒绝/批准。

#### Scenario: 真实 PG 中建立目录、保留历史并防止覆盖
- **WHEN** 在临时 PG 数据库刷新目录、修改标准内容再刷新，并读取标准详情/版本/事件
- **THEN** `GET`/store 返回 activeVersion、内容哈希、版本列表（新 effective、旧 superseded 且旧内容保持原样）与事件列表；相同内容重复刷新不新增版本且不改变 `updatedAt`

### Requirement: 标准修订提议、拒绝、重新提交与批准

系统 SHALL 提供修订生命周期：提交（`proposed`）、拒绝、重新提交与显式批准。`active_version` MUST 仅在批准后切换，未批准草稿 MUST NOT 改变生效版本。批准权限 MUST 允许标准 owner 或由 `lib/rbac-decision.js` 对 `action=update`、`resource=standard:<id>` 返回 allow 的审批人；批准 MUST 生成带审批引用的生效新版本并把旧版本标为 `superseded`。

#### Scenario: 提议→拒绝→重新提交→批准与未授权拒绝
- **WHEN** 对某生效标准提交修订，未授权审批者尝试批准，owner 拒绝，再重新提交并由 owner 或 RBAC 授权审批者批准，最后重复批准；另提交无变化内容与冲突版本
- **THEN** 提交与拒绝期间 activeVersion 不变；未授权批准被拒且修订保持 proposed；拒绝记录 `decidedBy/decidedAt/decisionReason/approval`；批准后 activeVersion 切到新版本、新版本 effective 且带审批 JSON、旧版本 superseded；重复批准返回 `COLLAB_STANDARD_REVISION_STATE`；缺少审批人/权限不足/无变化/版本冲突分别返回 `COLLAB_STANDARD_APPROVER_REQUIRED`/`COLLAB_STANDARD_APPROVAL_FORBIDDEN`/`COLLAB_STANDARD_NO_CHANGE`/`COLLAB_STANDARD_VERSION_CONFLICT`

### Requirement: 标准修订叙事与审批引用事件

Work Narrative MUST 支持 `standard` 类型；刷新目录、版本变更、修订提交、拒绝与批准 MUST 写入 `narrativeId=standard:<standardId>` 的叙事（kind=`standard`，subjectId=`standardId`，space=`collab-standards`）并追加对应事件。修订提交、拒绝与批准事件 MUST 携带 `previousVersion`、目标 `version`、`revisionId` 与 `approval` 引用（提交为 proposed 引用，拒绝/批准含 decision/by/at/reason），事件 `refs` MUST 包含标准与修订引用（批准事件含前后版本引用），并同步到标准叙事的时间线；现有 `work_narratives.kind` CHECK 约束 MUST 兼容迁移以接受 `standard`。

#### Scenario: 修订与批准产生带前后版本与审批引用的标准叙事事件
- **WHEN** 通过标准目录提交、拒绝、重新提交并批准一条修订，随后读取 `standard:<standardId>` 叙事及事件
- **THEN** 叙事 kind=`standard` 且 phase 随生效版本更新；存在 `standard_revision_submitted`、`standard_revision_rejected` 与 `standard_revision_approved` 事件；每条事件含 `meta.previousVersion/meta.version/meta.revisionId/meta.approval`；批准事件 approval 含 `decision=approved/by/reason` 且 refs 含前后版本与 revision 引用

### Requirement: 未批准修订不进入上下文包生效标准

上下文包构建与加载 MUST 支持通过标准目录（`standardsCatalog` 或 `standardsStore`）把叙事引用的标准解析为目录中 `active_version` 且版本状态为 `effective` 的生效版本；标准状态非 effective、草稿/提议/拒绝/已取代版本 MUST NOT 出现在上下文包生效标准中，即使叙事 metadata 或事件引用指向未批准的提议版本。批准生效后同一叙事引用 MUST 解析到新的 active 版本并标记 `versionSource=registry`。缺失目录条目时保留原叙事引用行为。

#### Scenario: 提议中引用仍解析到旧生效版本，批准后解析到新版本
- **WHEN** 标准 A 处于 v1 生效并提交未批准修订 v2，叙事 metadata 引用 `A@v2` 并分别用批准前/批准后的目录构建或加载上下文包
- **THEN** 批准前上下文包只出现 A@v1（不出现 v2）；批准后上下文包 A 解析为 v2 且 `versionSource=registry`；拒绝或 proposed 修订不改变解析结果

### Requirement: 标准目录 HTTP、CLI 与看板入口

系统 MUST 提供标准目录 HTTP、CLI 与看板入口并保持与 Work Narrative 相同鉴权姿态（已认证 200、匿名 401、缺 PG 503 不伪造空数据）：`/api/collab/standards*` 读写 API、`facet standards` CLI、`/work-narratives` 标准类型与筛选、context CLI/MCP 目录解析。

#### Scenario: CLI/API 完成目录刷新与修订审批并返回真实结果
- **WHEN** 通过 `GET/POST /api/collab/standards`（列表/详情/修订/revisions/refresh/revisions/approve/reject）或 `facet standards <list|show|refresh|revisions|propose|approve|reject>` 刷新目录、列出/查看标准、提交修订、未授权批准被拒、owner 批准并按状态查询修订
- **THEN** HTTP 返回对应 200/201/400/401/403/404/409 与 JSON 错误码，CLI 返回一行 JSON 且退出码 0/1/2；批准后标准 activeVersion 与叙事 phase 更新；看板类型映射含 `标准`
