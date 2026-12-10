# Tasks

## 1. ACP 启动可配 + 不注销

- [ ] 1.1 `facet/cli/facet.js` ACP adapter：读 `ACP_STARTUP_TIMEOUT_MS`（默认 30000）与 `ACP_MAX_STARTUP_FAILURES`（默认 3），超时/失败达阈值标记 `degraded`、保留工具注册、指数退避重试（最多 3 次），恢复后标记 `healthy`
- [ ] 1.2 单测：并发 27 server 冷启动，设置超时 500ms，验证无工具被注销、标记 degraded、重试后恢复

## 2. 卡死分级兜底

- [ ] 2.1 `scripts/acp-drive.mjs`：显式继承 `PATH`（不再 `bash -lc`）；子进程每 10s stdout 一行 `{type:"heartbeat",pid,timestamp}`
- [ ] 2.2 父进程 watchdog：30s 无 heartbeat → SIGTERM（soft kill），再 10s 无响应 → SIGKILL（hard kill）并重启 worker（新 sessionId）
- [ ] 2.3 重启后原任务标记 `blocked(acp_watchdog)`，新 worker 接手（复用 pair-repair 逻辑：新 child 带 parentTaskId + origin: acp-watchdog）

## 3. Resume 解耦 cwd

- [ ] 3.1 `~/.facet/acp-transcripts.json` 全局索引：`sessionId → {cwd, jsonlPath, at}`；ACP adapter 创建会话时写入，resume 时查索引不再要求同 cwd
- [ ] 3.2 `facet/cli/facet.js` ACP adapter：`session/resume` 先查索引再落 cwd；配合 `tide-chat-session-continuity` 的 runCwd 落位
- [ ] 3.3 单测：目录 X 创建会话，目录 Y `--resume <sid>` 续接命中（同 sid、上下文连续）

## 4. `--expect-json` 显性废弃

- [ ] 4.1 `facet/cli/facet.js` CLI 解析：遇到 `--expect-json` 给出警告「--expect-json 已废弃，请用 --json」，按 `--json` 语义执行
- [ ] 4.2 技能：facet-chat / tide-dispatch 补误用提示（并入 skills-alignment change tasks 同模式）

## 5. 验收

- [ ] 5.1 真跑：并发 27 豆包 ACP 冷启动，设置 `ACP_STARTUP_TIMEOUT_MS=500` `ACP_MAX_STARTUP_FAILURES=1`，验证无工具注销、标记 degraded、重试恢复
- [ ] 5.2 造卡死（worker `while true; do sleep 1; done`），验证 30s soft kill → 40s hard kill → 重启新 worker、原任务 blocked(acp_watchdog)
- [ ] 5.3 跨目录 resume 验证（目录 X 开会话，目录 Y resume 命中）
- [ ] 5.4 `openspec validate tide-acp-driver-reliability --strict` 通过；archive 前备份 specs；archive 并提交

## Workflow follow-up

- 环境变量文档进 README/技能，不单独立 change
- `tide-chat-session-continuity` 与本 change 同批验收（runCwd 落位 + 全局索引双保险）