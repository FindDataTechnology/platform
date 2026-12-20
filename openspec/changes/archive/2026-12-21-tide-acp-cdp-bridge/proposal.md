---
story: none
story_exempt_reason: "纯工具/测试基建：机制面：ACP CLI（doubao-native）harness 通道被 429 打穿（2026-12-20 32 次 429 降档、14:13 新登录账号首回合 57s 又 429），本 change 把桌面端豆包（同账号、独立 chat 通道）经 CDP 桥成 ACP stdio agent，供 facet chat 的 FACET_ACP_BIN 入口使用；产品故事由 tide 蓝图另行承接"
---

# Proposal: tide-acp-cdp-bridge — 桌面端豆包经 CDP 桥成 ACP stdio agent（绕开 ACP CLI 429 限流）

## Why（2026-12-20 巡检 #32 + 14:22 实测）

- ACP CLI（`~/.local/share/doubao-native/node_modules/.bin/doubao acp serve`）通道 2026-12-20 已 `task.harness_rate_limit_fallback` 32 次（11:37–13:33）；14:12:16 泵 claim 后 14:13:11 又 429（`~/.facet/dispatch/harness-429.json` doubao until 14:43:11=1797748991852），随后 14:13:18–14:13:28 连降 4 张到 claude；claude 14:13:27 报 `API Error: 400 … DEGRADED function`。
- 14:09 重新扫码登录 ACP CLI（账号 4149969592530720），**第一回合 57 秒后仍 429**（taskId bl-tide-operator-dispatch-channel--1.1）→ 换账号不解除限流。
- 桌面端豆包（`/Applications/Doubao.app` 2.41.12，同账号 4149969592530720，Profile 3 "Briage Data"）是独立 chat 通道；本机已有开源 `doubao-cli` 0.23.4（`/opt/homebrew/bin/doubao`，`src/protocol.mjs#sendChatCompletion` 在已登录渲染页内发 `api5-normal-gl.doubao.com/chat/completion`，CLI 面 `doubao sessions create --workspace <path> --runtime local --permission FullAccess --wait --json` 可指定工作区跑本地任务）。
- facet 侧：`facet chat --harness <任意> --json --work <wt> --prompt …` 的 ACP 客户端在 `resolveAcpAgent()` 里**优先**看环境变量 `FACET_ACP_BIN`（非空即 `return {command: explicit, args: []}`，不看 harness 名）。所以只要有一个说 ACP stdio JSON-RPC 的桥，`facet chat` 就能跑通，tide 派发逻辑不用动。
- ACP 客户端面（读 facet.js `AcpHarnessAdapter` 实测）：逐行 JSON-RPC（`jsonrpc:"2.0"`，`\n` 分隔）：
  - 请求 `initialize {protocolVersion:1, clientCapabilities:{fs:{readTextFile:false,writeTextFile:false},terminal:false}, clientInfo:{name:"facet-agent-runner",version:"1.0.0"}}` → 读 `agentCapabilities.loadSession !== false`；
  - 请求 `session/new {cwd, mcpServers:[]}` → 读 `sessionId`；
  - 请求 `session/set_config_option {sessionId, configId:"model", value}`（失败只对 `-32602` 回退）；
  - 请求 `session/prompt {sessionId, prompt:[{type:"text",text}]}` → 读 `stopReason`；
  - 期间收通知 `session/update {sessionId, update:{sessionUpdate:"agent_message_chunk", content:{type:"text", text}}}`；
  - `session/cancel` 通知。
- 2026-12-20 14:26–14:35 spike（用户拍板「开」后实测，详见本目录 `spike.md`）：重启 Doubao 桌面端 `--remote-debugging-port=9225` 成功；
  桌面端通道**无 429**：plain chat 7s 回「桌面通了」；`--workspace /tmp/acp-cdp-spike-wt --runtime local --permission FullAccess` 的桌面 agent 读文件 8s、**写 hello.txt + 跑 `wc -c` 15s**；
  桥原型 `/tmp/acp-cdp-bridge-spike/acp-cdp-bridge.mjs` 经 `FACET_ACP_BIN` 接 `facet chat --harness acp` 5s 回 `{"ok":true,"text":"收到","stopReason":"end_turn"}`，`--harness doubao --model "DeepSeek V4.1 Flash"` 6s 回 `{"ok":true,"text":"好的","stopReason":"end_turn"}`；2 条并发 6s 各回各的。

## What Changes

1. 新增 `scripts/acp-cdp-bridge.mjs`：ACP stdio agent（逐行 JSON-RPC 2.0，stdin/stdout），把 `session/prompt` 转发给桌面端豆包 CDP 通道：
   - `initialize` → `{protocolVersion:1, agentCapabilities:{loadSession:false}, authMethods:[]}`（**loadSession:false**，避免 facet 去走 `session/resume`）；
   - `session/new {cwd, mcpServers}` → `{sessionId}`（`crypto.randomUUID()`），记住 `cwd`；
   - `session/set_config_option` → `{}`（接受任意 value，不校验）；
   - `session/prompt {sessionId, prompt}` → 拼接 text 块 → 调 transport → 发 `session/update` 通知（`sessionUpdate:"agent_message_chunk"`, `content:{type:"text", text}`）→ 回 `{stopReason:"end_turn"}`；
   - transport 默认：spawn `doubao sessions create --workspace <cwd> --runtime local --permission FullAccess --wait --timeout <T> --json -- <text>`，解析 stdout JSON 的 `reply.text`；非 0 退出 / 无 reply / 超时 → 抛错 → `session/prompt` 回 JSON-RPC error `{code:-32000, message}`；
   - 环境旋钮：`TIDE_ACP_CDP_DOUBAO_BIN`（默认 `doubao`）、`TIDE_ACP_CDP_TIMEOUT_SEC`（默认 1800）、`TIDE_ACP_CDP_TRANSPORT=fake` + `TIDE_ACP_CDP_FAKE_REPLY`（单测用，不碰 CDP）；
   - `session/cancel` → kill 在跑子进程 → 该 `session/prompt` 回 `{stopReason:"cancelled"}`；
   - 未知方法（带 id）→ `{error:{code:-32601, message}}`。
2. 新增 `scripts/test-acp-cdp-bridge.mjs`（`node --test`，`TIDE_ACP_CDP_TRANSPORT=fake` 起子进程）：断言 initialize 的 `loadSession===false`、session/new 返回 id、prompt 收到 `agent_message_chunk` 文本与 `stopReason:"end_turn"`、未知方法 `-32601`、cancel 后 `cancelled`。

## Out of Scope
- 不改 doubao-native ACP CLI、不改 `~/.facet/harness.json`、不改 pump 配置；
- 不把 `FACET_ACP_BIN` 设成全局 env（会连 `--harness claude` 一起劫持）——接线（tide 侧按 harness 注入 env）留待 spike 绿后另 change；
- 不做桌面端并发压测（同一渲染进程，先 1–2 并发实测）。