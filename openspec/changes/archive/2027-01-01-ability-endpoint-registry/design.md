# design — ability-endpoint-registry

## 定义层 vs 部署层

- 定义层（ability/1 manifest）只写逻辑名：`mcpServers: [{registryName:"fd-memory"}]`、`library`……
  它不说「这个能力装在哪台机器上」。
- 部署层 = `ability-endpoints/1` 注册表：每台执行节点一份
  `~/.facet/ability-endpoints.json`，把逻辑名映射成 `{url, headers}`；会话启动时由
  `resolvePlatformObligations → platformMcpObligationRows` 读它，把逻辑名解析成 `session/new` 的 MCP 行。
- 测试性注入：`FACET_ABILITY_ENDPOINTS`（内联 JSON）/ `FACET_ABILITY_ENDPOINTS_FILE`（路径）。

## 单一来源 / 单一线上边界

- 义务解析只有 `resolvePlatformObligations`（+ 纯函数 `platformMcpObligationRows`）一处。
- harness→wire 行的转换只有 `mcpRowsForHarness` 一处：http harness（claude/acp/codex）原样；
  doubao（stdio）把 http 行经 `http-mcp-stdio-bridge.mjs` 桥成 stdio 行；车道名归一同在这张表里。
- work 会话的 MCP 计划 = `mergeWorkMcpPlans(packMcpPlan?, abilityPlan?, platformObligationPlan?)`，
  所有行在 `openWorkHarnessSession` 最后一次去重后交给 `openAcpSession({mcpServers})`。
  有 pack 的会话义务行已在 packMcpPlan 里；plain/capset 卡由 platformObligationPlan 补，不重复。

## Windows 基础 env（2026-12-31 真机）

| 观察 | 证据 |
| --- | --- |
| `acp serve` 收到带 stdio 行的 `session/new` 立刻 -32603 `MCP server startup failed` / `HELPER_UNAVAILABLE` | xinru3 探针 `acp_probe.mjs` |
| native 日志：`stage=MCP_INITIALIZE category=MCP_PROTOCOL program=node.exe`，"discover and legacy initialize both failed" | `doubao-20261231.log` MCP_DIAGNOSTIC |
| 探针脚本（log 落盘）在 env:[] 下从未被执行（无 START） | probe_srv.mjs |
| 同一条行 env 显式带 SystemRoot/PATH/TEMP/… 后：helper 拉起 node、`server/discover` 到达、桥/探针应答 | acp_probe4/5 |
| Mac 同版本 2.41.1：env:[] 也能起（helper 只补 `__CF_USER_TEXT_ENCODING`），同一 bridge 行 session/new 成功 | acp_probe_mac_bridge.mjs |

结论：Windows 上空环境块让 node 起不来；修在唯一的 harness 线上边界：`mcpRowsForHarness` 的 stdio 分支
按调用方注入的 `stdioEnv` 合并（`stdioBaseEnv({env, platform})` 只读白名单 12 个名字，非 win32 为 []）。
行自身的 env 优先，基础 env 只补缺失名。

## 安全

- 节点注册表文件（432 bytes）里是 Bearer 头；不进仓、不进日志；审计字段 `endpointRegistry` 只含
  `{ok, source, path, names, invalid}`。
- stdio 基础 env 白名单不含任何 token/secret 名（有测试断言 secrets 不漏）。
- 端点 URL 仅接受 http/https；坏条目进 `invalid`，不猜。
