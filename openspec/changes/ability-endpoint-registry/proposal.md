# ability-endpoint-registry — 多机会话按注册表调用跑在别的机器上的 ability

## 为什么

平台 ability（永忆 `fd-memory`、知库 `library`）跑在 Mac 上；Windows 的 ACP work 节点（`win-xinru3` 等）
启动的会话此前调不到它们：

- 义务装配把两个名字写死在本机 —— 永忆=`http://127.0.0.1:49375`，知库=本机 stdio 脚本；别的机器上没有这些进程/脚本。
- 没有 pack 的 harness 卡（plain / capability-set）根本不挂平台义务 MCP 行。
- 工作节点的车道名 `doubao-acp` 不在传输表里 → 即使有行也判 `unknown-harness` 拒发。

真机卡 `ability-endpoint-registry-win-xinru3-20261231` 上，模型只能拿到
`Tool "memory_read_page" was not found or is not available` / `Tool "list_library" …`。

## 做什么

1. `ability-endpoints.mjs`：部署层注册表 `ability-endpoints/1`。把逻辑名 `registryName` 映射为真实
   端点（URL + 认证头），来源优先级 env `FACET_ABILITY_ENDPOINTS` → env `FACET_ABILITY_ENDPOINTS_FILE`
   → `<FACET_ROOT|~/.facet>/ability-endpoints.json`。坏注册表返回 `ok:false` 不猜端点。
2. `platformMcpObligationRows`：注册表里有条目就走注册表（http 行），没有就逐字节回落旧的本机
   凭据路径；返回值附无密审计摘要 `endpointRegistry`。
3. `work-session.mjs`：没有 pack 上下文的 work 会话也合并平台义务 MCP 行（`buildPlatformObligationsPlan`），
   与 pack/capability 计划经 `mergeWorkMcpPlans` 合成同一个 `session/new.mcpServers`
   （`FACET_WORK_PLATFORM_OBLIGATIONS=0` 可关；cdp 桥不承载 MCP → none）。
4. `acp-mcp-rows.mjs`：车道名 `doubao-acp`/`claude-acp`/`codex-acp` 归一（`doubao-cdp` 故意不映射）；
   doubao 的 http 行经 `http-mcp-stdio-bridge.mjs` 桥成 stdio 行，claude/codex 原样 http。
5. `stdio-mcp-env.mjs`：win32 上 doubao stdio 行的 env 必须带白名单基础系统变量（SystemRoot/PATH…）。
   2026-12-31 真机定位：doubao 2.41.1 Windows 的 MCP helper 用行 env 原样当子进程环境块，
   `env: []` → node.exe 起不来 → 全部行 `HELPER_UNAVAILABLE`、`session/new -32603`；
   补上基础变量后 `session/new` 成功、模型拿到 `mcp__acp_…__memory_read_page` 并调用成功。

## 不做什么

- 不建中心化服务发现/注册中心：注册表是每台节点一份的本机文件（部署物），网关由运维铺（本机 tailnet 网关）。
- 不把令牌写进仓/写进日志/写进审计字段：节点上的 `ability-endpoints.json` 持有 Authorization 头，审计只出名字与来源。
- 不改 claude/codex 的 http 行形状；非 Windows 的 stdio 行保持 `env: []` 字节等价。
