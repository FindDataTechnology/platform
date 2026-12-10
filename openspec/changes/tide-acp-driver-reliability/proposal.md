# Proposal

## Why

ACP 驱动是 tide 派发的执行面，但三个实锤缺陷在规模化时线性放大：
1. **启动超时 4s + 10 次失败自动注销工具**：27 server 扇出时 11 个超 4s（单发 97ms）→ MCP 卸载工具面，worker 无工具可调（记忆："会话内 MCP 工具消失的真因：远端 4s 预算 + 10 次失败注销"）
2. **卡死是常态、无分级兜底**：`acp-drive.mjs` 用 `bash -lc` 丢 PATH、无 heartbeat、无 watchdog、卡死不自愈（记忆："ACP 卡死兜底 + driver 两 bug"）
3. **跨进程 resume 绑 cwd**：`~/.claude/projects/<cwd>/<uuid>.jsonl`，换 cwd 即失联；`tide-chat-session-continuity` 补了 runCwd 但 ACP adapter 自身的 resume 仍依赖同 cwd transcript

## What Changes

- **ACP 启动**：把 4s 预算改为可配置（env `ACP_STARTUP_TIMEOUT_MS`，默认 30s），把 10 次失败改为可配置（`ACP_MAX_STARTUP_FAILURES`，默认 3），失败时不注销工具而是标记 degraded 并重试
- **卡死兜底分级**：`acp-drive.mjs` 加 heartbeat（每 10s ping）、watchdog（30s 无响应 kill 重启）、PATH 显式继承（不再 `bash -lc` 丢 PATH），分级：hang → soft kill → hard kill → 标记任务 blocked 并触发 tide pair-repair
- **ACP resume 解耦 cwd**：adapter 的 session/resume 用 sessionId 为键查全局 transcript 索引（`~/.facet/acp-transcripts.json`：sessionId → cwd + jsonl 路径），不再要求同 cwd；配合 `tide-chat-session-continuity` 的 runCwd 落位，彻底解耦
- `--expect-json` 误用文档化：技能明确标注「豆包 CLI 正确用法：不要 --expect-json，用 --json」

## Capabilities

### New Capabilities
- `acp-driver-reliability`: ACP 驱动的可靠性闭环——可配置启动超时/重试、分级卡死兜底、跨 cwd resume、显式 PATH 继承。

### Modified Capabilities
（无——底层 ACP 协议不动，只补驱动侧鲁棒性）

## Impact
- `scripts/acp-drive.mjs`：心跳、看门狗、PATH 显式、重试策略
- `facet/cli/facet.js` ACP adapter：启动超时/失败阈值可配、resume 查全局索引、不注销工具改标记 degraded
- `~/.facet/acp-transcripts.json`：sessionId → cwd + jsonl 路径索引
- 技能：facet-chat / tide-dispatch 补 ACP 可靠性参数与 `--expect-json` 误用提示