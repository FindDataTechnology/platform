# Proposal: add-acp-obligation-mcp（知库 + 永忆 = ACP 会话的平台固有 MCP）

## Why

用户 2026-12-21 追问「永忆现在挂载到豆包上了吗，豆包的 acp 是怎么使用永忆的」「知库和永忆最好都要作为一个固有的 mcp 挂载吧」。
核查结论（origin/main + 本机实测）：

- 豆包自身连接器注册表（`doubao mcp list --json`）只有 7 个内置连接器，无 fd-memory、无 library。
- Tide 的 ACP 车道（`facet chat --harness doubao/claude/codex-acp`）的 `session/new.mcpServers` 只来自岗位包声明的 refs（`acpPackMcpServers`），而市场对 `fd-memory` / `library` 只回 `resolvedKind:"builtin-local", resolvedEndpoint:null` → 被跳过 → 0 行；`packMcpPlan("doubao")` 实测 `mode:"none", rows:[], unresolved:2`。
- 知库 + 永忆在平台里都是 `lib/builtin-capabilities.json` 的 core 面（dsh 内建会话的 startup core 集，`MCP_STARTUP_CORE_NAMES`），ACP 车道没有 parity：claude 仅靠个人 `~/.claude.json` 里手写的 fd-memory 行（非平台保证、无知库），codex 两者皆无；`harnessMcpTransport("codex")` 还是 unknown。

## What Changes

- 新模块 `facet/cli/acp-obligations.mjs`：`platformMcpObligationRows({harness, env, cwd})` 在**带岗位令牌**（`YONGYI_TOKEN_<HARNESS>` / `FACET_MEMORY_TOKEN` / tide 共享的 `YONGYI_TOKEN_CLAUDE_CODE` / `YONGYI_TOKEN`）的 ACP 会话里追加两条平台固有行：
  - `fd-memory`：http 行，url 取 `FACET_MEMORY_MCP_URL` / `YONGYI_URL` / 默认 `http://127.0.0.1:49375/mcp`，`Authorization: Bearer <岗位令牌>`（字面值，同包行 wgk 的既有形态）。
  - `library`：原生 stdio 行 `{type:"stdio", name:"library", command:<node>, args:[<repo>/server/library-mcp.js], env:[PLATFORM_DATA_DIR, LIBRARY_*]}`；脚本路径按 显式 env → 平台根 env → CLI 相对仓库根 → cwd/server 解析，找不到跳过并记 `library-script-not-found`（不猜）。
  - 门：无令牌 / `FACET_MCP_OBLIGATIONS=0` → 不出行，与改动前字节等价。
- `facet/cli/acp-mcp-rows.mjs`：`HTTP_MCP_HARNESSES` 加 `codex`；`mcpRowsForHarness` 新增 `stdioRows` 参数，原生 stdio 行对 http/stdio harness 都原样直通，且不占 `declared` 分母；stdio harness 的 http 行改由本地桥 `facet/cli/http-mcp-stdio-bridge.mjs` 承载（`node <abs script> --url <url> --header "Name: Value"…`，绝对 node + 绝对脚本，`env:[]` 即可），不再用 `npx -y supergateway`。
- `facet/cli/facet.js`：`packMcpPlan` 合并义务行（无 `--pack` 的 ACP 会话也计算 plan）；`buildPackSystemPrompt` 追加「平台固有 MCP」段（只列真进 rows 的名字 + 工具名）；chat 打印 `MCP·义务` 真话行；`doubao-cdp` 桥（`FACET_ACP_BIN=*acp-cdp-bridge*`）不承载 `session/new.mcpServers` → 义务行不装并明说；`session/new` 报 `MCP server startup failed` 时翻译成 `ACP_MCP_START_FAILED` 可读报错（含行名、errorCode、三条出路；握手在首次 turn 的惰性会话里发生，所以初始化与 turn 两处都翻译，`--json` 信封同样带 code）。

## 实测发现（2026-12-21，本机）

- codex 车道（全局 `facet` 构建产物，`facet chat --harness codex --pack ~/finddata/fleet-packs/tide/tide-coding-roles --agent tide-operator`）真 turn 成功（exit 0）：`session/new` 行经义务挂载为 fd-memory http Bearer 岗位令牌 + library 原生 stdio；codex-acp 实测两服务器都 Ready；用本地录制代理抓 codex-acp 实际发给模型供应商的请求体，`tools` 含命名空间 `mcp__fd_memory`（10 子工具，含 memory_query 等）与 `mcp__library`（10 子工具，含 search_library 等）。注：codex 0.137 用命名空间形态暴露 MCP 工具，本机 deepseek-flash 网关模型不认平铺名（口述“没有工具”不作证据，抓包为准）。
- 全局 dist 真机暴露并修的两处：`import.meta.dirname` 为 `facet/cli/dist` 时定位 `<repo>/server/library-mcp.js` 需上三级候选（否则 `library-script-not-found`）；岗位包声明的 fd-memory 与义务行同名会让 session/new 出现重复行 → 同名包行让位义务行并扣减 declared。
- claude 车道真 turn 成功（exit 0，10.7s）：`MCP·义务 已挂载 fd-memory、library`；模型确认工具面有 `memory_query` 与 `search_library`（deferred 工具）。
- 豆包侧（2026-12-21 订正）：豆包 2.39.2 的 ACP 本身正常（无义务行 / 仅 library 行 `session/new` 均成功；且 `acp serve` 只收 stdio 行：http 行 → `-32602 Only stdio MCP servers are supported.`）。真正失败点：豆包 helper 启动 stdio 子进程时**不继承环境**、只给行里声明的 `env`——旧 `npx -y supergateway` 桥行 `env:[]` 让 `#!/usr/bin/env node` 找不到 node（28ms `MCP_PROTOCOL`），补 PATH/HOME 后又冷下载 supergateway 撞 `mcp_start_timeout`。修复为本地 `http-mcp-stdio-bridge.mjs` 桥（仓库自带 SDK，空环境下实测 0.3s 起、initialize + tools/list 10 个工具）后，豆包真 turn 成功（`MCP·义务 已挂载 fd-memory、library`，turn ok 60.6s，exit 0），全局 `facet` 真 turn 里模型真实调用了两个义务工具：`search_library(query="tide")` 返回 `No matches for "tide".`，`memory_query(q="tide operator")` 返回 `{"results": [], "total": 0, "truncated": false}`（turn ok 68.5s，exit 0）。`ACP_MCP_START_FAILED` 可读报错保留给真故障时用。

## Capabilities

### Modified Capabilities

- `tide-acp-pack-context`：ADDED 平台义务 MCP（知库 + 永忆）作为 ACP 会话固有行的要求。
