# qwen runner-c canary 记录（2026-12-08，BLOCKED_BILLING）

## 0. 范围与纪律

- 裁决：qwen 单独走 canary，只在 `agent-runner-c`（`agent-runner-c-79d54b4bb9-xzmhl`）尝试；`agent-runner-serving` 不动；不扩 `agent-runner-serving-env` secret；不改 allowlist（除裁决授权的临时 canary 条目外）。
- 本 canary 只使用现有 `AGENT_RUNNER_ACP_ENV` 那套 anthropic 变量（`ANTHROPIC_BASE_URL/API_KEY/AUTH_TOKEN/MODEL/SMALL_FAST_MODEL/API_TIMEOUT_MS/CLAUDE_CONFIG_DIR`），未注入新凭据。
- 探针：`evidence/qwen-canary-turn-probe.mjs`；原始回包 `evidence/qwen-canary-turn-2026-12-08.json`、stderr `evidence/qwen-canary-turn-2026-12-08.err`。

## 1. 前置事实（registry 只读核对）

- runner-c 名下 6 个 registry 条目，`metadata.harness` 全为 `None`（走默认 dsh），**没有任何条目声明 harness=qwen**；runner-serving 的 ACP 条目全部是 `acp-claude-code`。
- runner-c 镜像内 qwen 在位：`/opt/harness-acp/node_modules/.bin/qwen`，`qwen --version` = 0.28.7；ACP 桥接参数 `qwen --acp`（catalog `execute.names=["qwen"]`，layout `instructions-file`）。
- 现有 allowlist（runner-c / serving 一致，基线值）：`{"acp-claude-code": ["claude-code-acp"]}`。

## 2. 双通道真 turn 结果（standing ACP_ENV）

探针读数 A = raw stdio JSON-RPC（initialize → session/new → session/prompt）；读数 B = 经 `AcpHarnessAdapter.start()` + `turn()`（与 manager 建子进程同一通道，`agent-runner/harness/acp.js:152-185,436`）。

| 读数 | initialize | session/new | session/prompt | 结论 |
|---|---|---|---|---|
| A direct | ok，agentInfo `qwen-code 0.28.7` | ok，sessionId `72f8a89b-…`；currentModelId `$runtime\|anthropic\|deepseek-v4.1-flash(anthropic)`，`authType:"anthropic"` | **失败**：`-32603 Internal error`，`data.details:"403 Insufficient account balance"` | 协议/通道/会话建立正常；出文被网关计费拒绝 |
| B adapter | start() `ready=true` | 懒加载在 `#ensureSession`（`acp.js:366-418`） | `turn()` 抛 `ACP Internal error [code=-32603]` | 与 A 一致，同一失败 |

- prompt：`用两个字回复：就绪。不要调用任何工具。`；探针时间 `2026-12-08T07:40:45.763Z`。
- stderr 尾部（已脱敏）：`Error handling request … session/prompt … { code: -32603, message: 'Internal error', data: { details: '403 Insufficient account balance' } }`；另有 Node 25.9.0 内存告警（非失败原因）。

## 3. 对照自证：403 来自 standing 账号余额，不是 qwen 适配器

- 直接打萬星 anthropic 兼容端点 `${ANTHROPIC_BASE_URL}/v1/messages`，用 standing `ANTHROPIC_API_KEY/AUTH_TOKEN`、model `deepseek-v4.1-flash`，连打两次：
  - 两次均 `HTTP 403 {"code":"INSUFFICIENT_BALANCE","message":"Insufficient account balance"}`。
- 结论：standing runner 级账号当前余额不足；qwen 握手/会话/协议链路本身通过，失败点在网关计费。这不是 qwen 适配器缺陷，也不是缺 qwen 专属凭据。
- 与 claude-code 参照车道的区别：真实 pack turn 会用条目自己的 `billing_key_ref` 覆盖 standing 凭据（`agent-runner/manager.js:2222-2232`，`acpCredentialEnv(pinnedBillingKey)`；`registry.js:143` 合并顺序 `spawnSpec.env → acpEnv → acpCredentialEnv`）。07:27 的 alpha 成功 turn 走的是 pack 自带 billing key；本 canary 探针只挂 standing fallback，没有 qwen 条目可携带有效 billing ref。

## 4. 裁决与未做项

- **qwen 记 BLOCKED_BILLING，不写「已支持」**。解除条件（任一）：① standing runner 账号充值恢复余额；② 建一个路由到 runner-c、带有效 `billing_key_ref` 的 qwen 最小 pack 条目，再走 A2A 真 turn。解除后补：双读数 direct=/marker=、文本回包、meter 行（ok/duration/cpu/mem/model）、结算口径与 dsh 对齐。
- **部署仓 allowlist 临时条目未施加**：runner-c 没有可路由到 qwen 的 registry 条目，单纯 patch `AGENT_RUNNER_ACP_COMMANDS` 只会触发 runner-c 滚动重启、排空名下 6 个在服条目，并不能让任何 A2A 请求走到 qwen；在 standing 余额 403 的前提下也跑不出真 turn。是否仍要做一次「加条目→重启→恢复」的仪式性 canary，待 MainAgent 拍板。基线 allowlist 保持 `{"acp-claude-code":["claude-code-acp"]}` 原样，未改 secret、未 bump 部署仓、未触碰回滚点 `sha-2962897`。

## 5. 其余两家 BLOCKED_EXTERNAL（不扩 secret，凭据到位再开）

- **gemini-cli 0.72.1**：session/new 即 `-32000 Gemini API key is missing or not configured`。所需：`GEMINI_API_KEY`（主）/ `GOOGLE_API_KEY`（回退）原生 Google key；或萬星若提供 Gemini 兼容路由，配 `GOOGLE_GEMINI_BASE_URL` + 映射 key。现有 anthropic 钥不可用。
- **opencode 1.17.3**：session/new 通，默认 `opencode/big-pickle`，选项 `anthropic/…`；provider 鉴权要在首个 prompt 才暴露。所需：镜像内固定 provider 映射与 auth（`ANTHROPIC_*` 或 `OPENAI_*` 按 provider），首 prompt 验鉴权；本轮未触发，不推定已通。
- **hermes**：仍 blocker，pip editable 源码安装，无固定分发版/无 npm 包。

## 6. 单列后续项（不计入 5.2 成功勾选条件）

- **F4 ACP token 计量缺口**：`agent-runner/harness/acp.js:502,508` 计费 token 取 `session/prompt` 响应 `res.usage`；本轮 alpha 响应未带 usage，meter 行 `tokens:null`，dsh 对照行 `tokens:6631`（2026-12-06 行）。成败判定与 duration/cpu/mem/model 结构两侧一致；token 计量补齐单列后续，不在本 change 虚报「已对齐」。
