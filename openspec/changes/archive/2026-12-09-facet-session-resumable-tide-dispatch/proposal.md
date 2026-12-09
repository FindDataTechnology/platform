# facet chat 作为 tide 的可派发可接续执行底座

## Why

tide 需要把 coding worker 跑在 facet 的执行底座上（provider 解析 / persona / pack / BYOK / 可 resume 的 ACP session），而 tide 只管 claim / convergence / gate。此前 worker 派发依赖一次性 launcher：看不到进度、卡住只能干等或误杀、无法接回。ACP 协议本身支持 `session/resume`（agent 把对话历史落 `~/.claude/projects/<cwd>/<uuid>.jsonl`，同 cwd + sessionId 即可跨进程接回），facet 未暴露，tide 也就无法"叫回 worker 追问"。

## What Changes

- `facet chat --harness acp`: 用 `AcpHarnessAdapter` + `localAcpSpawnSpec("claude")` 注册 acp harness（product-level ACP chat 入口）。
- `facet chat --resume [sid|last]`: sessionId 持久化 `<workspace>/.facet-chat-session.json`；resume 时 `session/resume` 接回同 cwd 的历史对话（跨进程）。
- `facet chat --json`: 单轮输出结构化 `{ok,text,stopReason,harness,model,sessionId,pack,elapsedMs}`，供 dispatcher 解析。
- `tide-run-backlog --runner facet`（默认）: worker runTask = shell out `facet chat --harness acp --json --prompt`，解析 JSON → `{text,stopReason}`；tide 仍走 convergence+gate 结算。`--runner acp` 保留裸 adapter 对照。

## Impact

facet/cli/facet.js (chatRun/openAcpSession/session store/--json)、agent-runner/harness/acp.js (acpCreateMeta 抽 systemPrompt.append)、scripts/tide-run-backlog.mjs (facet-backed runner)。tide 派发面从"裸 adapter / 一次性 launcher"升级为"经 facet 的可派发可接续底座"。
