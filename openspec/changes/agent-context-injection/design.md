# Design: agent-context-injection

## 背景（2026-12-19 基线实测，base=main 8649d0e85）

| 既有物 | 现状 | 缺口 |
|---|---|---|
| `agent-runner/compose-acp.js` `materializeAcpWorkspace` | 按 harness catalog 的 `install.instructionsFile` / `skillsDir` 物化：`CLAUDE.md` 管理块（`facet:instructions:<packId>`）+ `.claude/skills` + `.facet-skills.json` 记账；返回 `{workspace, dataDir, dataQuotaMb, unmapped, unmappedModules, layout, toolFace}`（:85-238） | 不支持时只 `log.warn` + `unmapped` 字符串数组（:129-136 / :151 / :179 / :285）；`unmappedModules` 只有 kind 名无 reason；无回执文件；可见文件未成清单 |
| `lib/harness-catalog.js` | `moduleTarget(harness, kind)` / `moduleSupport(harness, kind)`（`{level:'landing'|'unsupported', path?|reason?}`）/ `getHarness(name)`；`MODULE_DIR_FIELDS` = commandsDir/rulesDir/subagentsDir/instructionsFile（:81） | claude-code `install = {instructionsFile:~/.claude/CLAUDE.md, skillsDir:~/.claude/skills, commandsDir, rulesDir, subagentsDir}`；doubao / dsh `install=null`（仅 `execute.layout=instructions-file`）——`moduleSupport('doubao','instructions')` 得 `unsupported` + reason |
| `agent-runner/compose.js` | `materializeAgentHome`（:128）：DSH_HOME 物化；`workspaceChildEnv`（:529-553）把 `workspace.enabled` 的 `<home>/data` 以 `AGENT_DATA_DIR` 给孩子 | 私有区路径规则只藏在函数里，不在任何清单上 |
| `server/fleet-shared-workspace.js` | `resolveTurnFleetWorkspace(job)`（:44-62）：`{root, members}`，members 在册才共享（不在册返回 null）；claim → turn cwd → finally release | 共享盘可见性只在 claim 逻辑里，无按成员可读的「可见文件」读数 |
| `server/fleet-context.js` | `buildFleetContext`（:462）渲染 `{{fleetContext}}`：roster / 自身轮次 / memory / doc / 知库 digest（TOTAL_LIMIT 24KB、知识 ≤1200 字） | 无「这次团队回合的上下文面」结构；roster/memory/knowledge 只在渲染出的文本里 |
| `dsh-profile.js` `readInjectionSurface`（:1465） / `lib/injection-surface.js` | `{servers, skillRoots, skillBytes}`，日志一行 + `/api/ready` 读面；`summarizeInjectionSurface` / `describeInjectionSurface` | 只覆盖 cell dsh profile；ACP workspace / 团队回合无同形读数 |
| `facet/cli/facet.js` | tide worker 走 `acpSystemPrompt`（`_meta.systemPrompt.append`）+ `acpMcpServers`（:6610-6740） | 与 compose-acp / dsh-profile 各一套字段与能力判定 |

## 决策

### D1 — 新模块 `lib/context-surface.js`：纯函数契约，不接数据库、不写台账

一个模块承担「声明 → 校验 → 解析 → 回执」，所有下游（compose-acp / fleet 回合 / 读面）消费同一份输出：

| 导出 | 语义 |
|---|---|
| `SURFACE_SECTION_KINDS` / `SURFACE_ACCESS` / `SURFACE_SCOPES` / `SURFACE_LAYERS` | 常量：`instructions｜skills｜mcp｜memory｜knowledge`；`read｜read-write`；`team｜private｜agent`；`context｜workspace` |
| `validateContextSurfaceDeclaration(decl)` | 返回 `{ ok, errors: [{ path, code, message }] }`：未知字段、非法 `access`（只认 `read`/`read-write`）、非法 `scope`、非法 `layer` 逐条点名并给合法取值；`ok:false` 时调用方（CLI / 测试）非零退出，不静默忽略 |
| `resolveContextSurface({ declaration, harness, subject })` | 确定性输出（无时间戳；同入参两次 `JSON.stringify` 逐字节一致）：`{ version:1, harness, sections[], visibleFiles[], unmapped[] }`。每个 section：`{ kind, source, status:'landed'|'unmapped', target?, reason? }`；落位判定走 `moduleSupport` / `moduleTarget`（instructions 对 `install.instructionsFile`；skills 对 `install.skillsDir`；mcp 走 session 行，恒 `landed`；memory/knowledge 是回合注入段，按 source 声明 `landed`）。`unmapped` = `sections.filter(status==='unmapped').map({kind, reason, source})`（结构化，不是字符串数组） |
| `visibleFiles` 生成规则 | `layer:'context'`：landed 的 instructions 文件、skills 目录（路径 = 真实落位路径；unmapped 的不列）；`layer:'workspace', scope:'private', access:'read-write'`：`workspace.enabled` 的 `<home>/data`；`layer:'workspace', scope:'team', access:'read-write'`：共享盘 `{root, members?}` —— `subject.memberId` 不在 `members`（非空名单）里时 SHOULD NOT 出现（与 `resolveTurnFleetWorkspace` 同语义） |
| `issueContextSurfaceReceipt(surface, { now })` | 回执 = `{ ...surface, surfaceId: sha256(canonicalJson(surface)).slice(0,16), generatedAt: ISO }`；`surfaceId` 只看确定性部分 |
| `contextSurfaceCounts(surface)` | `{ servers, skillRoots, skillBytes }`，直接调 `summarizeInjectionSurface`（`lib/injection-surface.js`）——与 `readInjectionSurface` 同源字段，不另算一份；读不到的面如实 `null`，不以 0 冒充 |
| `writeContextSurfaceReceipt(workspace, receipt)` / `readContextSurfaceReceipt(workspace)` | 落盘 `<workspace>/.facet-context-surface.json`；读回 `null` 当文件不在（不造空壳） |

