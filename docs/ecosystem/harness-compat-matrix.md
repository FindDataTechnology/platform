# Harness 兼容矩阵（13 安装目标 / 9 模型键写入）

> 本文件由 `scripts/generate-harness-matrix-doc.mjs` 从 `lib/harness-compat.mjs` 生成——**不要手改**。
> 改矩阵请改数据源，再跑 `node scripts/generate-harness-matrix-doc.mjs`；CI 用 `--check` 判漂移。

同一份数据支撑四个查看面：`facet harness matrix`（本表）、`facet harness matrix --target <t>`（单行全字段）、
`facet doctor --target <t>`（per-target 自检）、`facet install` / `facet key provision`（自动规避）。

## 1. 完整矩阵

| 安装目标 | 模型键写入 | 模型键配置文件 | 键写入方式 | MCP 配置 | 已知坑 | 自检命令 |
|---|---|---|---|---|---|---|
| `claude-code` | ✅ | `~/.claude/settings.json` | env.ANTHROPIC_BASE_URL + env.ANTHROPIC_API_KEY（并 pin ANTHROPIC_MODEL/…_SONNET/…_OPUS/…_HAIKU） | `~/.claude.json` · mcpServers（顶层，user 级） · {type:"http", url, headers}（file） | • 模型键写在 ~/.claude/settings.json 的 env 块里，不是导出 shell 环境变量。<br>• MCP 用户级条目在 ~/.claude.json 顶层 mcpServers，不在 ~/.claude/settings.json——写错文件不报错，只表现为没有工具。 | `facet harness matrix --target claude-code`<br>`facet doctor --target claude-code`<br>`claude -p "hi" --output-format text` |
| `cursor` | — | — | —（不写模型键：Cursor 用自己的模型订阅） | `~/.cursor/mcp.json` · mcpServers · {url, headers}（file） | • 技能目录支持随 Cursor 版本而异；目录未被读取时把 SKILL.md 接进 .cursor/rules/。<br>• 项目级 MCP 写 <dir>/.cursor/mcp.json，只有带 --project 才写。 | `facet harness matrix --target cursor`<br>`facet doctor --target cursor`<br>`重启 Cursor → 设置 → MCP 看连接状态` |
| `zcode` | — | — | —（不写模型键：只装技能 / MCP） | `~/.zcode/cli/config.json` · mcp.servers（多一层 mcp 容器） · {type:"http", url, headers}（file） | • MCP 在 mcp.servers 下（多一层容器）；写成顶层 mcpServers 不会被读取。 | `facet harness matrix --target zcode`<br>`facet doctor --target zcode` |
| `codex` | ✅ | `~/.codex/config.toml` | 顶层 model_provider="facet" + model + [model_providers.facet]（env_key=OPENAI_API_KEY，键在 ~/.codex/auth.json/环境变量） | `~/.codex/config.toml` · [mcp_servers.<name>] · url + http_headers（file） | • 没有顶层 model_provider = "facet" 时 codex 用内置 openai provider，[model_providers.facet] 是死配置。<br>• 顶层键必须写在第一个 [table] 之前，否则 TOML 把它们算进上一个表。<br>• key 不在 config.toml 里：env_key 只是变量名，真键走 ~/.codex/auth.json 或 OPENAI_API_KEY。 | `facet harness matrix --target codex`<br>`facet doctor --target codex`<br>`codex mcp list` |
| `gemini-cli` | ✅ | `~/.gemini/settings.json` | apiKey + baseUrl + model.name + security.auth.selectedType=gemini-api-key | `~/.gemini/settings.json` · mcpServers · {httpUrl, headers}（注意是 httpUrl）（file） | • security.auth.selectedType 缺失 → 交互登录提示；headless 直接退出码 41。<br>• MCP 字段是 httpUrl 不是 url；写错不报错，只表现为工具列表为空。<br>• 改 settings.json 后必须重启 gemini，旧进程不重读。 | `facet harness matrix --target gemini-cli`<br>`facet doctor --target gemini-cli`<br>`gemini -p "hi"` |
| `workbuddy` | — | — | —（不写模型键：客户端自带模型） | `~/.workbuddy/mcp.json` · mcpServers · {type:"http", url, headers}（--oauth 写前瞻 oauth 块）（file） | • 技能目录是 ~/.workbuddy/skills（不是 .codebuddy/skills）；放错目录客户端不列。<br>• 5.9.3 用户级 mcp.json 加载器不消费 oauth 块——免键条目是前瞻形状，今日真连接贴 wgk- 键。 | `facet harness matrix --target workbuddy`<br>`facet doctor --target workbuddy`<br>`客户端「已安装」列表看技能与 MCP` |
| `qwen` | ✅ | `~/.qwen/settings.json` | modelProviders.openai[] + env.QWEN_FACET_API_KEY + model.name + security.auth.selectedType=openai | `~/.qwen/settings.json` · mcpServers · {httpUrl, headers}（file） | • MCP 条目默认 Pending approval——agent 看不到它的工具，装完要 qwen mcp approve <server-name>（qwen mcp list 看哪些待批）。<br>• tools.approvalMode 不设 auto 时无头运行不会弹审批；工具一样静默缺席。<br>• 改 settings.json 后必须重启 qwen，旧进程不重读。 | `facet harness matrix --target qwen`<br>`facet doctor --target qwen`<br>`qwen mcp list` |
| `opencode` | ✅ | `~/.config/opencode/opencode.json` | provider.facet（v1：npm+options）或 providers.facet（v2：package+settings）+ model="facet/<id>" | `~/.config/opencode/opencode.json` · mcp · {type:"remote", url, headers, enabled}（file） | • Windows 上 opencode run 可能以 EUNKNOWN: read 崩溃（与配置无关）；改用 opencode serve --port 4096 + POST /session。<br>• 配置 schema 变了两个大版本：v1 用 provider.*.npm/options，v2 用 providers.*.package/settings；按 opencode --version 主版本写。<br>• MCP 容器在版本间从 {mcp:{servers:{}}} 变成扁平 {mcp:{}}；写扁平形式。 | `facet harness matrix --target opencode`<br>`facet doctor --target opencode`<br>`opencode --version` |
| `qoder` | ✅ | `~/.qoder/settings.json` | providers.facet（openai-compatible）+ security.auth.selectedType=openai + model.name=facet/<id> | `~/.qoder/mcp.json（由 qodercli 写）` · qodercli mcp add-json · {type:"http", url, headers}（cli） | • MCP 不手写文件：走 qodercli mcp add-json，写进 qoder 自己的存储（qodercli mcp list 核对）。<br>• 技能安装同样走 qoder 自己的 skills install --scope user。 | `facet harness matrix --target qoder`<br>`facet doctor --target qoder`<br>`qodercli mcp list` |
| `pi` | ✅ | `~/.pi/agent/models.json` | providers.facet.{baseUrl, api:"openai-completions", apiKey, models[]} | `~/.pi/agent/mcp.json` · 顶层 name→entry（无容器键） · {url, headers}（file） | • MCP 是 mcp.json 顶层 name→{url,headers}，没有 mcpServers 容器；多包一层就读不到。<br>• agent 目录可被 PI_CODING_AGENT_DIR 改走；改过之后 facet 写的 ~/.pi/agent 不再是它读的位置。 | `facet harness matrix --target pi`<br>`facet doctor --target pi` |
| `openclaw` | ✅ | `~/.openclaw/openclaw.json` | models.providers.facet.{baseUrl, api:"openai-completions", apiKey, models[]} | `~/.openclaw/openclaw.json` · mcp.servers · {url, transport:"streamable-http", headers}（file） | • MCP 只认 mcp.servers；nodeHost.mcp.servers 只喂 Gateway，exec 回合看不到。<br>• 技能在活动 state dir 的 skills/ 下；多实例共用一个 HOME 时会互相看到技能。 | `facet harness matrix --target openclaw`<br>`facet doctor --target openclaw` |
| `hermes` | ✅ | `~/.hermes/config.yaml` | model.{default, provider:"custom", base_url, api_key} | `~/.hermes/config.yaml` · mcp_servers.<name>.{url, headers} · YAML（真 YAML 解析器写，不拼字符串）（file） | • model.provider 必须是 custom，否则 base_url 被忽略、请求打到官方端点。<br>• hermes mcp add 需要交互 token，无法无头；facet 直接写 config.yaml。 | `facet harness matrix --target hermes`<br>`facet doctor --target hermes` |
| `trae` | — | — | —（不写模型键：只装技能 / MCP） | `~/.trae/trae_config.yaml` · mcp_servers + allow_mcp_servers · stdio：npx supergateway --streamableHttp <url>（trae 只支持 stdio MCP）（supergateway） | • trae-agent 只支持 stdio MCP，远程 server 必须经 supergateway 转接（CLI 已写好转接命令）。<br>• server 必须进 allow_mcp_servers，否则 discovered-but-unusable。 | `facet harness matrix --target trae`<br>`facet doctor --target trae` |

