# 第二片真机验收记录（2026-12-08，platform:sha-743d34c）

## 0. 片与范围

- 镜像：`ccr.ccs.tencentyun.com/law-bench/platform:sha-743d34c`（镜像仓 commit `743d34c0`，源真 sha `a5675d92`；law-bench digest `sha256:468f90be…`；部署仓 `186286a8`，MainAgent 提供）。
- 在产 pod（`kubectl --context cheap -n fd-prod` 实测 image 一致）：
  - `platform-57d8c845d9-24z57`、`platform-demo-5746dcc7b8-2xgn2`
  - `agent-runner-c-79d54b4bb9-xzmhl`
  - `agent-runner-serving-57d4b55847-wjrvd`
- 纪律：未改 allowlist、未改 secret、未 bump 部署仓；回滚点 `platform:sha-2962897` 未触碰。
- 探针/证据原件：`evidence/pod-handshake-2026-12-08.json`、`evidence/a2a-claude-turn-2026-12-08.json`、`evidence/settlement-rows-2026-12-08.txt`、`evidence/pod-acp-handshake-probe.mjs`。

## 1. 托管集合核对（步骤 1）

托管集合 = `harnessRegistry.names()`，即 heartbeat `runner_stats.harness` 上报源（`agent-runner/fleet.js:213-217,247`；provider 接线 `agent-runner/index.js:215`）。

- 端点：runner 主监听 `http://127.0.0.1:8790/health`；托管集合由 registry 在 pod 内按 live `AGENT_RUNNER_ACP_COMMANDS` + catalog + layout 三件套求值。
- 实测（runner-serving，`2026-12-08T07:16:22Z`）：
  - `AGENT_RUNNER_ACP_COMMANDS={"acp-claude-code": ["claude-code-acp"]}`
  - `names()` = `["dsh", "acp-claude-code"]`。`dsh` 为内置默认；ACP 托管命令仅 `acp-claude-code` 一条。
- 实测（runner-c `agent-runner-c-79d54b4bb9-xzmhl`）：`names()` = `["dsh", "acp-claude-code"]`，allowlist 同上。
- 结论：三家新二进制已进镜像，但**未进 allowlist，因此不在托管集合**；托管口径与第一件片相比未变。

## 2. 三家 pod 内 ACP 握手（步骤 2，双读数）

探针：`evidence/pod-acp-handshake-probe.mjs`。读数 A = 直接 raw stdio JSON-RPC（`initialize` + `session/new`）；读数 B = 经 runner `AcpHarnessAdapter.start()`（与 manager 建子进程同一通道，`agent-runner/harness/acp.js:152-185`）。env 按 runner 纪律合并：`process.env` 叠 `AGENT_RUNNER_ACP_ENV` JSON（同 `registry.js:143`），未注入任何新凭据。

| 家 | 版本（pod 内核实） | A 直接：initialize | A 直接：session/new | A 错误 | B runner 路径 start() |
|---|---|---|---|---|---|
| claude-code（参照） | `@zed-industries/claude-code-acp` 0.16.2 | ok，agentCapabilities/agentInfo 齐全 | ok，sessionId 下发，currentModelId `deepseek-v4.1-flash` | 无（探针收尾 overall-timeout 标记残留，不影响 ok） | ok，ready=true |
| gemini-cli | `@google/gemini-cli` 0.72.1 | ok，agentInfo `gemini-cli 0.72.1` | **拒绝** | `-32000 {"message":"Gemini API key is missing or not configured."}` | ok，ready=true（adapter 通道只做到 initialize；session/new 阶段的缺钥错误未被 start() 覆盖） |
| qwen | `@qwen-code/qwen-code` 0.28.7 | ok，agentInfo `qwen-code 0.28.7` | ok，sessionId 下发；currentModelId `$runtime\|anthropic\|deepseek-v4.1-flash(anthropic)`，`authType:"anthropic"` | 无（探针收尾残留同上） | ok，ready=true |
| opencode | `opencode-ai` 1.17.3 | ok，agentCapabilities `loadSession:true` | ok，sessionId `ses_…`；默认 `opencode/big-pickle`，选项 `anthropic/…` | 无 | ok，ready=true |

