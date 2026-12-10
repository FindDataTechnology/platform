# 真跑记录 · tide-facet-harness-compat-matrix（2026-12-10，macOS 本机）

所有命令都在本仓根目录执行；`FACET_HOME` 一律临时目录，不碰真 `~/.facet` / `~/.qwen`。
本机 node：`/opt/homebrew/bin/node` v26.13.0（`facet/cli/facet.js` 静态 import 的
`packages/core/src/lib/surfaces.ts` 需要 type stripping，仓库默认 node 20 跑不了 CLI）。
`node_modules` 是空的，为跑真 CLI 只做了两处指到兄弟仓的软链（未入库、未改包）：
`@finddatatechnology/run-card → ../../../run-card`、`js-yaml → ../../../paas/node_modules/js-yaml`。

## 1. 单测（矩阵数据 + 渲染 + 医生判定 + doc 闸）

```
$ node --test lib/harness-compat.test.js
```
```
ok 1 - matrix covers exactly the 13 install targets the harness catalog ships
ok 2 - exactly 9 targets get a model key written; skills-only targets say so
ok 3 - every row carries a parseable config location, an MCP story, pitfalls and a self-check
ok 4 - matrix keys stay in sync with the CLI's own target tables (MCP_TARGETS / SKILLS_SUBDIR)
ok 5 - harnessCompat rejects a typo with the valid set, never undefined
ok 6 - facet harness matrix --target qwen shows the qwen-only row
ok 7 - facet harness matrix with no target prints the full 13-target table
ok 8 - --json rows carry the same fields as the text view
ok 9 - qwen: tools.approvalMode defaults to auto but never overwrites a user value
ok 10 - gemini-cli: security.auth.selectedType defaults to gemini-api-key
ok 11 - install surface applies only install rows (qwen approvalMode, not write rows twice)
ok 12 - codex: top-level model_provider/model precede the first table; block appended once
ok 13 - codex top-level keys land before an existing [table] (the TOML trap)
ok 14 - qwen doctor: flags missing approvalMode, names qwen mcp approve with the servers
ok 15 - qwen doctor: fresh machine fails the file checks and points at key provision
ok 16 - opencode doctor: Windows gets the run-crash warning and the serve fix; macOS does not
ok 17 - codex doctor: missing model_provider is a verified failure, facet is a pass
ok 18 - gemini-cli doctor: selectedType is checked, not assumed
ok 19 - doctor on a skills-only target checks MCP but never demands a model key
ok 20 - yaml targets read their key/MCP out of the parsed document (hermes)
ok 21 - mitigationNotes: qwen names the servers, opencode warns only on Windows
ok 22 - no declaration = full support (old packs unaffected)
ok 23 - supported/unsupported shape is validated, typos reject instead of silently allowing
ok 24 - target in unsupported → reject and print the compatible list
ok 25 - not in supported with empty unsupported → warn but allow
ok 26 - unsupported-only declaration still allows every other target
ok 27 - generated markdown carries all 13 rows and the automation table
ok 28 - --check reports missing, then match, then drift (the CI gate's three states)
# tests 28
# pass 28
# fail 0
# skipped 0
```

## 2. 文档生成闸（`--check` 三态）

```
$ node scripts/generate-harness-matrix-doc.mjs --check
```
```
✓ 文档与数据源一致：docs/ecosystem/harness-compat-matrix.md（13 目标 / 9 写模型键）
```

## 3. openspec 校验

```
$ npx -y @fission-ai/openspec@latest validate tide-facet-harness-compat-matrix --strict
```
```
Change 'tide-facet-harness-compat-matrix' is valid
```

## 4. `facet harness matrix`（6.1）

