# project-container Specification

## Purpose
Establishes Project as the web-side top-level container: a persisted server-side entity with identity (id + display name) that sessions, knowledge-base collections, and scheduled tasks attribute to — while the workspace path remains the engine-facing contract unchanged.

## Requirements

### Requirement: A project is a persisted entity, not just a directory name
The server SHALL maintain a projects store keyed by a stable id, each record carrying display name, backing directory path, owner, and created/updated timestamps. `POST /api/projects` SHALL create the record together with its directory; the store SHALL expose a list endpoint returning `{ id, name, path }` per project. A rename SHALL change only the display name; the backing path SHALL NOT move or change.

#### Scenario: create yields a stable id
- **WHEN** a client creates a project by name
- **THEN** the response carries an id that the project keeps across renames and process restarts

#### Scenario: rename does not disturb the path
- **WHEN** the user renames a project
- **THEN** the record's path is unchanged and no runtime or workspace switch is triggered

### Requirement: Sessions, collections, and scheduled tasks carry an optional project attribution
`chat_sessions`, document collections, and cron jobs SHALL each carry a nullable project reference. New rows created while a project context is active SHALL be stamped with that project's id; rows created without one (including all desktop-origin rows) SHALL remain NULL. Attribution is additive: no existing column, key, or API field is repurposed.

#### Scenario: web session under a project is attributed
- **WHEN** a session's first turn is mirrored while the active web project context is P
- **THEN** the session row references P

#### Scenario: unattributed rows stay unattributed
- **WHEN** a session, collection, or job exists with no project reference (legacy data or desktop origin)
- **THEN** it remains valid and renders under the fallback group without migration

#### Scenario: attribution never gates engine behavior
- **WHEN** any row is stamped, changed, or cleared of a project reference
- **THEN** the runtime workspace contract (path validation, cwd, restart semantics) is untouched

### Requirement: The default project is a fallback view, not a stored assignment
The web surfaces SHALL present unattributed sessions, collections, and tasks under a "默认项目" group derived at read time. Historical rows SHALL NOT be rewritten into a real default-project record; clearing or lacking attribution is always representable.

#### Scenario: legacy content groups under 默认项目
- **WHEN** the web project list is rendered and unattributed rows exist
- **THEN** they appear under a read-time 默认项目 group, distinguishable from real projects (e.g., not renamable/deletable as a project)

### Requirement: Web groups by project; desktop keeps directory grouping
The web surface SHALL present Project as the top-level organizing concept for sessions, knowledge collections, and scheduled tasks. The desktop surface SHALL keep the existing directory-grouped session organization with unchanged behavior. The fork SHALL follow the established desktop/web surface distinction; no deployment can make the desktop present path-less grouping or the web lose project grouping.

#### Scenario: identical data renders differently per surface
- **WHEN** the same account with a mixed session list is opened on web and on desktop
- **THEN** web groups sessions by project (attributed) with the 默认项目 fallback, and desktop groups them by workspace path exactly as today

#### Scenario: desktop-origin sessions are not force-attributed
- **WHEN** a user creates and runs sessions on desktop
- **THEN** no project id is written for those rows, and web sees them under 默认项目

### Requirement: 卡片（任务）可携带项目归属，默认项目是读时兜底

任务记录 SHALL 可携带一个可空的项目引用；流转卡片是任务的一种读取形态，故卡片同样携带该
引用。该字段与既有的会话、文档集合、定时任务归属使用同一语义：有上下文的写入 SHALL 落项目
标识，无上下文的写入 SHALL 落空，空归属在读取时归入「默认项目」这一读时分桶，MUST NOT 被
改写成真实项目记录。

项目归属 MUST NOT 参与任务调度、派单、执行或签收的任何判定——它只回答「这条工作属于哪个项目」，
与既有的 `projectId` 透传纪律一致。

#### Scenario: 卡片按项目筛出

- **WHEN** 用户按项目 P 筛选流转面
- **THEN** 只呈现项目归属为 P 的卡片与无归属卡片中的「默认项目」分桶（当选择默认项目时）

#### Scenario: 归属为空不阻断写入

- **WHEN** 在没有项目上下文的情况下创建一条任务
- **THEN** 该任务以空项目归属保存成功
- **AND** 读取时归入默认项目

#### Scenario: 归属不改执行

- **WHEN** 两条除项目归属外完全相同的任务各自执行
- **THEN** 两者的执行态与签收语义完全相同

### Requirement: 项目有概览读面

系统 SHALL 提供一个按项目汇总的只读概览，返回该项目的计数（会话、文档集合、任务、流转卡片）、
最近活动、以及需要人处理的数量（在途与待签收）。概览 MUST 只调用各对象既有的读路径，
MUST NOT 另建状态机或第二份真相。

概览的每个计数 SHALL 来自它所属对象的读面；某一类对象读取失败时，该项 SHALL 呈现为「未知」，
MUST NOT 呈现为 0——把读失败画成零与把读失败画成空板是同一类谎。

#### Scenario: 项目概览返回计数

- **WHEN** 请求某个项目的概览
- **THEN** 返回该项目的会话、文档集合、任务、卡片计数与待签收数

#### Scenario: 单项读取失败呈现未知

- **WHEN** 卡片读面在组装概览时失败
- **THEN** 卡片该项呈现「未知」
- **AND** 其余各项照常返回

#### Scenario: 概览不是写入口

- **WHEN** 用户打开项目概览
- **THEN** 概览本身不提供任何写入动作
- **AND** 其内的每个入口指向该对象所属车道自己的既有端点
