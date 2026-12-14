# 第二批社区适配器核实 + rig 真跑结论（2026-12-08）

口径：`verified.execute` 只来自 rig 真跑（真 turn 调 facet MCP + 独立直连双读数）；install=full 不推定 execute。rig 默认模型本轮按裁决切到 `deepseek-v4.1-flash`（`deepseek-v4-pro` 在 router `router.finddatatech.cloud` 实测 502 upstream_error；v4.1-flash `/v1/chat/completions` 直连 200，参考回合 `01M99X2TDT8E2CA74E71331DC5`）。每家两次 turn（`FACET_VERIFY_RUNS=2`，通过即停），entry 记录 `model` / `endpoint` / `attempts` / `http` / `checkedAt`。

## 1. 第二批社区适配器外部核实（2.1 / 2.2）

### zcode（2.1）

| 仓库 | 语言 | ★ | 最后 push | open issues | 判定 |
|---|---|---|---|---|---|
| [william0wang/zcode-acp](https://github.com/william0wang/zcode-acp) | TypeScript | 113 | 2026-12-08 | — | 主适配器：standalone ACP server，bridge `zcode app-server --stdio` 到 ACP（session/update、elicitation/permission 通道齐备），CI 活跃 |
| [panudetjt/zcode-serve-acp](https://github.com/panudetjt/zcode-serve-acp) | TypeScript | 0 | 2026-12-06 | 1 | 早期分叉 MVP |
| [jpalmae/zcode-acp](https://github.com/jpalmae/zcode-acp) | Rust | 1 | 2026-11-26 | 3 | 早期分叉 MVP |
| [wayangm/zcode-acp](https://github.com/wayangm/zcode-acp) | JavaScript | 0 | 2026-11-07 | 0 | 早期分叉 MVP |

- npm `@wormw/zcode-cli` 4.0.0-mirror.4 为镜像 CLI，无 ACP stdio 入口。
- **本机缺 zcode app-server binary，未完成 rig 真 turn 双读数**，故 `execute` 不登记（`verified.execute=null`）。解除条件：装 zcode app-server + rig `--run` 双读数通过后再登记 execute。

### trae / workbuddy（2.2）

- **trae**：无官方 ACP 适配器。npm 检索仅见第三方 provider 镜像 `@dsh-enhanced/traex-acp-provider` 0.1.88、`@dsh-ray/traex-acp-provider` 0.3.9——二者把 TraeX / Antigravity 作为**模型 provider** 接入 DeepSeek 侧，不是 Trae 自己的 ACP agent 入口；本机未装 trae CLI，无法 rig 真 turn。`execute` 不登记。
- **workbuddy**：`@tencent-ai/codebuddy-code` 2.190.0 存在，但本宿主 GUI app 未安装；CLI 条目在 router 边缘 WAF（SafeLine）被 403 拒绝。`execute` 不登记，需在已登录的 GUI 内复核。

## 2. 第一批 rig 真跑（4.1 / 4.2，模型 deepseek-v4.1-flash）

探针：`read_series(CPI_YOY, country, 1, 2024-01-01..2024-03-31)`，比对 2024-02-01 值；直连读数基线 0.7。

| harness | run1 marker / direct | run2 | 双读数 | install | execute | 结论 |
|---|---|---|---|---|---|---|
| gemini-cli | 0.7% / 0.7 | 已通过即停 | match=true | full | **full** | 通过（facet wire bridge，generateContent 方言） |
| qwen | 0.7% / 0.7 | 已通过即停 | match=true | full | **full** | 通过 |
| opencode | 0.7 / 0.7 | 已通过即停 | match=true | full | **full** | 通过 |
| hermes | 0.7% / 0.7 | 已通过即停 | match=true | full | **full** | 通过 |
| qoder | marker=- / direct=- | marker=- / direct=- | false | full | null | **BLOCKED_TURN**：两次 turn 无标记、进程超时退出，OpenAI-chat 透传代理未回模型响应 |
| pi | marker=- / direct=-（exit 1） | marker=- / direct=-（exit 1） | false | full | null | **BLOCKED_TURN**：尾部 `403: {"message":"terminated"}`，OpenAI-chat 透传代理被边缘 WAF 终止 |

分类纪律：
- `BLOCKED_UPSTREAM`：turn 尾部含 502/503/504/`upstream_error`/`Upstream service temporarily unavailable`。本轮 v4.1-flash 直连 200，已无此类条目；首轮 v4-pro 的 502 记录在 `evidence/rig-run-2026-12-08.log`，属上游瞬时故障，不据此下调既有 full 证据。
- `BLOCKED_TURN`：适配器/代理链路未回模型响应，非上游 5xx；`execute=null` 不虚报。解除条件：代理/WAF 放行后 rig `--run` 双读数通过。

### 本轮未纳入 rig --run 的家及理由

- **claude-code**：本机无 `claude-code-acp` ACP 二进制（既有 execute=full 证据来自 2026-12-02 生产验证，本轮不重复下调）。
- **codex**：本机 codex 为坏 shim（vendor 二进制 ENOENT）。
- **openclaw**：设计 blocker——ACP bridge 忽略 `session/new` 的 `mcpServers`，pack 的会话级 MCP 凭证会被丢掉，登记 execute 会静默丢工具。install 面也仅有官方兼容矩阵 + 本机握手探针（网关 token 缺失，属预期内），未在本机 rig 装起跑真实 turn，故 `verified.install=null`，不挂 install 三件套落位。
- **kimi**：本机缺 kimi CLI；install 面仅来自公开文档，CLI 也没有对应 config writer。按 D4 降级为 **execute-only 条目**（`install=null`），不挂 install facet，避免 docs 面指向写不出来的落位；execute 待装 CLI + 补 writer + rig 双读数通过后再补。
- **cursor**：凭证在 macOS keychain，临时 HOME 读不到。

## 4. CI 既有红收口（2026-12-08 主窗口）

- `lib/harness-catalog-modules.test.js`：旧断言 `deepEqual` 旧 4 家（claude-code/codex/gemini-cli/opencode），catalog 声明面扩大后转红。改为规则化不变量：execute 段每家经 catalog 回指、声明模块落位经 `moduleTarget` 回指、`install=full` 必须引用真实 rig/CI run 记录（`rig|turn|双读数|direct=|CI|real turn`），未核实家不挂模块目录；不放宽成「非空即过」。`node --test lib/harness-catalog-modules.test.js` 7/7 pass。
- `scripts/test-agent-runner.mjs`：3 条红（ACP spawn / 部署密钥 fail-closed / 部署者 billing key 覆盖）用合成名 `acp-fake`，只在 allowlist、不在 catalog。3.3 三件套 gate 在 acquire 阶段即拒（`UNSUPPORTED_HARNESS`），走不到被测的 ACP spawn/secret/billing 路径。根因：旧测试早于该 gate，用合成名绕过了 catalog 一致性。修法：三条改用 catalog 已有的 ACP 别名 `acp-claude-code`（canonical→claude-code，layout 在已实现家族），allowlist 命令仍走 fake-acp-agent。`node scripts/test-agent-runner.mjs` 73/73 pass。
- `kimi` facet 集群（test-facet-docs-facts / test-docs-links / machine-paths / cli-modules）：catalog 挂了 kimi install facet，但 facet CLI 的 `SKILLS_SUBDIR`/`MCP_TARGETS`/writer 与五语言 locale 复制、生态指南均未接，docs 单一来源护栏转红。按 D4 把 kimi 降为 execute-only（见上），移除 install 面预期；`test-facet-docs-facts.mjs` 17/17、`test-docs-links.mjs` 5/5、`test-facet-machine-paths.mjs` 13/13、`test-facet-cli-modules.mjs` 4/4 pass。
- `openclaw` install 标签：旧 `install=full` 证据是兼容矩阵/探针评估，无本机 rig 装起记录，不满足 install=full 的真实 run 口径；已降 `install=null`，矩阵评估内容留在 evidence/blocker。

### ACP 握手探针通道（wire，`scripts/probe-acp-handshake.mjs`，2026-12-08）

initialize + session/new 协议握手结果：ok = qwen、opencode、hermes、qoder；fail = claude-code/kimi/codex/gemini-cli/openclaw（timeout initialize）、pi（`session/new` -32603 `get_available_thinking_levels`）。握手绿不等于 execute 档位；execute 以上表 rig 真跑为准。

## 3. 生产托管约束（5.1 前置）

- fd-prod 现有 allowlist（`AGENT_RUNNER_ACP_COMMANDS`）仅 `{"acp-claude-code": ["claude-code-acp"]}`；runner 镜像 `/opt/harness-acp` 仅打包 `@zed-industries/claude-code-acp@0.16.2`。
- **不加没有适配器的 allowlist 条目**：qoder/pi 仍 BLOCKED；zcode/trae/workbuddy 无可用 ACP 适配器。即使 rig 通过的 gemini-cli/qwen/opencode/hermes，其命令二进制与 ACP 适配器尚未进镜像，冷启动会失败——镜像安装清单与 allowlist 条目随本 change 出片后，在 5.1 真机阶段同步落地并核对 heartbeat 托管集合。

证据：`evidence/harness-verification.json`（rig 报告）、`evidence/acp-handshake-2026-12-08.jsonl`（握手）、`evidence/rig-run-2026-12-08-v41flash.log`（本轮 rig 输出）；catalog 回写见 `lib/harness-catalog.json` 各条 `verified`。

## 5. 出片镜像适配器清单（5.1 前置，2026-12-08 本机核实）

runner ACP 适配层（`agent-runner/harness/acp.js`）以 argv[0] 起子进程、stdio 走 ACP JSON-RPC。rig 通过的四家，其 ACP 桥接入口与本机安装来源核实如下；**镜像安装清单与 allowlist 条目必须同批落地，缺任一家冷启动即失败**。

| catalog id | allowlist 名 | ACP 桥接 argv（真机核实 --help） | 安装来源（本机版本） | 进镜像状态 |
|---|---|---|---|---|
| gemini-cli | `gemini` | `gemini --acp`（`--acp` Starts the agent in ACP mode） | npm `@google/gemini-cli@0.72.1`（bin `gemini`） | npm 可装，待镜像 build 验证 |
| qwen | `qwen` | `qwen --acp`（`--acp` Starts the agent in ACP mode；`--channel ACP`） | npm `@qwen-code/qwen-code@0.28.7`（bin `qwen`） | npm 可装，待镜像 build 验证 |
| opencode | `opencode` | `opencode acp`（start ACP server） | npm `opencode-ai@1.17.3`；**需跑 postinstall** 按平台解包 optional-dep 二进制（`bin/opencode.exe` 占位文本，`--ignore-scripts` 会起不来） | 待镜像 build 验证 postinstall 链 |
| hermes | `hermes` | `hermes acp`（Start Hermes Agent in ACP mode） | pip editable 安装 `hermes-agent 0.21.4`（本机 `~/.hermes/hermes-agent/venv`，源码可编辑安装，**无固定分发版/无 npm 包**） | **blocker**：先固定可复现的 pip 分发版/源码快照，再进镜像；不进本轮 allowlist |

未通过/无适配器家（qoder、pi、zcode、trae、workbuddy、openclaw、kimi、codex、cursor、claude-code 既有桥接）不进本轮新增 allowlist；claude-code 既有 `@zed-industries/claude-code-acp@0.16.2` 维持现状。

回滚 tag 策略：本轮镜像增量以独立 npm prefix 层隔离（沿用 `/opt/harness-acp` 模式），回滚即回退上一枚 `platform` 片；allowlist 条目按家独立 key，可单条摘除。