## 2. 自动化规避（写入配置时自动应用）

规避只在缺省时写（`??=` 语义）：用户显式配过的值优先，doctor 会把不一致点出来，不静默覆盖。

| 安装目标 | 面 | 字段 | 值 | 为什么 |
|---|---|---|---|---|
| `claude-code` | write | `env.ANTHROPIC_MODEL` | `"deepseek-v4-pro"` | 不 pin 模型时 claude 请求 claude-sonnet-5，网关 503 |
| `codex` | write | `model_provider` | `"facet"` | 缺省时 codex 回退内置 openai provider，[model_providers.facet] 整块被忽略 |
| `gemini-cli` | write | `security.auth.selectedType` | `"gemini-api-key"` | 缺这段会走登录/auth 提示，headless 退出 41 |
| `qwen` | write | `tools.approvalMode` | `"auto"` | 不设 auto 时无头运行不弹审批，MCP 工具静默缺席 |
| `qwen` | install | — | — | 装完提示 qwen mcp approve <server-name>——审批门是 qwen 自己的存储，文件侧改不了 |
| `opencode` | provision | — | — | Windows：opencode run 可能崩溃，打印 opencode serve --port 4096 的建议 |

## 3. pack 兼容声明（manifest.harnessCompat）

pack manifest 可选字段，缺省视为全支持（旧 pack 不受影响）：

```json
{"harnessCompat": {"supported": ["claude-code", "gemini-cli"], "unsupported": ["cursor", "workbuddy"]}}
```

- target 在 `unsupported` → `facet install` 拒绝安装并打印兼容目标列表；
- 不在 `supported` 且 `unsupported` 为空 → 警告但允许（声明是可选承诺，不是白名单）；
- 同一 target 同时出现在两处 / 未知 target → 清单不合法，安装拒绝。

## 4. 生成与校验

```bash
node scripts/generate-harness-matrix-doc.mjs           # 重写本文件
node scripts/generate-harness-matrix-doc.mjs --check   # 只校验：漂移则非零退出
node scripts/generate-harness-matrix-doc.mjs --stdout  # 打到 stdout，不落盘
```

## 5. 口径

- 「模型键写入」= `writeLlmConfig` 把 `sk-` 键写进该 harness 的原生配置；其余 4 个目标只装技能/MCP。
- 「MCP 配置」= 持 `wgk-` 键后 `install --write-mcp` 代写的位置与条目形状；`via` 说明是不是文件写入。
- 「已知坑」只收会**静默**失败的（写错不报错、只表现为没有工具/没有模型），不含使用偏好。