```
$ FACET_HOME=$(mktemp -d) node --experimental-strip-types facet/cli/facet.js harness matrix
```
```
facet harness matrix · 13 个安装目标 / 9 个写模型键
来源：lib/harness-compat.mjs（单一来源；文档由 scripts/generate-harness-matrix-doc.mjs 生成）

安装目标 | 模型键 | 模型键配置 / 键写入 | MCP 配置 | 已知坑（首条） | 自检
--- | --- | --- | --- | --- | ---
claude-code | ✓ | ~/.claude/settings.json · env.ANTHROPIC_BASE_URL + env.ANTHROPIC_API_KEY（并 pin ANTHROPIC_MODEL/…_SONNET/…_OPUS/…_HAIKU） | ~/.claude.
cursor | — | —（不写模型键：Cursor 用自己的模型订阅） | ~/.cursor/mcp.json · mcpServers | 技能目录支持随 Cursor 版本而异；目录未被读取时把 SKILL.md 接进 .cursor/rules/。 | facet harness mat
zcode | — | —（不写模型键：只装技能 / MCP） | ~/.zcode/cli/config.json · mcp.servers（多一层 mcp 容器） | MCP 在 mcp.servers 下（多一层容器）；写成顶层 mcpServers 不会被读取。 | facet harne
codex | ✓ | ~/.codex/config.toml · 顶层 model_provider="facet" + model + [model_providers.facet]（env_key=OPENAI_API_KEY，键在 ~/.codex/auth.json/环境变量） | ~/
gemini-cli | ✓ | ~/.gemini/settings.json · apiKey + baseUrl + model.name + security.auth.selectedType=gemini-api-key | ~/.gemini/settings.json · mcpSe
workbuddy | — | —（不写模型键：客户端自带模型） | ~/.workbuddy/mcp.json · mcpServers | 技能目录是 ~/.workbuddy/skills（不是 .codebuddy/skills）；放错目录客户端不列。 | facet harness mat
qwen | ✓ | ~/.qwen/settings.json · modelProviders.openai[] + env.QWEN_FACET_API_KEY + model.name + security.auth.selectedType=openai | ~/.qwen/setting
opencode | ✓ | ~/.config/opencode/opencode.json · provider.facet（v1：npm+options）或 providers.facet（v2：package+settings）+ model="facet/<id>" | ~/.config
qoder | ✓ | ~/.qoder/settings.json · providers.facet（openai-compatible）+ security.auth.selectedType=openai + model.name=facet/<id> | ~/.qoder/mcp.json
pi | ✓ | ~/.pi/agent/models.json · providers.facet.{baseUrl, api:"openai-completions", apiKey, models[]} | ~/.pi/agent/mcp.json · 顶层 name→entry（无容器键） 
openclaw | ✓ | ~/.openclaw/openclaw.json · models.providers.facet.{baseUrl, api:"openai-completions", apiKey, models[]} | ~/.openclaw/openclaw.json · 
hermes | ✓ | ~/.hermes/config.yaml · model.{default, provider:"custom", base_url, api_key} | ~/.hermes/config.yaml · mcp_servers.<name>.{url, headers}
trae | — | —（不写模型键：只装技能 / MCP） | ~/.trae/trae_config.yaml · mcp_servers + allow_mcp_servers | trae-agent 只支持 stdio MCP，远程 server 必须经 supergateway 转接（C

单 target 全字段：facet harness matrix --target <t>
```

```
$ ... facet/cli/facet.js harness matrix --target qwen
```
```
facet harness matrix · 13 个安装目标 / 9 个写模型键
来源：lib/harness-compat.mjs（单一来源；文档由 scripts/generate-harness-matrix-doc.mjs 生成）

qwen · 模型键写入 ✓ · 配置文件 ~/.qwen/settings.json
  键写入   modelProviders.openai[] + env.QWEN_FACET_API_KEY + model.name + security.auth.selectedType=openai
  MCP      ~/.qwen/settings.json · mcpServers · {httpUrl, headers}（file）
  自动化   write: tools.approvalMode = "auto" —— 不设 auto 时无头运行不弹审批，MCP 工具静默缺席
  自动化   install —— 装完提示 qwen mcp approve <server-name>——审批门是 qwen 自己的存储，文件侧改不了
  已知坑
           - MCP 条目默认 Pending approval——agent 看不到它的工具，装完要 qwen mcp approve <server-name>（qwen mcp list 看哪些待批）。
           - tools.approvalMode 不设 auto 时无头运行不会弹审批；工具一样静默缺席。
           - 改 settings.json 后必须重启 qwen，旧进程不重读。
  自检
           facet harness matrix --target qwen
           facet doctor --target qwen
           qwen mcp list
```

```
$ ... facet/cli/facet.js harness matrix --target curser
```
```
facet: 不支持的目标「curser」——支持：claude-code、cursor、zcode、codex、gemini-cli、workbuddy、qwen、opencode、qoder、pi、openclaw、hermes、trae
```

## 5. `facet doctor --target qwen`（6.2；假 HOME：有 mcpServers/sk- 键，缺 approvalMode）

```
$ FACET_HOME=$H node --experimental-strip-types facet/cli/facet.js doctor --target qwen
```
```
facet doctor · 环境体检（target=qwen）
  ✓ harness 已发现 1 个：qwen
      → facet key provision --target qwen
  ✓ 配置文件 ~/.qwen/settings.json 可读
  ✓ 模型键 sk- 已写入（sk-live…）
  ✓ MCP：1 个 server（registry）
  ✗ tools.approvalMode = （未设）——无头运行会静默丢工具
      → facet key provision --target qwen
  · 审批门：MCP 条目默认 Pending approval（状态在 qwen 自己的存储，文件侧读不到）
      → qwen mcp approve registry
  · 已知坑：MCP 条目默认 Pending approval——agent 看不到它的工具，装完要 qwen mcp approve <server-name>（qwen mcp list 看哪些待批）。
  · 已知坑：tools.approvalMode 不设 auto 时无头运行不会弹审批；工具一样静默缺席。
  · 已知坑：改 settings.json 后必须重启 qwen，旧进程不重读。
```

同一条命令，把 `tools.approvalMode` 设为 `auto` 后：