判定：
- **gemini-cli**：协议握手通，卡在凭据——session/new 即报缺 Gemini key；不是协议/通道故障。
- **qwen**：session/new 通，运行时走 anthropic 兼容通道（与现有 `ANTHROPIC_*` 同族）；真实 turn 仍待 5.2 级验证，本轮只到握手/会话建立。
- **opencode**：session/new 通；provider 鉴权要在首个 prompt 才暴露，本轮未触发，凭据需求按第 3 节清单标注为待复验。
- B 读数边界：`AcpHarnessAdapter.start()` 只做 `initialize`；`session/new` 懒加载在 `#ensureSession`（`acp.js:366-418`），故 B 的 ok/ready 不等于会话已建。两家读数互补，不互相替代。

## 3. 每家所需 env 变量清单（步骤 3，5.2 前置）

值来源口径：**萬星 token 端点** = `https://token.finddatatech.cloud`（Anthropic 兼容 `ANTHROPIC_*`；OpenAI 兼容 `/v1`，`llm-providers.json` provider `finddata`）；**原生 key** = 各厂商官方控制台 key；**不需要** = 现有 env 已覆盖。

| 家 | 变量 | 语义 | 值来源 | 本轮状态 / 解除条件 |
|---|---|---|---|---|
| claude-code（既有） | `ANTHROPIC_BASE_URL` / `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_MODEL` / `ANTHROPIC_SMALL_FAST_MODEL` / `CLAUDE_CONFIG_DIR` | Claude Agent SDK 接入萬星 anthropic 兼容网关的端点/密钥/模型/配置目录 | 萬星 token 端点；现由 `agent-runner-serving-env` secret 注入 | 已在产，5.2 真 turn 通过（第 4 节） |
| gemini-cli | `GEMINI_API_KEY`（主） / `GOOGLE_API_KEY`（回退） | Gemini 原生鉴权 key | 原生 Google AI Studio key；**除非**萬星端点提供 Gemini 兼容路由并下发映射 key，否则现有 anthropic 钥不可用 | 缺。解除：确认萬星是否有 Gemini/Google 兼容 base；若有，配 `GOOGLE_GEMINI_BASE_URL` + 映射 key；若无可比路由，需原生 key。验：注入后重跑 `probe-acp-handshake`，session/new 不再 -32000 |
| gemini-cli | `GOOGLE_GEMINI_BASE_URL`（可选） | Gemini 兼容网关 base 覆盖 | 萬星 token 端点（待确认有 Gemini 路由） | 待确认，勿预设 |
| qwen | `ANTHROPIC_BASE_URL` / `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` | qwen-code 运行时 `authType:anthropic` 走 anthropic 兼容通道 | 萬星 token 端点（现有 `ACP_ENV` 同族） | 会话建立已通；待首个真 turn 验证计费/出文。若 anthropic 通道不通，回退 `OPENAI_BASE_URL`/`OPENAI_API_KEY`（OpenAI 兼容）或 `DASHSCOPE_API_KEY`（原生 DashScope），需另行核实 |
| opencode | provider 鉴权：`ANTHROPIC_API_KEY` / `ANTHROPIC_BASE_URL` 或 `OPENAI_API_KEY` / `OPENAI_BASE_URL`（按所选 provider）；provider→模型映射固定在镜像内 `opencode.json`/auth | opencode 按 provider 读钥；默认模型 `opencode/big-pickle`，选项为 `anthropic/…` | 萬星 token 端点（anthropic/openai 兼容）优先；原生 key 兜底 | 待复验：需先在镜像内固定 provider 映射与 auth，首个 prompt 才暴露鉴权成败。本轮未触发，不推定已通 |
| hermes（不在第二片镜像） | — | pip editable 源码安装，无固定分发版/无 npm 包 | — | 仍 blocker；固定可复现分发后再评估 |

> 结论前置：是否需要扩 `agent-runner-serving-env`——gemini-cli 大概率要新增一套（原生 key 或萬星 Gemini 兼容路由）；qwen 可能复用现有 anthropic 集合；opencode 取决于镜像内 provider 映射固定方式。**在首家真 turn 跑通前，不向 allowlist 放档位。**

