---
stories: [us-facet-context-surface-declaration, us-facet-context-surface-landing, us-facet-visible-files-surface, us-facet-context-surface-receipt, us-facet-context-surface-all-teams]
---

## Stories

- `us-facet-context-surface-declaration`
- `us-facet-context-surface-landing`
- `us-facet-visible-files-surface`
- `us-facet-context-surface-receipt`
- `us-facet-context-surface-all-teams`

# Proposal: agent-context-injection — agent 与团队运行时的上下文面与可见文件注入

## Why

agent 与 agent teams 运行时「拿到哪些上下文、哪些文件可见」今天散在四条路径里各写一套：agent-runner 的 dsh 物化（`agent-runner/compose.js`）、ACP workspace 物化（`agent-runner/compose-acp.js`）、cell 的 `dsh-profile.js` + `server/fleet-context.js`、tide worker 的 `facet chat`。没有一份声明、没有解析器、没有回执——harness 没有落位点时只 `log.warn` 后静默丢弃（如 doubao catalog `install=null`），团队成员「可见文件」只有共享盘 claim，操作者回答不了「这个 agent 这一回拿到了哪些上下文与可见文件」。

用户 2026-12-19 拍板：可见文件两层统一管（注入的上下文文件 + 工作区磁盘可见面）、所有智能体团队共用（tide 只是其中一个管开发的团队）、挂进 facet-core、首期机制全链（声明 → 解析 → 按 harness 事实标准落位 → 诊断/审计面；claude-code + doubao 两家代表 harness 真跑）。蓝图条目：`product-blueprints/facet-core.yaml` v34 的 5 条 `us-facet-context-surface-*` / `us-facet-visible-files-surface` 故事（13 条 AC）。

## What Changes

- **新增纯函数契约模块 `lib/context-surface.js`**：`validateContextSurfaceDeclaration`（未知字段 / 非法 access·scope 拒收并点名）· `resolveContextSurface`（确定性输出 `sections[]` + `visibleFiles[]` + `unmapped[]`，按 harness catalog 的 `install` / `moduleSupport` 判 landed / unmapped 与 reason）· `issueContextSurfaceReceipt`（`surfaceId` + `generatedAt`）· `contextSurfaceCounts`（复用 `lib/injection-surface.js` 的 `summarizeInjectionSurface`，不另算一份）· `writeContextSurfaceReceipt` / `readContextSurfaceReceipt`（`<workspace>/.facet-context-surface.json`）。
- **ACP 落位接线（`agent-runner/compose-acp.js`）**：`materializeAcpWorkspace` 物化后产出并写回执——claude-code：`CLAUDE.md` 管理块 + `.claude/skills` 落位逐项 `status=landed` 且 `target` 等于真实落盘路径；doubao（`install=null`）：instructions / skills 项 `status=unmapped` + `reason`（`no_instructions_file` / `no_skills_dir`）+ `source`，保留旧 `unmapped` 数组兼容但不再是唯一面；`spec.contextSurface` 返回回执。
- **可见文件统一清单**：`visibleFiles[]` 含 `layer=context`（注入的上下文文件：instructions 文件、skills 目录，路径与磁盘落位逐项一致）与 `layer=workspace`（团队共享盘 `{root, members}` 只在册成员可见 `read-write / scope=team`；`workspace.enabled` 的 `<home>/data` 为 `read-write / scope=private`；非成员不含共享根；unmapped 项不得出现在「已注入」清单）。
- **团队回合共用同一条链（`server/fleet-context.js`）**：导出 `resolveFleetTurnContextSurface`（用同一 `resolveContextSurface`：roster / memory / knowledge 进 sections，共享盘 / 私有区进 visibleFiles；不按 team id 写分支），团队成员回合把 `contextSurface` 回执摘要挂进 turn detail。
- **测试**：`test/context-surface.test.mjs`（声明校验 / 确定性 / 可见文件成员判定）· `test/context-surface-acp.test.mjs`（claude-code 真落盘对拍 + doubao 结构化 unmapped + MCP 同一 plan）· `test/context-surface-team.test.mjs`（非 tide 团队回合同 schema 对拍 + 无 `"tide"` 字面量分支）。
- **不做**：不新建第二套记忆 / 知识 / 工作区后端；不改 tide 调度台账与七步流程；不重写 dsh 运行时；不碰计费；首期不铺开全部 harness（机制 + 两家代表真跑，其余按 catalog 能力声明降级）；不做新沙箱 / 权限系统（复用既有 toolFace / workspace claim / acp-sandbox 边界）。

## Capabilities

### New Capabilities

- `agent-context-surface`: agent 与 agent teams 运行时的上下文面（sections）与可见文件（visibleFiles）的统一声明、解析、按 harness 事实标准落位、回执与审计——包括：声明可校验可复现；落不了要结构化点名（不静默）；可见文件共享 / 私有 / 注入三层同进一份清单；按 agent 读回执并与既有注入面记账同源；所有团队同一条链。

### Modified Capabilities

（无）

## Impact

- **新增**：`lib/context-surface.js`、`test/context-surface.test.mjs`、`test/context-surface-acp.test.mjs`、`test/context-surface-team.test.mjs`。
- **改动**：`agent-runner/compose-acp.js`（回执 + 落位状态 + `spec.contextSurface`，保持既有 `unmapped` 数组兼容）、`server/fleet-context.js`（`resolveFleetTurnContextSurface`）、`server/cron-runner.js`（turn detail 挂回执摘要）。
- **复用不重造**：harness 落位点用 `lib/harness-catalog.js` 的 `moduleSupport` / `moduleTarget`（`install.instructionsFile` / `skillsDir` / `commandsDir` / `rulesDir` / `subagentsDir`）；计数用 `lib/injection-surface.js` 的 `summarizeInjectionSurface`；共享盘成员语义沿用 `server/fleet-shared-workspace.js` 的 `members` allow-list；`workspace.enabled → <home>/data` + `AGENT_DATA_DIR` 沿用 `agent-runner/compose.js`。
- **数据源**：`product-blueprints/facet-core.yaml` v34（5 故事 / 13 AC）；change `agent-context-injection`。