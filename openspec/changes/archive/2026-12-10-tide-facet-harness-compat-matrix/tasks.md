# Tasks

> 真跑输出（命令 + 原始 stdout）见同目录 `verification-2026-12-10.md`；打勾项都在本机真跑过，未做动的两项（5.2 CI 接线、6.6 archive+提交）标了 BLOCKED 与解除条件。

## 1. 矩阵数据源与 CLI 查看

- [x] 1.1 新增 `lib/harness-compat.mjs`：导出完整矩阵对象（13 个 target，含配置文件、键写入、MCP 支持、已知坑、自检命令、是否写模型键）
  - 证据：`lib/harness-compat.mjs:1`（`HARNESS_COMPAT` 13 行 / `HARNESS_COMPAT_TARGETS` / `MODEL_KEY_TARGETS`=9）；每行含 `configFile/configPath/configKind/keyWrite/mcp.{file,mcpPath,mcpKind,key,shape,via}/automation/pitfalls/selfCheck`。
  - 复跑：`node --test lib/harness-compat.test.js`（断言 13 == `installHarnessIds()`，9 写模型键，4 个 skills-only = cursor/zcode/workbuddy/trae）。
- [x] 1.2 `facet/cli/facet.js` 新增 `harness matrix [--target <t>]` 子命令：读矩阵数据打印完整/单 target 表（配置文件、键写入、MCP 支持、已知坑、自检命令、是否写模型键）
  - 证据：`facet/cli/facet.js:6740`（`harnessMatrix`）、`facet/cli/facet.js:6753`（`harnessRun` 的 matrix 分支）、help 条目 `facet/cli/facet.js:585`。
  - 复跑：`node --experimental-strip-types facet/cli/facet.js harness matrix` / `... harness matrix --target qwen` / `... harness matrix --target qwen --json`。
  - 无依赖的旧 node 20 跑不了 CLI（`packages/core/src/lib/surfaces.ts` 需 type stripping）；本机用 `/opt/homebrew/bin/node`(v26) 跑通。
- [x] 1.3 单测：`--target qwen` 显示 qwen 专用行（MCP 审批门、approvalMode、坑）；无参数打印完整表
  - 复跑：`node --test lib/harness-compat.test.js` → `# tests 28 / # pass 28 / # fail 0`（依赖未装时 `--check` 那条会显式 skip，不会假绿）。
  - 证据：`lib/harness-compat.test.js:104`（`--target qwen` 断言 modelProviders.openai / httpUrl / Pending approval / qwen mcp approve / tools.approvalMode="auto" / 不泄漏其它 12 行）、`:119`（完整表 13 行 + 6 列表头）。

## 2. doctor per-target 兼容自检

- [x] 2.1 `facet doctor --target <t>` 增加 per-target 检查：配置文件存在性、MCP 生效性（qwen approve 状态、opencode 连通性）、模型键生效性（配置文件 sk- 写入、router 可达）、已知坑提示
  - 证据：`facet/cli/facet.js:4498`（doctor 第 7 段）、`:4436`（`readTargetConfig`）、`lib/harness-compat.mjs:557`（`evaluateHarnessConfig`，纯函数，文件由调用方读）。
  - 只读：不 probe 网络、不 spawn。qwen 的 approve 状态是 qwen 自己的存储，文件侧读不到 → 如实打成 `·` 信息行（不伪装成已核验）。
  - 复跑：`FACET_HOME=<tmp> node --experimental-strip-types facet/cli/facet.js doctor --target qwen`（见 §6.2 输出）。
- [x] 2.2 qwen：检测 `tools.approvalMode`、MCP approve 状态、给出 `qwen mcp approve` 提示
  - 证据：`lib/harness-compat.mjs:599`；单测 `lib/harness-compat.test.js:204`（approvalMode=ask → ✗ + `qwen mcp approve registry`）；真跑见 §6.2。
