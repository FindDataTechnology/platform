# Proposal

## Why

2026-12-08，`onboard-commitment-market-solution` 1.5 的真实平台首试暴露出一个**独立的平台缺陷**：cell 的 `mcp.patch.yml` 有 27 条 MCP insert，`--dump-config` 用同一套 `--profile/--patch` 参数回显 27 条、`fd-commitment-registry` 在列，`mcp-preflight` 对该 server `state:ok / initialize 200`，网关从同 pod 直连 200——但 child 的 tool registry 只有 **11 个 server / 101 个工具**，20 个非 shared 条目（含 `fd-commitment-registry`）一个都没有；chat 里模型只能看见 server 名 `fd-commitment-registry-mcp`，`tool_search` 找不到 `get_commitment`。

这不是单点：第八片新 pod、全新进程，child 世代 0→1→2→3→5 重建了三次、patch 27 条、`[mcp-tier] deferred 20 server(s) written and child restarted (27 total, hot-swap off)` 一路绿灯，注册表每一代都只发布 core 集；同一 pod 上后加的独立 server（`cm-probe`，直连同一网关、无 `credentialRef`）也不出现。失败发生在 **mount 阶段且不写日志**：`dsh-bridge` 只转发 `mcp-client(` 前缀，cordis 插件装载失败的行不带该前缀，所以 18 个 server 的失败原因被整段丢弃。同类现象在另一个 cell（`1da519d4c1c0bf89`）以 `fd-erp-ledger-mcp: server is disconnected` 持续产红。

根因结构：`PLATFORM_MCP_HOTSWAP=0` 时 **tiered startup 的 deferred 一半没有投递通道**——它把非 core 条目写进 patch，指望 HMR 热插；热插关闭后 `mcp-tier` 用“重启 child”代偿，而重启又按 core-only 组合重新进入同一个 boot 路径，于是每一代都只挂 core 集。这个模式在 `MCP_STARTUP_TIERING !== "0"` 里被无条件开启，与 hot-swap 开关无关。

结果：任何“装完就应该有工具”的能力（pack 安装、市场卡片安装、领域方案首试）都可以在**每一层有检查的地方全绿**、却在模型面前没有工具；1.5 因此无法真机验收。

## What Changes

- **声明即交付**：pack 安装结束后，安装响应必须携带 `mcpRoster{declared,registered,missing,repaired,verified}`——从 child 的 tool registry 读回，27 声明 / 11 在册必须读成 `verified:false` 并点名 16 个 missing，而不是 `installed`。
- **缺失可观测**：`dsh-bridge` 转发 child 的 cordis 插件装载/apply/mount 失败行（不只 `mcp-client(` 前缀），任何“声明了但没挂上”的 server 必须在平台日志里带自己的名字出现。
- **缺失自愈**：一次空闲 child 重建 + 有界重读；busy 时推迟到回合边界；重建后仍缺则如实报 `verified:false` 并保留 missing 名单（不再静默成功）。
- **tiering 必须与投递通道同生共死**：`mcpTieringEnabled(env)` 在 `PLATFORM_MCP_HOTSWAP=0` 时返回 false；无热插的部署一次写全量 patch，boot 即加载，不存在“deferred 之后没下文”的分层。

## Capabilities

### New Capabilities

- `mcp-child-tool-registry`: child 的 MCP 工具面必须与 patch 声明一致——声明条目出现在 registry、缺失可观测、缺失可自愈、tiering 只在有热插投递通道时启用。

## Impact

- 运行时组合：`paas/dsh-profile.js`（新增 `mcpTieringEnabled`）、`paas/server.js`（`tieredStartup` 改由该函数决定）、`paas/dsh-bridge.js`（child 诊断行转发）。
- 安装自证：`paas/server/dsh-mcp-delivery.js`（`missingDeclaredServers` / `createMcpRosterVerifier`）、`paas/server.js`（`ctx.dshVerifyMcpRoster` 接线）、`paas/server/routes/packs.js`（install 响应带 `mcpRoster`）。
- 测试：`paas/test/mcp-tier-boot.test.mjs`、`paas/test/mcp-roster-verify.test.mjs`（27 声明 / 11 在册必须红，重建后绿）。
- 依赖：`converge` 复用已提交的 `0c79fe49b`（网关部署 token 兜底），不改变凭据语义。
- 真机验收：`platform-test@findmail.com` / cell `3fdc7b8e8ac03b68`，`GET /api/debug/tool-registry?filter=commitment` 必须出现 6 条 `mcp__fd-commitment-registry__*`，随后 1.5 首试只读种子且账本零写入。
