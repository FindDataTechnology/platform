---
name: facet-core
description: 不打开 Facet 看板也能用核心：在任意 harness 里通过 facet core CLI 或 facet-core MCP 查状态、主理人值守/升级、work 卡、msg 收发/确认/结案、goal、narrative、attention、记忆检索、packs、tide status。当用户问 Facet 核心功能、主理人值守台、任务卡、消息、目标、叙事、审批或看板之外的读写时使用。
allowed-tools: Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.4.0"
---

# 不打开看板用 Facet Core（facet-core）

用户经常**不打开 Facet 看板**，而是在 Claude Code / Doubao / Codex 等 harness 里直接干活。Facet Core 把这些能力做成两套等价入口，读写的都是同一个核心（同一本账、同一个 PG/SQLite、同一套消息与目标）：

- **MCP 工具档**：harness 已接 `facet-core` 本地 stdio MCP，工具名 `facet_core_*`（豆包 ACP 由 `facet chat` / `facet work` 自动注入 `session/new`）；
- **Bash CLI 档**：任意能跑命令的 harness 都能用 `facet core call <tool> --args '<json>'`（未挂到 MCP 工具时走这条，返回同一信封）。

两档返回同一个信封：`{schema:"facet-core-tool-result/1", ok, tool, data|error}`。

## 第一站：先体检

```bash
facet doctor          # 只读：node / harness / provider / 两把键 / tide 台账 / 配置落点
```

然后做 Core 自检：

- MCP 档：直接调用 `facet_core_status`；
- Bash 档：`facet core status`（等价于 `facet core call facet_core_status --args '{}'`）。

读到 `ok:true` 且 `data.tools[]` 非空，说明 Core 已接好。`facet core status` 报未知子命令时，说明当前 CLI 还是旧版：走与你问题对应的原始命令族（`facet work` / `facet msg` / `facet goal` / `facet narrative` / `facet attention`，以及 `facet tide status --json`），并提示用户升级或重跑 `facet connect`。

**看板不是前置条件**：不要先让用户打开 web 控制台；能通过 Core 读写的就在这里完成。

## 工具清单（19 个）

| 场景 | 工具 | 读/写 |
|---|---|---|
| 自检 | `facet_core_status` | 读 |
| 主理人值守台 | `facet_core_steward_overview`（`recentLimit` 1-50） | 读 |
| 已装 pack | `facet_core_packs_list`、`facet_core_pack_show` | 读 |
| work 调度卡 | `facet_core_work_list`、`facet_core_work_show`、`facet_core_work_ledger` | 读 |
| Agent 消息 | `facet_core_msg_inbox`、`facet_core_msg_list`、`facet_core_msg_send`、`facet_core_msg_ack`、`facet_core_msg_resolve` | 读写 |
| Goal Loop | `facet_core_goal_list`、`facet_core_goal_show`、`facet_core_goal_status` | 读 |
| Tide 进度 | `facet_core_tide_status`（可带 `--all` / `{"all":true}`） | 读 |
| 持续工作叙事 | `facet_core_narrative_list` | 读 |
| 待拍板/审批队列 | `facet_core_attention_list` | 读 |
| 协作记忆 | `facet_core_memory_search`（`query` 必填） | 读 |

先跑 `facet core tools` 看机器可读 schema（每个工具的 inputSchema、annotations）。写操作只有 `msg_send` / `msg_ack` / `msg_resolve`；`work run-now` 这类长任务没放进 Core（会阻塞 MCP），需要时用独立终端 `facet work run-now <id>`。

## Bash 档怎么调

先确认命令可用：`command -v facet`。某些 harness（例如豆包 Bash 沙箱）的 PATH 不含 `/opt/homebrew/bin` 或 `~/.facet/bin`；此时优先用 `/opt/homebrew/bin/facet` 或 `~/.facet/bin/facet-runtime`，也可把其所在目录临时加到 `PATH`。只要其中一个能执行 `core status`，就在当前 harness 继续，不要因为裸 `facet` 未命中 PATH 就退回「打开看板」。

```bash
facet core status
facet core tools
facet core call facet_core_steward_overview --args '{"recentLimit":5}'
facet core call facet_core_work_list --args '{}'
facet core call facet_core_work_show --args '{"id":"steward-tide-watch"}'
facet core call facet_core_msg_list --args '{"state":"open","limit":20}'
facet core call facet_core_msg_send --args '{"from":"agent:my-agent","to":"role:tide-steward","form":"request","title":"请确认 X","body":"证据：…","priority":"normal"}'
facet core call facet_core_msg_ack --args '{"id":"amsg_xxx","by":"agent:my-agent"}'
facet core call facet_core_msg_resolve --args '{"id":"amsg_xxx","by":"agent:my-agent","note":"已处理"}'
facet core call facet_core_goal_list --args '{}'
facet core call facet_core_narrative_list --args '{"limit":10}'
facet core call facet_core_attention_list --args '{"status":"pending","limit":20}'
facet core call facet_core_memory_search --args '{"query":"部署约定","limit":5}'
facet core call facet_core_tide_status --args '{"all":false}'
```

