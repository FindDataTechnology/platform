# tide-acp-pack-context Specification

## Purpose
tide 经 ACP 派发任务时，把任务所属 pack 的 persona（systemPrompt 追加）与 MCP 连接（session/new mcpServers）接到 worker 会话；技能按 serving 同一物化纪律落地。让派出去的 agent 知道自己是谁、有哪些技能、能连哪些 MCP，而不是裸 harness。

## Requirements

### Requirement: 派发 worker 携带所属 pack 的 persona 与 MCP

当 tide（`--runner acp` 或 `--runner facet`）派发一个绑定了 pack 的任务时，系统 SHALL 把该 pack 的 persona/技能提示作为 ACP `session/new` 的 `_meta.systemPrompt.append` 注入，并把该 pack 声明的 MCP 服务器作为 `session/new` 的 `mcpServers` 接入；未绑定 pack 的任务不注入（与既有裸派发一致）。接入形态 SHALL 按目标 harness 的传输能力选择：http-capable harness（`claude`/`acp`）发 `type:"http"` 行；只接受 stdio 的 harness（`doubao`）SHALL 把 `acpPackMcpServers` 的**同一批已拼装行**改写成 `type:"stdio"` 行（经 supergateway 转接）而不是丢弃，MUST NOT 另写第二份端点解析。当且仅当确有需要桥接的行而桥不可用时，系统 SHALL 在 `session/new` 前失败并点名原因；声明了但无可解析端点（缺 endpoint 或 `builtin-local`）的条目 SHALL 被跳过并在 banner/prompt 如实说明，MUST NOT 因此拒绝开会话，MUST NOT 猜 URL；令牌缺失 MUST NOT 成为失败条件（沿用既有"401 如实暴露"）。MUST NOT 让 worker 在"prompt 声称已接入、工具面却缺席"的状态下开跑。

#### Scenario: 绑定 pack 的任务带上 persona 和 MCP
- **WHEN** 派发一个 `packId` 指向某 pack、该 pack 声明了 persona 与两个 MCP 的任务
- **THEN** worker 会话的 `session/new` 携带 persona 的 `systemPrompt.append` 与那两个 MCP 的 `mcpServers` 行；worker 能用这些 MCP 工具

#### Scenario: 未绑定 pack 不注入
- **WHEN** 派发的任务没有 `packId`
- **THEN** spawnSpec 不带 `acpSystemPrompt`/`acpMcpServers`，会话按裸 harness 起（与今日一致，零回归）

#### Scenario: stdio-only harness 经 stdio 桥拿到同一批 MCP
- **WHEN** `--harness doubao` 的 pack 声明了两个带解析端点的 MCP，且宿主有可执行的 `npx`
- **THEN** `session/new` 的 `mcpServers` 含两条 `type:"stdio"` 行；每条 `name` 与 `url` 与 `acpPackMcpServers` 对同一批声明产出的 http 行**逐条相同**，`command` 是绝对路径、`args` 经 `supergateway --streamableHttp <同一 url>` 转接；worker 能调用这两个 MCP 的 allowTools

#### Scenario: 桥不可用时开跑前失败（负向对照）
- **WHEN** `--harness doubao` 的 pack 声明了至少一个可解析端点的 MCP，但宿主没有可用的 `npx`/supergateway
- **THEN** 会话 MUST NOT 以"无 MCP"静默开跑；系统 SHALL 在 `session/new` 前报出 `ACP_STDIO_MCP_UNAVAILABLE` 与建议（改用 `--harness claude` 或安装桥），且 MUST NOT 在 prompt 或 banner 里声称 MCP 已接入

#### Scenario: 端点不可解析不硬失败、如实说未接入（负向对照）
- **WHEN** `--harness doubao` 的 pack 只声明了没有 resolvedEndpoint 或 `builtin-local` 的 MCP（`acpPackMcpServers` 产出 0 行）
- **THEN** 会话照常开出（`session/new` 的 `mcpServers` 为空）；banner 与 system prompt SHALL 说明"声明了 N 个但无可解析端点、已跳过"，MUST NOT 猜 URL、MUST NOT 声称已接入、MUST NOT 以 `ACP_STDIO_MCP_UNAVAILABLE` 失败