```
$ FACET_HOME=$H ... doctor --target qwen
```
```
  ✓ tools.approvalMode = auto（无头运行不卡审批）
  · 已知坑：tools.approvalMode 不设 auto 时无头运行不会弹审批；工具一样静默缺席。
```

## 6. `facet doctor --target opencode`（6.3；无 Windows 机 → 注入 `process.platform="win32"`）

预载：`Object.defineProperty(process, "platform", { value: "win32" })`（`--import` 一个 /tmp 里的 ESM），
随后走的是同一条 CLI 代码路径。

```
$ node --experimental-strip-types --import /tmp/facet-platform-win32.mjs facet/cli/facet.js doctor --target opencode
```
```
  ✗ Windows：opencode run 可能以 EUNKNOWN: read 崩溃（与配置无关）
      → opencode serve --port 4096（再 POST /session + /session/<id>/message）
  · 已知坑：Windows 上 opencode run 可能以 EUNKNOWN: read 崩溃（与配置无关）；改用 opencode serve --port 4096 + POST /session。
```

同一份配置在 macOS 上（`platform=darwin`）不该出现这一行 —— 见单测 `opencode doctor: Windows gets ... macOS does not`。

## 7. `facet doctor --target codex` / `--target gemini-cli`

```
$ ... doctor --target codex        # config.toml 只有 [mcp_servers.registry]
$ ... doctor --target gemini-cli   # settings.json 只有 mcpServers
```
```
facet doctor · 环境体检（target=codex）
  ✓ harness 已发现 3 个：codex, gemini-cli, opencode
      → facet key provision --target codex
  ✓ 配置文件 ~/.codex/config.toml 可读
      → facet key provision --target codex
  ✗ model_provider = （未设 → 回退内置 openai provider）
      → facet key provision --target codex
  · 已知坑：没有顶层 model_provider = "facet" 时 codex 用内置 openai provider，[model_providers.facet] 是死配置。
  · 已知坑：key 不在 config.toml 里：env_key 只是变量名，真键走 ~/.codex/auth.json 或 OPENAI_API_KEY。
facet doctor · 环境体检（target=gemini-cli）
  ✓ harness 已发现 3 个：codex, gemini-cli, opencode
      → facet key provision --target gemini-cli
  ✓ 配置文件 ~/.gemini/settings.json 可读
      → facet key provision --target gemini-cli
  ✗ security.auth.selectedType = （未设 → 走登录提示）
      → facet key provision --target gemini-cli
  · 已知坑：security.auth.selectedType 缺失 → 交互登录提示；headless 直接退出码 41。
  · 已知坑：改 settings.json 后必须重启 gemini，旧进程不重读。
```

## 8. `facet install` 兼容声明交叉检查与安装面规避（6.4 / 6.5）

本地 loopback 市场（`/tmp/facet-install-probe.mjs` 起 http server，返回三个 pack：
qwen-pack 无声明、cursor-blocked-pack `unsupported:["cursor"]`、declared-elsewhere-pack
`supported:["claude-code"]`），每次 `FACET_HOME` 都是新临时目录。

```
$ node --experimental-strip-types /tmp/facet-install-probe.mjs
```
```
=== 6.4 install qwen-pack (exit 0) ===
自动化规避（qwen）：tools.approvalMode = "auto" → /var/folders/rp/2v4sddsn10vg4z9sljcz87sh0000gn/T/facet-6-4-h3MKmU/.qwen/settings.json
  ⚠ 装完提示 qwen mcp approve registry——审批门是 qwen 自己的存储，文件侧改不了
        —— no browser/CI: facet key provision --key sk-… (create a key in the router console first)
    "approvalMode": "auto"
approvalMode = "auto"
=== 6.5 install cursor-blocked-pack --target cursor (exit 1) ===
facet: 该 pack 声明不支持 cursor，兼容目标：claude-code、qwen、gemini-cli
installed.json written? false
=== 4.2 warn-but-allow install --target qwen (exit 0) ===
⚠ 该 pack 未声明支持 qwen（supported: claude-code）——继续安装，但兼容性未声明
自动化规避（qwen）：tools.approvalMode = "auto" → /var/folders/rp/2v4sddsn10vg4z9sljcz87sh0000gn/T/facet-4-2-warn-MdpkKy/.qwen/settings.json
  ⚠ 装完提示 qwen mcp approve <server-name>——审批门是 qwen 自己的存储，文件侧改不了
        —— no browser/CI: facet key provision --key sk-… (create a key in the router console first)
installed rows: 1
```

## 9. 相邻回归（未改动的面，确认没被带坏）

```
$ node --test facet/cli/harness-config.test.mjs facet/cli/capability-guides.test.mjs
```
```
# tests 11
# pass 11
# fail 0
```

```
$ node scripts/test-facet-docs-facts.mjs
$ node scripts/test-facet-cli.mjs
```
```
ℹ tests 17
ℹ pass 17
ℹ fail 0
ℹ tests 3
ℹ pass 3
ℹ fail 0
```