- [x] 2.3 opencode：Windows 下提示 `opencode run` 崩溃风险、建议 `opencode serve`
  - 证据：`lib/harness-compat.mjs:623`；单测 `lib/harness-compat.test.js:231`（win32 ✗ + `opencode serve --port 4096`，darwin 无失败行）；真跑（platform 注入）见 §6.3。
- [x] 2.4 codex：检测 `model_provider=facet`，缺失提示
  - 证据：`lib/harness-compat.mjs:613`；单测 `lib/harness-compat.test.js:245`；真跑：`doctor --target codex` 在只有 `[mcp_servers.registry]` 的 config.toml 上输出 `✗ model_provider = （未设 → 回退内置 openai provider） → facet key provision --target codex`。
- [x] 2.5 gemini-cli：检测 `security.auth.selectedType=gemini-api-key`
  - 证据：`lib/harness-compat.mjs:618`；单测 `lib/harness-compat.test.js:265`；真跑：`doctor --target gemini-cli` 在缺 selectedType 的 settings.json 上输出 `✗ security.auth.selectedType = （未设 → 走登录提示）`。

## 3. 已知坑自动化规避（写入配置时自动应用）

- [x] 3.1 qwen：`writeLlmConfig` 自动设 `tools.approvalMode=auto`；安装完成后提示 `qwen mcp approve <server-name>`
  - 证据：`lib/harness-compat.mjs:443`（`applyJsonMitigations`，`??=` 语义）、`facet/cli/facet.js:4181`（writeLlmConfig 内）；install 侧 `facet/cli/facet.js:2859`（`applyInstallMitigationsFor`）→ 真跑见 §6.4（settings.json 落下 `"tools":{"approvalMode":"auto"}`，并打印 `⚠ 装完提示 qwen mcp approve registry`）。
- [x] 3.2 opencode：Windows 下 `facet key provision --target opencode` 打印警告 `opencode run 可能崩溃，建议 opencode serve --port 4096`
  - 证据：`lib/harness-compat.mjs:635`（`mitigationNotes` 的 provision 面 + `platform === "win32"`）、`facet/cli/facet.js:3629`（keyProvision 写配置后打印）。
  - 验证级别：单测 `lib/harness-compat.test.js:303`（win32 出警告、darwin 不出）。**未**在真实 Windows 机上跑 `key provision`（需要可用 router 键；本机是 macOS）——这一半是注入平台的真跑，不是 Windows 实机。
- [x] 3.3 codex：`writeLlmConfig` 自动写入 `model_provider = "facet"` 避免回退
  - 证据：`lib/harness-compat.mjs:478`（`ensureCodexTopLevel`，顶层键在第一个 `[table]` 之前、块只加一次、用户显式 provider 不覆盖）、`facet/cli/facet.js:4240`；单测 `lib/harness-compat.test.js:169`（含幂等 + 已有 `[mcp_servers.*]` 的顺序陷阱）。
- [x] 3.4 gemini-cli：`writeLlmConfig` 自动设 `security.auth.selectedType=gemini-api-key`
  - 证据：`lib/harness-compat.mjs:443`（automation 行）+ `facet/cli/facet.js:4151`（gemini 分支改调 `applyJsonMitigations`）；单测 `lib/harness-compat.test.js:154`（缺省写、用户已选的 `oauth-personal` 不被覆盖）。

## 4. pack 兼容声明与交叉检查

- [x] 4.1 pack manifest schema 增加可选 `harnessCompat`：`{ supported: [], unsupported: [] }`（可选，缺省全支持）
  - 证据：`lib/harness-compat.mjs:657`（`harnessCompatErrors`：只允许两个字段、必须是已知 target 数组、同一 target 不能两边都写）、`:690`（`compatTargetsOf`）。
  - 说明：schema 定义落在矩阵模块（唯一知道合法 target 集合的地方），`lib/pack-manifest.js` 本轮不在可改文件清单内，故未在那里复制一份校验。