### Requirement: 复用同一物化与拼装、令牌不进 pack

系统 SHALL 复用 serving 路径的 `acpMcpServers` 拼装与技能物化，不写第二份；MCP 的 Authorization 令牌 SHALL 来自 runner 的 registry 凭据，MUST NOT 落进 pack manifest、源码或 prompt 文本。

#### Scenario: MCP 令牌走 registry 凭据
- **WHEN** 一个 pack 声明的 MCP 被接入 worker 会话
- **THEN** 该 MCP 行的 Authorization 头来自 runner registry 凭据，pack manifest 内不含任何令牌

#### Scenario: MCP 不可达如实暴露
- **WHEN** pack 声明了 MCP 但令牌缺或服务不可达
- **THEN** worker 起得来，prompt 如实标注该 MCP 可能不可用，不假装工具可用、不伪造结果

### Requirement: facet chat 的 ACP 会话真注入已物化的上下文

`facet chat --harness acp --pack` SHALL 把已物化到磁盘的 system prompt 与 pack 声明的 MCP 作为 ACP 会话的注入（`systemPrompt.append` + `mcpServers`），而不是只落盘不接入；pack 声明 MCP 时不得再给出"本次本地会话未接入 MCP"的提示。该注入 SHALL 按 harness 的传输能力选择 http 行或 stdio 桥行；banner 与 system prompt 的接线陈述 MUST 与实际发送的 `mcpServers` 行一致。`{mode,rows}` 计划 SHALL 在 banner 打印与 `session/new` 之前一次性算出，两者 MUST 读同一份计划，MUST NOT 各自推断。

#### Scenario: chat 带 pack 真接到 MCP
- **WHEN** 用户 `facet chat --harness acp --pack <ref>` 且该 pack 声明了 MCP
- **THEN** ACP 会话的 `session/new` 携带该 pack 的 persona 追加与 MCP 行，session 内可使用这些 MCP 工具

#### Scenario: banner 不再把 ACP 的缺席说成 dsh 的缺席
- **WHEN** `facet chat --harness doubao --pack <ref>` 且 pack 声明了 MCP，stdio 桥可用
- **THEN** banner SHALL 说明 MCP 已按 stdio 桥接入（不是"内建 dsh profile 无 MCP 行"），system prompt SHALL 与 `session/new` 的实际行一致

#### Scenario: 无可用端点时会话仍起、陈述如实（负向对照）
- **WHEN** `facet chat --harness doubao --pack <ref>` 且声明的 MCP 全部不可解析（0 行）
- **THEN** ACP 会话照常开出；banner 与 system prompt 写"未接入：声明的 MCP 无可用端点"，MUST NOT 出现"会真接入"字样，MUST NOT 出现 dsh 的原因文案

### Requirement: harness → MCP 传输选择是可判红的纯函数

`facet/cli/acp-mcp-rows.mjs` SHALL 提供纯函数 `mcpRowsForHarness({harness, rows, bridge, declared})`，把 `acpPackMcpServers` 已拼装的 http 行映射为 `{mode:"http"|"stdio"|"none"|"unavailable", rows, unresolved, reason}`。它 MUST NOT 读原始 server 声明或自行解析端点（现场规格「复用同一拼装、不写第二份」），MUST NOT 做文件/网络/进程 IO 或读环境变量（桥的可用性与绝对路径由调用方注入），可被 `node --test` 零副作用覆盖。各 mode 的行形状与失败边界由下列 Scenario 钉死。

