# Spec Delta: agent-context-surface

## Purpose

agent 与 agent teams 运行时的「上下文面」：一份可校验的声明、确定性解析、按 harness 事实标准（instructions 文件 / skills 目录 / MCP session 行）的落位，与按 agent 可读的回执。上下文面同时覆盖「注入的上下文」（instructions/persona、skills、mcp、memory、knowledge）与「可见文件」（注入的上下文文件 + 工作区磁盘可见面：团队共享盘、私有 data 目录）。所有智能体团队（tide 只是其中一个管开发的团队）共用同一条链。

## ADDED Requirements

### Requirement: 上下文面声明可校验

系统 SHALL 提供 `validateContextSurfaceDeclaration(decl)`（`lib/context-surface.js`）：未知字段、非法 `access`（只认 `read｜read-write`）、非法 `scope`（`team｜private｜agent`）或非法 `layer`（`context｜workspace`）MUST 返回 `ok:false`，并在 `errors[]` 点名路径与合法取值，MUST NOT 静默忽略未知键。

#### Scenario: 非法 access 或未知字段被拒收并点名

- **WHEN** 声明带未知字段或 `access: "admin"` 之类的非法值
- **THEN** `validateContextSurfaceDeclaration` 返回 `ok:false`，`errors[]` 点名该路径与合法取值（read/read-write），MUST NOT 静默忽略

### Requirement: 上下文面解析确定且可复现

系统 SHALL 提供 `resolveContextSurface({ declaration, harness, subject })`：输出 `{ version, harness, sections[], visibleFiles[], unmapped[] }`，`sections[]` 逐项带 `kind`、`source`、`status`（`landed｜unmapped`）与 `target`/`reason`。同入参两次输出 MUST 逐字节一致（无时间戳）。

#### Scenario: 声明解析出确定性的 sections 与 visibleFiles

- **WHEN** 对一份 agent 声明 + 团队声明调 `resolveContextSurface()`
- **THEN** 返回 `sections[]`（instructions/skills/mcp/memory/knowledge 逐项带 source）与 `visibleFiles[]`（逐项带 path、layer、access、scope）；同入参两次 `JSON.stringify` 逐字节一致

### Requirement: 按 harness 事实标准落位，落不了结构化点名

`materializeAcpWorkspace`（`agent-runner/compose-acp.js`）SHALL 在物化后产出回执：landed 的 section 带 `target` 等于真实落盘路径；harness 无落位点（如 doubao `install=null`）时 MUST 记 `status=unmapped` + `reason` + `source`，MUST NOT 记成 `landed`，MUST NOT 只在日志 `warn` 后丢弃。MCP 行 SHALL 走既有 `acpMcpServers` 同一份 plan。

#### Scenario: claude-code 真落盘逐项对拍

- **WHEN** 用 claude-code 的 catalog 记录（`install.instructionsFile=~/.claude/CLAUDE.md`、`install.skillsDir=~/.claude/skills`）与一份含 persona、2 个 skills、MCP 声明的 surface 物化到临时 workspace
- **THEN** 磁盘出现 `CLAUDE.md` 管理块（含 persona）与 `.claude/skills/<name>/SKILL.md` 及 `.facet-skills.json` 记账；回执 sections 逐项 `status=landed` 且 `target` 等于实际落盘路径

#### Scenario: doubao 落不了点名原因而不是静默 warn

- **WHEN** 用 doubao 的 catalog 记录（`install=null`，仅 `execute.layout=instructions-file`）物化同一份声明
- **THEN** 回执里 instructions / skills 项 `status=unmapped` 且 `reason` 非空（no_instructions_file / no_skills_dir）并带 `source`；MUST NOT 记成 landed；MUST NOT 只在日志 warn 后丢弃

#### Scenario: MCP 同一份 plan 两家一致

- **WHEN** 同一份 MCP 声明分别给 claude-code（http 行）与 doubao（stdio-only，需桥）
- **THEN** 两家 session 行的 server 名与端点来自同一份 plan（`acpMcpServers` / `packMcpPlan`）；桥不可用时返回结构化失败并点名原因

### Requirement: 可见文件一层管