- 长 JSON / 含引号内容用 `--args-file <path>`，不要把参数拼进 shell 字符串；`--args` 必须是 JSON 对象。
- 工具失败时信封是 `ok:false` + `error.code/message`，按它排障，不要把失败说成成功。
- 环境变量接线（工作台账/消息 PG）若没进 harness，可在命令前显式带上 `FACET_WORK_STORE_URL` / `FACET_WORK_SPACE` / PG 变量；`facet core install` 写入时会快照 allowlist 内的 `FACET_*` / `PLATFORM_*` / `TIDE_*` 变量。

## 接入当前 harness

```bash
facet connect --target <harness>                 # 铸键 + 装指南 + 自动写 facet-core（支持的目标）
facet install <packRef> --target <harness>       # 装 pack 时也会自动写 facet-core MCP
facet core install --target claude-code --project <dir>   # 只补 facet-core MCP（项目级）
```

- 支持本地 MCP 配置写入的 target：`claude-code`、`cursor`、`gemini-cli`、`qwen`、`codex`。
- `--no-core` 可在 `connect` / `install` 跳过写入；`facet core install` 输出 `{schema:"facet-core-install/1", ok, target, file, scope, entryName:"facet-core", transport:"stdio", envKeys[]}`。
- Claude Code 项目级条目落在 `<project>/.mcp.json`；用户级落 `~/.claude.json`。写完后需要新开/重启该 harness 会话才会加载 MCP。
- 豆包 ACP 由 `facet chat` / `facet work` 会话自动把 `facet-core` stdio MCP 行写进 `session/new`；如果当前会话里没看到 `facet_core_*` 工具（例如不在 facet 会话中或 MCP helper 不可用），直接用 Bash 档 `facet core call ...`；pack 技能与岗位 prompt 也按 CLI 降级工作。
- `facet core mcp` 启动的是本地 stdio MCP 服务（不连看板、不依赖 broker、不需要 wgk 调用键）；看板只是同一核心的投影。

## 典型问题怎么答

- **「去看看主理人值守台 / 升级」**：优先 `facet_core_steward_overview`；若 `data.escalations.live.ok === false`，明确说「消息库未接通（PG 环境未加载）」，不要谎报 0 条升级；给出需补的 env 或让用户检查 MCP 的 `envKeys`。
- **「Tide 现在跑到哪了」**：`facet_core_tide_status` 的 JSON 可能很大（数十万字节），只摘要 `waves` 数、活跃波次、`queueHealth` 和失败项，不要整段倾倒。
- **「给某个角色/agent 发消息」**：`msg_send` 后必须用 `msg_list`/`msg_inbox` 读回确认，再报告消息 id 和状态。
- **「work 卡状态」**：`work_list` 返回里看 `backend`（`postgres` 才是共享台账，`sqlite` 是本地默认）；`work_show` 看 `paused`、`nextRun/nextAt`、`lastRunState`、`runs`。
- **写入类工具**（`msg_send` / `msg_ack` / `msg_resolve`）是共享状态变更：只在用户明确要做时调用，并报告返回的 id/状态。

## Input

- **参数缺省**：未提供工具名或参数时，先跑 `facet core status` 看可用工具与存储接线；`--args` 省略按 `{}`，长 JSON 或含引号内容用 `--args-file <path>`；`recentLimit` 未提供时用工具默认值，用户明确要多少才带。
- **歧义**：用户只说「看看核心/看看情况」没点名工具，或同时有多个候选（多张 work 卡、多个会话/目标）时，先用只读列表缩小范围并询问用户澄清，不猜；读不到 MCP 工具列表时先确认 harness 能否跑 Bash，再选 MCP 或 CLI 档。

## Handle states

- **If `facet core status` 返回 `ok:false` 或报未知子命令**：当前 CLI/接线不可用，退回对应原始命令族（`facet work` / `facet msg` / `facet goal` / `facet narrative`）并提示升级或重跑 `facet connect`；不要要求用户打开看板。
- **If 没有 `facet_core_*` MCP 工具**：走 Bash 档 `facet core call <tool> --args '<json>'`，返回值仍按同一信封解析。
- **If 写入工具返回 `ok:false`**：按 `error.code` / `error.message` 排障，并调用 `facet core call facet_core_msg_list --args '{}'` 核对共享状态，不把失败报成成功。

## Entry types

- **模糊进入**：用户只说「在 harness 里看看 Facet / 主理人在干嘛」没点名工具——先跑 `facet core status`，再挑最贴近的只读工具（`facet_core_steward_overview` / `facet_core_tide_status` / `facet_core_work_list`）给摘要。
- **明确点名**：用户点名 `facet_core_*` 工具或 `facet core call ...`——直接按对应工具调用，并按 Output 报告关键字段。

## Output

- 报告用信封里的 `ok` 与现实字段：自检给「MCP/CLI 档位 + 存储接线 + tool 数」；值守给「最新轮时间/状态、最近报告数、open 升级数与标题、30 分钟卡状态」；列表只摘关键行与数量。
- 失败时报 `error.code` / `error.message` 与下一步命令（`facet core status`、`facet core install --target …`、`facet doctor`），不伪造成功。

## Guardrails

- 不要求用户打开看板才能用核心；不把「看板能看」当「harness 能用」。
- 不把键明文、PG 密码、令牌写进回复或日志；`facet core install` 的响应只报 `envKeys` 名字，不展开值。
- 不绕过 tool 白名单直接拼 shell 参数注入；不要把 `ok:false` 的工具结果包装成成功。
- 不调用未暴露的长任务入口（`work run-now`、`tide dispatch` 等）；这些留给有明确终端上下文的操作。