#### Scenario: http harness 的 rows 与同一拼装逐字节一致（负向对照）
- **WHEN** harness=`claude`，rows 取 `acpPackMcpServers` 对两个带 resolvedEndpoint 的 server 与 key=`wgk-x` 的输出
- **THEN** 返回 `mode:"http"` 且 rows 与输入深度相等（`type:"http"`、`headers` 为 `Authorization: Bearer wgk-x`），MUST NOT 出现 `type:"stdio"` 或 `command`/`args` 字段

#### Scenario: stdio 行指向同一端点与同一令牌
- **WHEN** harness=`doubao`，rows 含 `{name:"legal", url:"https://mcp.example/x", headers:[{name:"Authorization",value:"Bearer wgk-x"}]}`，bridge 可用且 command 为绝对路径
- **THEN** 返回 `mode:"stdio"` 与一条 `type:"stdio"` 行：`name` 相同，`args` 含 `--streamableHttp`、`https://mcp.example/x`、`--oauth2Bearer`、`wgk-x`，`command` 为注入的绝对路径

#### Scenario: 令牌缺失不硬失败（负向对照）
- **WHEN** harness=`doubao`，rows 的 `headers` 为 `[]`（key 缺失，沿用"agent 看到 server、401 如实暴露"），bridge 可用
- **THEN** 返回 `mode:"stdio"`，行内 MUST NOT 出现 `--oauth2Bearer`，MUST NOT 返回 `unavailable`

#### Scenario: 桥不可用 → unavailable（负向对照）
- **WHEN** harness=`doubao`，rows 非空，bridge 为 `{available:false}`
- **THEN** 返回 `mode:"unavailable"`、`reason:"no-bridge-command"`、`rows:[]`

#### Scenario: 桥命令非绝对路径不降级裸 npx（负向对照）
- **WHEN** harness=`doubao`，rows 非空，bridge 为 `{available:true, command:"npx"}`
- **THEN** 返回 `mode:"unavailable"`、`reason:"bridge-not-absolute"`；MUST NOT 把裸 `npx` 写进 `command`（ACP SDK 的 `zAbsolutePath` 会拒）

#### Scenario: 未知 harness 不猜传输、不静默丢行（负向对照）
- **WHEN** harness 不在 transport 表（既非 `claude`/`acp` 也非 `doubao`），rows 非空
- **THEN** 返回 `mode:"unavailable"`、`reason:"unknown-harness"`；MUST NOT 把未改写的 http 行当默认发出（不猜它接受哪种传输）

#### Scenario: 零行不产生 row、不抛错
- **WHEN** rows 为 `[]`，declared 为 `0` 或未传
- **THEN** 返回 `mode:"none"`、`rows:[]`、`unresolved:0`、不抛错

#### Scenario: 全部不可解析 → none 且点明未接入原因
- **WHEN** rows 为 `[]`，declared=2（两个 server 均因缺 endpoint / `builtin-local` 被 `acpPackMcpServers` 跳过）
- **THEN** 返回 `mode:"none"`、`reason:"no-endpoints"`、`unresolved:2`；MUST NOT 猜出任何 URL 或命令

### Requirement: 平台义务 MCP（知库 + 永忆）是 ACP 会话的固有行

平台 SHALL 在**任何 ACP 会话**（`facet chat --harness claude|acp|codex|doubao`、`facet work`，无论是否绑定岗位包）的 `session/new.mcpServers` 里默认附加两条固有行，与岗位包声明无关；首次使用 SHALL 先通知用户再默认启用，用户可主动取消（`facet connect --platform off` 或 `FACET_MCP_OBLIGATIONS=0`）：

