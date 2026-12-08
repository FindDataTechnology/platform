# 2026-12-08 qwen 复测 / F4 token 计量 / gemini 车道探测

> 分支 `integrate/acp-rollout`。本轮全部只读真机 + 本仓代码/单测改动；未改 allowlist、未改 secret、未 bump 部署仓，回滚点 `sha-2962897` 未触碰。
> 凭据纪律：专用测试 key（id 437，名 `harness-rig-20261208`，group 2）只在探针进程内取用；本文只留前缀 `sk-eb0…509`、长度 67、sha256 前缀 `4af88b38dd374840`，不记明文。standing 账号 user 88 `harness-acp` / group 2 `dev-sandbox`，余额由 MainAgent 确认为 2.90510642。

## 0. 前置连通性（rig key，本机直连萬星）

- `GET https://token.finddatatech.cloud/v1/models` → **HTTP 200**，111 个模型；清单内**无 gemini 文本模型**（仅 `google/gemma-*`、`google/lyria-*` 非对话模型）。
- `POST https://token.finddatatech.cloud/v1/messages`，model `deepseek-v4.1-flash` → **HTTP 200**，`usage={input_tokens:10, output_tokens:67, cache_creation_input_tokens:0, cache_read_input_tokens:0}`。证明 rig key 与 standing 路由已可用，403 `INSUFFICIENT_BALANCE` 不再复现。
- 原件（本地未入库）：`evidence/models-rig.json`、`evidence/msg-rig.json`。

## 1. qwen canary 复测：双通道真 turn 已通

真机：runner-c `agent-runner-c-859cd676fc-pkmjd`（第二片后 pod 已由平台侧滚动重建，hash 变更非本仓 bump）。探针 `evidence/qwen-canary-turn-probe.mjs`，env = 进程环境 ∩ `AGENT_RUNNER_ACP_ENV`（standing anthropic 套）。

- **A direct raw stdio**（`qwen --acp`，initialize → session/new → session/prompt）：`ok=true`，`stopReason=end_turn`，会话模型 `$runtime|anthropic|deepseek-v4.1-flash(anthropic)`，authType=anthropic。
- **B AcpHarnessAdapter 通道**（`start()` + `turn()`，与 manager 同通道）：`ready=true`，`ok=true`，回包文本 `就绪`。
  - 注：镜像内旧版 `acp.js` 该通道 `usage=null`（F4 改动尚未出片）；打了补丁的适配器在 §3 真 turn 上已取到非 null usage。
- 命令：
  - `kubectl exec -n fd-prod agent-runner-c-859cd676fc-pkmjd -c runner -- node /tmp/qwen-probe.mjs`
  - 原件：`evidence/qwen-retry-turn-2026-12-08.json`（ts `2026-12-08T09:18:38.504Z`）、`.err`。

### 1.1 遗留 caveat（不是计费/凭据阻塞，单列）

适配器 `setModel` 按 ACP 线协议把 `[provider, model]` 作为 `session/set_config_option` 的 model 值发送（`agent-runner/harness/acp.js:425-432`）；qwen 0.28.7 对该形态回 `-32602 Invalid params: Model '["finddata","deepseek-v4.1-flash"]' not found for authType 'anthropic'`，随后**回退代理默认模型并仍完成 turn**。`result.model.fromDeclaration=false`、reason 记录该拒绝。liveModelSwitch 对 qwen 不成立，需后续按 qwen 的 model config 形态适配；不阻塞 turn 连通性判定。

### 1.2 入 allowlist 所需最小改动（待 MainAgent 批准，本仓未动）

- 现状：runner-c 名下无 harness=qwen 的 registry 条目；allowlist 双 runner 仍为 `{"acp-claude-code":["claude-code-acp"]}`。
- 批准后最小路径：① 新增/挂一条带有效 `billing_key_ref`（或确认走 standing 且余额可持续）的 qwen pack 条目；② 在对应 runner 的 `AGENT_RUNNER_ACP_COMMANDS` 增加 `qwen` 命令映射；③ 走一次 A2A 真 turn + 双读数 direct=/marker= + meter 行核对结算口径。
- 未批准前：不写 qwen 上 allowlist 的 proposal 落库，不虚报「已支持」。

## 2. gemini 车道探测：网关池空 + 桥接缺 key，双阻塞

### 2.1 萬星兼容端点实测（rig key，本机）

| 方法 | 端点 | 状态码 | 响应 |
|---|---|---|---|
| GET | `/v1beta/models` | **503** | `{"error":{"code":503,"message":"No available Gemini accounts: no available Gemini accounts","status":"INTERNAL"}}` |
| GET | `/v1beta/models?provider=gemini` | **503** | 同上 |
| GET | `/v1/models?provider=gemini` | 200 | 忽略 `provider` 参数，返回通用模型清单（无 gemini 文本 id） |
| POST | `/v1beta/models/gemini-2.5-pro:generateContent` | **503** | `{"error":{"code":503,"message":"No available accounts: no available accounts","status":"INTERNAL"}}` |
| POST | `/v1/chat/completions`（model `gemini-2.5-pro`） | **503** | `{"error":{"message":"No available accounts: no available accounts","type":"api_error"}}` |

原件：`evidence/stream-gemini-2026-12-08.json`、`/tmp/g1.json`、`/tmp/g2.json`、`/tmp/models-rig.json`。

### 2.2 桥接握手实况（runner-c，`gemini --acp`）