`visibleFiles[]` SHALL 同时列出：`layer='context'` 的注入上下文文件（路径与磁盘落位逐项一致）；`layer='workspace', scope='team', access='read-write'` 的团队共享盘（fleet 声明 `{root, members}` 时只在册成员可见）；`layer='workspace', scope='private', access='read-write'` 的私有 data 目录（`workspace.enabled=true` → `<home>/data`）。非成员、他人私有区 MUST NOT 出现。

#### Scenario: 共享盘只在册成员可见

- **WHEN** 团队声明 `workspace={root, members:[m1,m2]}`，分别解析 m1 与不在名单的 m3 的上下文面
- **THEN** m1 的 `visibleFiles` 含 `{path: root, layer: 'workspace', access: 'read-write', scope: 'team'}`；m3 的 `visibleFiles` 不含该 root

#### Scenario: 私有区只属于该 agent

- **WHEN** agent 声明 `workspace.enabled=true`（`descriptor.workspace → <home>/data`，子进程 env `AGENT_DATA_DIR`），解析该 agent 与同团队另一成员的上下文面
- **THEN** 该 agent 含 `{path: <home>/data, access: 'read-write', scope: 'private'}`；另一成员不含

#### Scenario: 注入的上下文文件与落位逐项一致

- **WHEN** 读 claude-code 落位后 `visibleFiles` 的 `layer='context'` 条目
- **THEN** 每条 `path` 与磁盘实际落位路径逐项一致；负例：`unmapped` 的项 MUST NOT 出现在「已注入」清单

### Requirement: 回执可读回且计数与既有注入面记账同源

每次物化 SHALL 写 `<workspace>/.facet-context-surface.json`：`surfaceId`（确定性部分 sha256 前 16 位）、`generatedAt`、`sections`、`visibleFiles`、`counts`；读面 SHALL 能按 workspace 读回（`readContextSurfaceReceipt`）。`counts` MUST 复用 `lib/injection-surface.js` 的 `summarizeInjectionSurface` 与 `readInjectionSurface` 同源一致；读不到的面如实 `null`，MUST NOT 以 0 冒充。

#### Scenario: 按 workspace 读回执

- **WHEN** 对一次已完成物化的 ACP workspace 读 `<workspace>/.facet-context-surface.json`
- **THEN** 返回含 `surfaceId`、`generatedAt`、`sections`（带 status 与 target/reason）、`visibleFiles`、`counts` 的回执，schema 与 `resolveContextSurface` 输出一致

#### Scenario: doubao 回执 unmapped 非空、不报绿

- **WHEN** 读 doubao（`install=null`）上的同一份声明的回执
- **THEN** `unmapped` 非空且逐项点名 reason；对应 section MUST NOT 为 `landed`

#### Scenario: 计数与既有注入面记账同源

- **WHEN** 将回执 `counts` 与 `summarizeInjectionSurface` 的同一组输入对拍
- **THEN** `servers` / `skillRoots` / `skillBytes` 逐字段一致；缺读面时为 `null` 而非 0

### Requirement: 所有智能体团队共用同一条上下文面链

团队回合（`server/fleet-context.js`）SHALL 用同一个 `resolveContextSurface` 产出该成员的回合上下文面（`resolveFleetTurnContextSurface`：roster / memory / knowledge 进 sections，共享盘 / 私有区进 visibleFiles），并在回合 `detail.contextSurface` 挂回执摘要（失败降级 `contextSurfaceError`，不阻断回合）。解析与团队侧代码 MUST NOT 按团队 id 写分支。

#### Scenario: 非 tide 团队同 schema

- **WHEN** 用 tide 团队声明与任一非 tide 团队声明分别调同一 resolver
- **THEN** 输出同 schema 的上下文面；`lib/context-surface.js` 与 `resolveFleetTurnContextSurface` 对 `"tide"` 字面量 grep 0 命中

#### Scenario: 非 tide 团队成员回合对拍

- **WHEN** 一个非 tide 团队的成员回合适配 `resolveFleetTurnContextSurface`
- **THEN** 回合 `detail.contextSurface` 与 resolver 输出一致（roster / memory / knowledge 逐项可追）；负例：只在 tide 路径存在的注入项在另一方缺席 → 判红