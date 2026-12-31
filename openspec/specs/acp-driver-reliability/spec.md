# acp-driver-reliability Specification

## Purpose
ACP 驱动 SHALL 在规模化负载下保持可用：启动超时/失败阈值可配且不因偶发慢启动而注销工具；卡死有分级兜底且自愈；resume 不绑 cwd。

## Requirements

### Requirement: ACP 启动超时与失败阈值可配，不注销工具

`ACP_STARTUP_TIMEOUT_MS`（默认 30000ms）与 `ACP_MAX_STARTUP_FAILURES`（默认 3）SHALL 可通过 env 覆盖。启动超时或失败达阈值时，SHALL 标记 server 为 `degraded` 并保留工具注册，**MUST NOT** 触发 MCP 卸载工具。后续请求自动重试（指数退避，最多 3 次），恢复后自动标记 `healthy`。

#### Scenario: 27 server 并发冷启动，11 个偶发超 4s
- **WHEN** 设置 `ACP_STARTUP_TIMEOUT_MS=30000` 并发起 27 个 ACP server 启动
- **THEN** 全部在 30s 内完成或标记 degraded，**无工具被注销**，后续调用自动重试并恢复

### Requirement: 卡死分级兜底（heartbeat + watchdog + 显式 PATH）

`acp-drive.mjs` SHALL：
- 启动子进程时显式继承 `process.env.PATH`，**MUST NOT** 用 `bash -lc` 丢 PATH
- 子进程每 10s 发送 heartbeat（stdout 一行 JSON `{type:"heartbeat",pid,timestamp}`），父进程收不到 30s 触发 soft kill（SIGTERM），再 10s 触发 hard kill（SIGKILL）
- hard kill 后自动重启该 worker（新 sessionId），原任务标记 `blocked(reason: acp_watchdog)`，由 `tide pair-repair` 或人工重派

#### Scenario: worker 卡死 2 分钟无响应
- **WHEN** 某 ACP worker 卡死，无 heartbeat 30s
- **THEN** soft kill → 10s 后 hard kill → 自动重启新 worker，原任务 blocked(acp_watchdog)，新 worker 接手

### Requirement: ACP resume 解耦 cwd，全局索引查 transcript

ACP adapter 的 `session/resume` SHALL 从 `~/.facet/acp-transcripts.json`（sessionId → {cwd, jsonlPath, at}）查 transcript 路径，**不再要求当前 cwd 与创建时一致**。新会话创建时自动写入索引；cwd 变更不影响 resume。

#### Scenario: 在任意目录 resume 之前的 worker 会话
- **WHEN** 用户在目录 X 创建 ACP 会话，随后在目录 Y 执行 `facet chat --resume <sid>`
- **THEN** adapter 从全局索引找到 transcript（目录 X 的 jsonl），正确续接上下文

### Requirement: 技能补豆包 flag 提示

技能/文档 SHALL 明确：「调豆包不要传 --expect-json（那是豆包原生 flag，facet 不认）」。facet CLI 不识别 `--expect-json`，遇到时给出警告并忽略。

#### Scenario: 用户照抄旧示例加 --expect-json
- **WHEN** 运行 `facet chat --expect-json ...`
- **THEN** 给出警告「--expect-json 是豆包原生 flag，facet 不认；请用 --json」，按 --json 语义执行