## 4. 5.1 / 5.2 收口证据（步骤 4）

### 4.1 5.1 拆分勾选口径

- **可勾（已实证）**：镜像安装行 + 二进制可执行——四家 bin 均在 PATH（`/opt/harness-acp/node_modules/.bin`、`/opt/harness-acp-opencode/node_modules/.bin`），版本见第 2 节；托管集合口径 = 三件套齐备（catalog execute ∧ allowlist ∧ layout 实现），实测集合仍仅 `acp-claude-code`。
- **仍 BLOCKED（缺凭据）**：把 gemini-cli/qwen/opencode 写进 `AGENT_RUNNER_ACP_COMMANDS` 这一步未做、也不应现在做。
  - 缺什么：见第 3 节各家 env；gemini 已在 session/new 实证缺 `-32000`。
  - 谁能给：萬星网关确认兼容路由与映射钥，或各厂商原生 key；opencode 另需镜像内 provider 映射固定。
  - 怎么验：凭据注入后，先重跑握手探针到 session/new 通，再走 5.2 级最小 pack 真 turn，双读数留原始输出。

### 4.2 5.2：claude-code 最小 pack A2A 真 turn（已完成）

- 目标 pack：`/packs/g_zslHvsh-9LgomV6rP6PQ/acp-alpha`，registry 元数据 `harness=acp-claude-code`，runner `runner-serving`，agent 端口 8833（`/health` 实测 resident）。
- 调用：pod 内 `POST http://127.0.0.1:8833/`，JSON-RPC `message/send`，凭据走 `AGENT_RUNNER_BACKEND_TOKEN`（bearer，未外发值）。
- 请求时间 `2026-12-08T07:27:23.265Z`；响应 **HTTP 200**：
  - assistant 文本 `sh4-甲：就绪。`；`message_id m-mxedmzw8`；`context_id srv-packs-g-zslhvsh-9lgomv6rp6pq-acp-alpha`；`task_id packs-g-zslhvsh-9lgomv6r-mxedmly4-2`；metadata usage `cpu_ms 100 / mem_mb_ms 1348140.82`。
  - 原件：`evidence/a2a-claude-turn-2026-12-08.json`。
- 结算口径与 dsh 对齐（同一 `manager.turn` 结算路径，`agent-runner/manager.js:1138-1151` 成功 / `:1200-1205` 失败）：
  - 成功：meter 行 `ok:true`，`tokens` 取 `tokensOf(out.usage)`，`durationMs`/`cpuMs`/`memMbMs`/`model` 同结构。
  - 失败：catch 写 `ok:false` + `error` 文案 + `durationMs`，fleet 事件 `outcome:"error"`；未托管声明在 acquire 前拒（`harness_not_hosted_here`），记 failed 而非 skipped/cold_start。
  - 本次 alpha meter 行（`2026-12-08T07:27:41.623Z`）：`ok:true, tokens:null, durationMs:18075, cpuMs:100, memMbMs:1348140.82, model:deepseek-v4.1-flash, modelFromDeclaration:false`。
  - dsh 对照行（`2026-12-06T12:56:08.684Z`，`20261206-dsh-side`）：`ok:true, tokens:6631, durationMs:24734, cpuMs:1390, memMbMs:7618555.09, model:deepseek-v4.1-flash`。
- **已知口径差异（诚实记录）**：本轮 ACP 行 `tokens:null`，dsh 行 `tokens:6631`。ACP 计费 token 源是 `session/prompt` 响应 `res.usage`（`acp.js:502,508`）；本次响应未带 usage，故记 null 而非猜数。这是适配器 usage 上报缺口，不是结算成败口径分歧——成功/失败判定、duration/cpu/mem/model 结构两侧一致。ACP token 计量补齐单列后续项，不在本 change 虚报已对齐。
- 失败样本（历史 alpha 行）：`ok:false, error:"ACP agent exited (code null, signal SIGTERM)", durationMs:3567724`，走同一失败结算路径。
