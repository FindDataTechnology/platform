# tide-acp-pack-context — spec delta (add-acp-obligation-mcp)

## ADDED Requirements

### Requirement: 平台义务 MCP（知库 + 永忆）是 ACP 会话的固有行

平台 SHALL 在**任何带岗位令牌**的 ACP 会话（`facet chat --harness claude|acp|codex|doubao`，无论是否绑定岗位包）的 `session/new.mcpServers` 里附加两条固有行，与岗位包声明无关：

- `fd-memory`（永忆）：`{type:"http", name:"fd-memory", url:<FACET_MEMORY_MCP_URL | YONGYI_URL | http://127.0.0.1:49375/mcp>, headers:[{name:"Authorization", value:"Bearer <岗位令牌>"}]}`；令牌按 `YONGYI_TOKEN_<HARNESS>` → `FACET_MEMORY_TOKEN` → `YONGYI_TOKEN_CLAUDE_CODE` → `YONGYI_TOKEN` 取第一个非空；stdio-only harness（doubao）由既有 supergateway 桥转换。
- `library`（知库）：原生 `{type:"stdio", name:"library", command:<node 绝对路径>, args:[<platform>/server/library-mcp.js], env:[{name,value}…]}`，env 只透传 `PLATFORM_DATA_DIR` 与 `LIBRARY_*` 白名单；脚本定位失败 SHALL 跳过并在日志记 `library-script-not-found`，MUST NOT 猜路径。

门与诚实性：

- 无岗位令牌 / `FACET_MCP_OBLIGATIONS=0` → 义务行 MUST NOT 出现（与无此能力的输出字节等价）；`unresolved` 分母仍只算岗位包声明。
- banner / system prompt / `session/new` 三者读同一份 plan：prompt 的「平台固有 MCP」段只列真的进了 rows 的名字与工具名。
- 不承载 `session/new.mcpServers` 的通道（`doubao-cdp` 桥）MUST NOT 声称义务已挂载，SHALL 明说未挂载。
- ACP agent 因 MCP 服务器起不来拒绝 `session/new` 时，SHALL 在开会话前以 `ACP_MCP_START_FAILED` 报出 agent 名、行名、原因与出路，MUST NOT 静默降级开无 MCP 会话。

#### Scenario: 带岗位令牌的 doubao/claude/codex 会话拿到两条义务行
- **WHEN** tide worker 子进程带 `YONGYI_TOKEN_CLAUDE_CODE` 跑 `facet chat --harness <h> --pack …`
- **THEN** `session/new.mcpServers` 除包行外含 `fd-memory`（Bearer=令牌）与 `library`（stdio，node + server/library-mcp.js，env 带 PLATFORM_DATA_DIR）；system prompt 含「平台固有 MCP」段

#### Scenario: 无令牌或显式关闸（负向对照）
- **WHEN** 进程没有岗位令牌，或 `FACET_MCP_OBLIGATIONS=0`
- **THEN** `session/new.mcpServers` 与改动前逐字节相同，prompt 无「平台固有 MCP」段

#### Scenario: codex 车道不再 unknown
- **WHEN** `--harness codex-acp` 且有义务行
- **THEN** `harnessMcpTransport("codex")==="http"`，行原样进入 `session/new`