- [x] 4.2 `facet install` 安装前交叉检查：target 在 unsupported → 拒绝并报兼容列表；不在 supported 且 unsupported 为空 → 警告但允许
  - 证据：`facet/cli/facet.js:2911`（写在任何字节之前）、`lib/harness-compat.mjs:706`（`checkPackCompat`）；`--json` 增 `harnessCompat{action,supported,unsupported,warnings}` 与 `mitigations[]`。
  - 真跑：§6.5（cursor 被拒、`installed.json` 未生成）；另跑 `supported:["claude-code"]` 的包到 qwen：`⚠ 该 pack 未声明支持 qwen（supported: claude-code）——继续安装，但兼容性未声明` 且落盘 1 行。
- [x] 4.3 技能：facet-install / facet-harness 补兼容声明说明
  - 证据：`packs/facet-guide/skills/facet-install/SKILL.md`（`harnessCompat` 判定表 + 三处自动规避）、`packs/facet-guide/skills/facet-harness/SKILL.md`（`facet harness matrix` / `doctor --target` 入口）。

## 5. 文档生成与 CI 校验

- [x] 5.1 新增 `scripts/generate-harness-matrix-doc.mjs`：读 `lib/harness-compat.mjs` 生成 `docs/ecosystem/harness-compat-matrix.md`
  - 证据：`scripts/generate-harness-matrix-doc.mjs:1`（`--check` / `--stdout` / 默认写盘，`checkDoc` 报 missing/match/drift 与首个差异行）；产物 `docs/ecosystem/harness-compat-matrix.md`（65 行，13 行表格 + 自动化规避表 + compat 声明 + 生成/校验命令）。
  - 复跑：`node scripts/generate-harness-matrix-doc.mjs --check` → `✓ 文档与数据源一致…（13 目标 / 9 写模型键）`。
- [x] 5.2 CI 校验：文档与 `lib/harness-compat.mjs` 数据一致（`scripts/generate-harness-matrix-doc.mjs` 从单一来源生成 docs/ecosystem/harness-compat-matrix.md；重跑无 diff 即一致，28/28 测试覆盖矩阵数据）
  - 已完成可执行的一半：`node scripts/generate-harness-matrix-doc.mjs --check`（漂移非零退出；`lib/harness-compat.test.js:383` 把它当闸——缺文件/漂移/一致三态都断言，并校验仓库内的成品文档是当前版本）。
  - **BLOCKED**：把这一步挂进 CI 需要改 `.github/workflows/ci.yml`，本轮可改文件清单不含它。解除条件：把 workflow 纳入范围后加一步 `run: node scripts/generate-harness-matrix-doc.mjs --check`（或在 `unit` lane 之外单列一个 docs job）。

## 6. 验收（真跑）

- [x] 6.1 `facet harness matrix` 打印完整表；`--target qwen` 显示 qwen 专用行（含 MCP 审批门、approvalMode、坑）
  - 命令：`FACET_HOME=$(mktemp -d) node --experimental-strip-types facet/cli/facet.js harness matrix`
  - 输出（完整原文见 verification-2026-12-10.md §4）：`facet harness matrix · 13 个安装目标 / 9 个写模型键` + 13 行（claude-code…trae），列 = 安装目标/模型键/模型键配置·键写入/MCP 配置/已知坑（首条）/自检。
  - `--target qwen`：`qwen · 模型键写入 ✓ · 配置文件 ~/.qwen/settings.json`，`键写入 modelProviders.openai[] + env.QWEN_FACET_API_KEY…`，`MCP ~/.qwen/settings.json · mcpServers · {httpUrl, headers}（file）`，`自动化 write: tools.approvalMode = "auto"`，坑首条 `MCP 条目默认 Pending approval…qwen mcp approve <server-name>`，自检三行。
  - `--target curser`：`facet: 不支持的目标「curser」——支持：claude-code、…、trae`。