- `session/new` 失败 `-32000 Gemini API key is missing or not configured.`，未到 prompt。
- 桥接源码内可识别的鉴权/路由环境变量（从 `/opt/harness-acp/node_modules/@google/gemini-cli` 字符串提取，非猜测）：
  - 原生 key：`GEMINI_API_KEY`（主）、`GOOGLE_API_KEY`（回退）；机制选择 `GEMINI_API_KEY_AUTH_MECHANISM`。
  - 自定义兼容路由：`GOOGLE_GEMINI_BASE_URL`。
  - Vertex AI：`VERTEX_AI`、`VERTEX_BASE_URL`、`GOOGLE_CLOUD_PROJECT` / `GOOGLE_CLOUD_LOCATION` / `GOOGLE_CLOUD_PROJECT_ID` / `GOOGLE_CLOUD_ACCESS_TOKEN`。

### 2.3 解除材料清单（二选一，到位后再验握手 + 最小 pack 真 turn）

- **路线 A · 萬星池补 gemini 账号**：在 token 服务侧挂可用 Gemini 账号/key（group 21 一类的 gemini 凭据），使 `/v1beta/models` 与 `generateContent` 不再 503；桥接侧无需扩 secret 即可走 gateway 鉴权。
- **路线 B · 直连原生 Google**：向 runner 注入 `GEMINI_API_KEY`/`GOOGLE_API_KEY` 原生 Google key；或 `GOOGLE_GEMINI_BASE_URL` 指向自有兼容网关 + 映射 key；Vertex 路线需 `GOOGLE_CLOUD_PROJECT/LOCATION/ACCESS_TOKEN`。
- 验证口径：注入后握手探针 `session/new` 不再 `-32000`，再走最小 pack A2A 真 turn、双读数与 meter 行；在此之前 gemini 保持 `BLOCKED_EXTERNAL`。

## 3. F4 ACP token 计量：适配器已取流内 usage；claude 桥接仍不吐 usage

### 3.1 实现（`agent-runner/harness/acp.js`）

- 实证来源分流：qwen 桥接把 usage 挂在 `agent_message_chunk._meta.usage`（`inputTokens/outputTokens/totalTokens/cachedReadTokens`），`session/prompt` 响应体不带 `usage`；`usage_update` 只带上下文窗口 `used/size`，不是计费 token。
- 改动：
  - `acp.js:462-466` 声明 `streamUsage`；
  - `acp.js:479-480` chunk 分支读取 `update._meta?.usage ?? update?.usage`，最后非 null 胜出；
  - `acp.js:508-512` 结算 `resUsage = res?.usage ?? streamUsage ?? null`，响应体 `usage` 优先于流内 usage；`usage_update` 仍只进 `contextWindow`，不混用。
- 单测：`test/acp-usage-model.test.mjs` 新增「chunk `_meta.usage` 回退」用例（qwen 形状，断言 total/input/output tokens + contextWindow 分离）；原「无 res.usage → usage null」用例保留并通过。

### 3.2 真 turn 自证（runner-c 打补丁适配器，`evidence/f4-qwen-real-turn-2026-12-08.json`）

- `ok=true`，回包文本 `Ready`；`usage={inputTokens:12772, outputTokens:27, totalTokens:12799, cachedReadTokens:12736}`；`contextWindow={used:12772, size:1000000}`。
- `manager.tokensOf`（`manager.js:78-86`）按 `totalTokens` 取合计 → meter 行 `tokens=12799`（非 null）。
- 命令：`kubectl exec -n fd-prod agent-runner-c-859cd676fc-pkmjd -c runner -- node /tmp/patched-adapter-turn.mjs`（补丁适配器从 `/tmp/app/agent-runner/harness/acp.js` 加载，不替换镜像内文件）。

### 3.3 claude-code-acp 车道阻塞（不虚报）

- 对 `claude-code-acp` 0.16.2 跑流内全量转储（`evidence/stream-claude-2026-12-08.json`）：`session/prompt` 响应仅 `stopReason=end_turn`；更新流里**没有** `usage` 字段、没有 `usage_update`、chunk `_meta.usage` 为空。即该桥接版本根本不上报计费 token，适配器侧无可取之源。
- 结论：F4 在「可取到的桥接上」已补齐取值与单测；claude-code-acp 车道 `tokens:null` 维持阻塞，待桥接版本暴露 usage（res.usage 或 chunk `_meta.usage`）后自动生效，无需再改适配器。在此之前 claude ACP 行不计入 5.2 token 成功口径。

## 4. 回归与校验

| 命令 | 结果 |
|---|---|
| `node --test test/acp-usage-model.test.mjs` | 4 tests / 4 pass / 0 fail |
| `node --test agent-runner/test/` | 65 tests / 64 pass / 0 fail（1 skipped/todo） |
| `node scripts/test-agent-runner.mjs` | 73 tests / 73 pass / 0 fail |
| `node scripts/test-harness-adapter.mjs` | 23 / 23 / 0 fail |
| `node scripts/test-harness-materialize.mjs` | 19 / 19 / 0 fail |
| `node scripts/test-harness-hosted-here.mjs` | 13 / 13 / 0 fail |
| `node scripts/test-acp-adapter.mjs` | 4 / 4 / 0 fail |
| `node --test lib/harness-catalog.test.js lib/harness-catalog-modules.test.js` | 20 / 20 / 0 fail |
| `openspec validate acp-harness-execute-rollout --strict` | valid |

## 5. 局限

- 真 turn 经补丁适配器在 pod `/tmp` 镜像加载验证；生产 meter 行落 `tokens` 仍需该改动随下一片出片后在生产路径复核。
- 未校验各 ref key 实际余额；meter 只覆盖两 runner 本地落盘行。
- qwen 模型选择 `-32602` 已记录为独立适配项，未混入计费/凭据判定。