- `fd-memory`（永忆）：`{type:"http", name:"fd-memory", url:<FACET_MEMORY_MCP_URL | YONGYI_URL | ~/.yongyi 绑定 url | http://127.0.0.1:49375/mcp>, headers:[{name:"Authorization", value:"Bearer <令牌>"}]}`；令牌先按 `YONGYI_TOKEN_<HARNESS>` → `FACET_MEMORY_TOKEN` → `YONGYI_TOKEN_CLAUDE_CODE` → `YONGYI_TOKEN` 取第一个非空；env 无令牌时从 `~/.yongyi/credentials.json` 取本机绑定（`claude`/`acp`/`doubao`/`codex` 无专属绑定时回落 `claude-code`；recipe 形 `coze`/`dify`/`mcp` 绑定不作为默认身份）；stdio-only harness（doubao）由既有 supergateway 桥转换。
- `library`（知库）：原生 `{type:"stdio", name:"library", command:<node 绝对路径>, args:[<platform>/server/library-mcp.js], env:[{name,value}…]}`，env 只透传 `PLATFORM_DATA_DIR` 与 `LIBRARY_*` 白名单；脚本定位失败 SHALL 跳过并在日志记 `library-script-not-found`，MUST NOT 猜路径。

同意与门（诚实性）：

- 首次使用（`~/.facet/platform-connections.json` 未记录决定）SHALL 打印一次平台默认连接通知并落 `accepted`；用户运行 `facet connect --platform off` SHALL 落 `declined`，之后义务行 MUST NOT 出现并如实显示「未挂载（已取消平台默认连接）」；`FACET_MCP_OBLIGATIONS=0` 保持最高优先级的显式关闸。`facet connect --platform status` SHALL 展示状态、凭据来源（不打印令牌）与知库脚本位置；`--platform on` 可重新启用。
- 无任何凭据（env 无令牌且本机 yongyi 绑定不可用）/ 用户取消 / `FACET_MCP_OBLIGATIONS=0` → 义务行 MUST NOT 出现；无凭据时首次通知 SHALL 点名缺口与 `yongyi connect` 下一步，不得假装已连接；`unresolved` 分母仍只算岗位包声明。
- banner / system prompt / `session/new` 三者读同一份 plan：prompt 的「平台固有 MCP」段只列真的进了 rows 的名字与工具名。
- 不承载 `session/new.mcpServers` 的通道（`doubao-cdp` 桥）MUST NOT 声称义务已挂载，SHALL 明说未挂载；首次通知仍覆盖该入口并如实说明 CDP 桥不承载。
- ACP agent 因 MCP 服务器起不来拒绝 `session/new` 时，SHALL 在开会话前以 `ACP_MCP_START_FAILED` 报出 agent 名、行名、原因与出路，MUST NOT 静默降级开无 MCP 会话。

#### Scenario: 带岗位令牌的 doubao/claude/codex 会话拿到两条义务行
- **WHEN** tide worker 子进程带 `YONGYI_TOKEN_CLAUDE_CODE` 跑 `facet chat --harness <h> --pack …`
- **THEN** `session/new.mcpServers` 除包行外含 `fd-memory`（Bearer=令牌）与 `library`（stdio，node + server/library-mcp.js，env 带 PLATFORM_DATA_DIR）；system prompt 含「平台固有 MCP」段

#### Scenario: 无 env 令牌但有本机 yongyi 绑定，默认连接并通知
- **WHEN** 进程没有岗位令牌，但 `~/.yongyi/credentials.json` 有 `claude-code` 绑定，首次跑 `facet chat --harness acp --pack …`
- **THEN** `session/new.mcpServers` 含 `fd-memory`（Bearer=本机绑定令牌）与 `library`；stdout 出现首次使用通知与 `facet connect --platform off` 取消提示；状态文件落 `decision:"accepted"` 且不含令牌

#### Scenario: 用户取消或显式关闸（负向对照）
- **WHEN** 状态文件为 `decision:"declined"`，或 `FACET_MCP_OBLIGATIONS=0`
- **THEN** `session/new.mcpServers` 不含 `fd-memory` 与 `library`、prompt 无「平台固有 MCP」段；declined 时 stdout 显示「未挂载（已取消平台默认连接）」，env 关闸保持安静

#### Scenario: codex 车道不再 unknown
- **WHEN** `--harness codex-acp` 且有义务行
- **THEN** `harnessMcpTransport("codex")==="http"`，行原样进入 `session/new`