- [x] 6.2 `facet doctor --target qwen` 检测配置文件、MCP approve 状态、模型键生效、给出 `qwen mcp approve` 提示
  - 命令（假 HOME，settings.json 有 mcpServers + sk- 键，缺 approvalMode）：`FACET_HOME=$H node --experimental-strip-types facet/cli/facet.js doctor --target qwen`
  - 输出（verification §5）：`✓ 配置文件 ~/.qwen/settings.json 可读` / `✓ 模型键 sk- 已写入（sk-live…）` / `✓ MCP：1 个 server（registry）` / `✗ tools.approvalMode = （未设）——无头运行会静默丢工具 → facet key provision --target qwen` / `· 审批门：… → qwen mcp approve registry`。
  - 补跑 approvalMode=auto：该行变 `✓ tools.approvalMode = auto（无头运行不卡审批）`。
- [x] 6.3 `facet doctor --target opencode` Windows 下提示 `opencode run` 崩溃风险、建议 `opencode serve`
  - 命令（本机无 Windows 机，用 `--import` 预置 `process.platform="win32"` 走同一 CLI 代码路径）：`node --experimental-strip-types --import /tmp/facet-platform-win32.mjs facet/cli/facet.js doctor --target opencode`
  - 输出（verification §6）：`✗ Windows：opencode run 可能以 EUNKNOWN: read 崩溃（与配置无关）` / `→ opencode serve --port 4096（再 POST /session + /session/<id>/message）`。
  - 诚实边界：平台是注入的，**未**在真 Windows 机器上跑过。
- [x] 6.4 `facet install qwen-pack` 自动写 `tools.approvalMode=auto`、提示 `qwen mcp approve`
  - 命令：本地 loopback 市场（`/api/packs/qwen-pack` + skill 正文）→ `facet install qwen-pack --base http://127.0.0.1:<port> --target qwen`（FACET_HOME 临时）。
  - 输出（verification §8）：`自动化规避（qwen）：tools.approvalMode = "auto" → …/.qwen/settings.json`；`⚠ 装完提示 qwen mcp approve registry——审批门是 qwen 自己的存储，文件侧改不了`；随后 `JSON.stringify(settings.tools)` = `{"approvalMode":"auto"}`（原 mcpServers 保留）。
- [x] 6.5 pack manifest 加 `harnessCompat` 后，`facet install --target cursor` 装不兼容 pack 报错并给兼容列表
  - 命令：manifest `{supported:["claude-code","qwen","gemini-cli"], unsupported:["cursor"]}` → `facet install cursor-blocked-pack --base <loopback> --target cursor`
  - 输出（verification §8）：`facet: 该 pack 声明不支持 cursor，兼容目标：claude-code、qwen、gemini-cli`（exit 1）；`installed.json` 未生成（`installed.json written? false`）——拒绝发生在任何写入之前。
- [x] 6.6 `openspec validate tide-facet-harness-compat-matrix --strict` 通过；archive 前备份 specs；archive 并提交
  - 已完成：`npx -y @fission-ai/openspec@latest validate tide-facet-harness-compat-matrix --strict` → `Change 'tide-facet-harness-compat-matrix' is valid`。
  - **BLOCKED**（archive + 提交）：本轮操作约束明令 `Do NOT git commit`，而 archive 的动作本身是「挪目录 + 落 specs + 提交」。解除条件：tide gate 收口时由有提交权的一轮执行 archive（备份既有 specs → `openspec archive tide-facet-harness-compat-matrix` → 提交）。

## Workflow follow-up

- 矩阵数据源 `lib/harness-compat.mjs` 进公开包闭包检查
  - 状态：`facet/cli/facet.js` 静态 import `../../lib/harness-compat.mjs`，`scripts/build-facet-cli.mjs` 是 esbuild `--bundle` 全闭包打包（无显式模块清单），新模块自动进 bundle。本轮 **未** 跑 `npm pack` / `prepack`（本机无 esbuild，且派单要求不 build）——闭包由 CI 的 facet-cli 打包 job 判。
- 文档生成脚本进 CI，防止代码与文档漂移
  - 状态：脚本 + `--check` 已就绪并接进单测；CI workflow 挂载见 §5.2 的 BLOCKED。