### D2 — `materializeAcpWorkspace` 产出回执（claude-code 真落盘 + doubao 结构化 unmapped）

- 物化结束（含 `materializeDeclaredModules`）后组装 `declaration`（来自 `descriptor` / `entry.metadata`）：persona→instructions、`descriptor.skills`→skills、`descriptor.mcpServers`→mcp、`workspace.enabled`→私有 data；共享盘若 `descriptor.workspace.shared` 在场→team root。
- 调 `resolveContextSurface` + 把**实际落位结果**写回 status/target：persona 文件真实路径、skills 目录真实路径；落不了的带 `reason`：`no_instructions_file` / `no_skills_dir`（来自 `moduleSupport(...).reason`，保持既有 warn 不删）。
- 写 `<workspace>/.facet-context-surface.json`，`spec.contextSurface` 返回回执；旧字段 `unmapped` / `unmappedModules` 保持兼容（由回执派生，不另算）。
- MCP：沿用 `acpMcpServers` / `acpPackMcpServers` 现有 plan 生成 session 行，不在本 change 写第二个端点解析器；桥接不可用照旧结构化失败。
- 代表判定：claude-code（`install.instructionsFile=~/.claude/CLAUDE.md`、`skillsDir=~/.claude/skills`）与 doubao（`install=null`，`moduleSupport` 的 `unsupported` 带 reason）——两家走同一 `resolveContextSurface`，只是 catalog 记录不同。

### D3 — 可见文件：三层同进 `visibleFiles[]`，同一份清单

- `layer='context'`：本回落实测落位的上下文文件（`CLAUDE.md` 管理块、`.claude/skills/<name>/SKILL.md` 的根目录）。
- `layer='workspace', scope='private'`：`workspace.enabled` → `<home>/data`（`AGENT_DATA_DIR`），`access:'read-write'`。
- `layer='workspace', scope='team'`：fleet 声明 `workspace {root, members}` → 在册成员可见；非成员解析结果不含该 root（负例）。
- 负例：`status:'unmapped'` 的 section MUST NOT 出现在 `visibleFiles` 的 `layer='context'` 里。

### D4 — 团队回合与所有团队共用（`server/fleet-context.js`）

- 导出 `resolveFleetTurnContextSurface({ fleet, member, harness, homeDir, dataDir })`：用**同一个** `resolveContextSurface`——把 roster / memory / knowledge 作为 sections（source 记 `fleet-context:*`），把 shared root / private data 作为 visibleFiles；**不按团队 id 写分支**（`lib/context-surface.js` 与 `server/fleet-context.js` 新增代码对 `"tide"` 字面量 0 命中）。
- `server/cron-runner.js` 在成员回合结果 `detail.contextSurface` 挂回执摘要（`surfaceId` / `sections` 状态计数 / `unmapped`），失败降级不阻断回合（挂 `contextSurfaceError`）。
- 验收用非 tide 团队 fixture（任意 fleet 模板，如 `personal-staff-fleet` 或最小 fixture）：同一 resolver 同 schema 输出；负例：只在 tide 路径存在的注入项在另一方缺席 → 红。

### D5 — 复用既定事实标准，不造第二套

- prompt / instructions：`install.instructionsFile` 管理块（既有 `facet:instructions:<packId>` 标记）；skills：`install.skillsDir` 目录 + `.claude/skills/<name>/SKILL.md`（既有）；MCP：session `mcpServers` 行（既有 `acpMcpServers` plan）。
- 不新建记忆/知识/工作区后端；不改 tide 台账；不改 dsh 运行时；不碰计费；不做新沙箱/权限系统。
- 回执侧写面只在 `<workspace>/.facet-context-surface.json`（随 workspace 生存期），不新开数据库表。

## 风险与回滚

- `materializeAcpWorkspace` 返回体新增 `contextSurface`：纯增量，既有调用方只读旧字段不受影响；`unmapped` 数组保留派生。
- 新增 `.facet-context-surface.json` 文件：若 harness 把 workspace 当用户目录扫描，文件名以 `.` 开头且不在 skills 根下；测试断言 `.facet-skills.json` 记账集合不含它。
- `cron-runner` 挂 `detail.contextSurface` 用 try/catch 降级：resolver 抛错不阻断回合（`contextSurfaceError` 记录），既有回合验收命令必须仍全绿。
- 回滚点：删回执写入调用即回到今天行为；`resolveContextSurface` 为纯函数无状态。