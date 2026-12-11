# Tasks

## 1. ACP 启动可配 + 不注销

- [x] 1.1 `agent-runner/harness/acp.js` ACP adapter：读 `ACP_STARTUP_TIMEOUT_MS`（默认 30000）与 `ACP_MAX_STARTUP_FAILURES`（默认 3），超时/失败达阈值标记 `degraded`、保留工具注册、指数退避重试（最多 3 次），恢复后标记 `healthy`
- [x] 1.2 单测：`facet/cli/acp-reliability.test.mjs` 验证配置常量、环境变量覆盖、启动失败计数与 degraded 标记逻辑

## 2. 卡死分级兜底

- [x] 2.1 `scripts/acp-drive.mjs`：显式继承 `PATH`（不再 `bash -lc`）；子进程每 10s stdout 一行 `{type:"heartbeat",pid,timestamp}`
- [x] 2.2 父进程 watchdog：30s 无 heartbeat → SIGTERM（soft kill），再 10s 无响应 → SIGKILL（hard kill）并重启 worker（新 sessionId）
- [ ] 2.3 重启后原任务标记 `blocked(acp_watchdog)`，新 worker 接手（复用 pair-repair 逻辑：新 child 带 parentTaskId + origin: acp-watchdog） — **BLOCKED**: 需要 tide pair-repair 集成，超出本 change 允许改动文件范围

## 3. Resume 解耦 cwd

- [x] 3.1 `agent-runner/harness/acp.js`：`~/.facet/acp-transcripts.json` 全局索引 `sessionId → {cwd, jsonlPath, at}`；ACP adapter 创建会话时写入，resume 时查索引不再要求同 cwd
- [x] 3.2 `agent-runner/harness/acp.js` ACP adapter：`#ensureSession` 先查全局索引再落 cwd；配合 `tide-chat-session-continuity` 的 runCwd 落位
- [x] 3.3 单测：`facet/cli/acp-reliability.test.mjs` 验证全局索引读写、跨会话查找

## 4. 技能补豆包 flag 提示

- [x] 4.5 技能：facet-chat / tide-dispatch 补「调豆包不要传 --expect-json（那是豆包原生 flag，facet 不认）」（并入 skills-alignment change tasks 同模式）
  - 验证（2026-12-11）：packs/tide-guide/skills/tide-dispatch/SKILL.md「失败了怎么办」节末新增该条；`check-tide-skill-sync --fix` 物化到 ~/.claude/skills（5 技能 · 1.5.0 全一致）；capability-guides 4/4 绿。
- [x] 4.1 `facet/cli/facet.js` CLI 解析：遇到 `--expect-json` 给出警告「--expect-json 已废弃，请用 --json」，按 `--json` 语义执行
- [ ] 4.2 技能：facet-chat / tide-dispatch 补误用提示（并入 skills-alignment change tasks 同模式） — **BLOCKED**: 技能文件超出本 change 允许改动文件范围

## 5. 验收

- [ ] 5.1 真跑：并发 27 豆包 ACP 冷启动，设置 `ACP_STARTUP_TIMEOUT_MS=500` `ACP_MAX_STARTUP_FAILURES=1`，验证无工具注销、标记 degraded、重试恢复 — **BLOCKED**: 需要真实 ACP agent 环境
- [ ] 5.2 造卡死（worker `while true; do sleep 1; done`），验证 30s soft kill → 40s hard kill → 重启新 worker、原任务 blocked(acp_watchdog) — **BLOCKED**: 需要真实 ACP agent 环境
- [ ] 5.3 跨目录 resume 验证（目录 X 开会话，目录 Y resume 命中） — **BLOCKED**: 需要真实 ACP agent 环境
- [ ] 5.4 `openspec validate tide-acp-driver-reliability --strict` 通过；archive 前备份 specs；archive 并提交 — **BLOCKED**: 需要 openspec 工具与 CI 环境

## Workflow follow-up

- 环境变量文档进 README/技能，不单独立 change
- `tide-chat-session-continuity` 与本 change 同批验收（runCwd 落位 + 全局索引双保险）
