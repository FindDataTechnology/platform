# Proposal

## Why

`runtime-profile-tiers-and-subagents` 交付了 core/all MCP 启动集过滤：`mcpStartup: core` 的档位在离线补丁里只保留核心集，`all` 档逐字节等价现状。它**没有**交付「core 就绪后再把其余 deferred server 补挂进运行中的子代理」——这条后挂载分段从该 change 的计分范围移出（原 4.3b），由本 proposal 承接。

现状两条路径的差距：

- **cell 路径已有 deferred 轮**：`dsh-profile.js:1153` `applyMcpStartupBudget(entries, { deferredTier })` 把 deferred 写面移出 4s 就绪预算；`dsh-profile.js:2427` 起 `deferredTier: true` 那次写重写共享 patch（热替换路径下「就绪后再写」）；就绪后 `writeMcpPatch({..., deferredTier:true})`，打 `deferred N server(s) written and child restarted` 日志，并在 restart 之后重读 registry，作为 deferred server 到底有没有进 model roster 的唯一证据。
- **runner/compose 路径只在 spawn 前写一次**：`agent-runner/compose.js:247-252` 在物化时一次性写出 `mcp.patch.yml`；`manager.js` 仅在 spawn 时传入 `patchPaths`，没有「就绪后二次改写 + 重启/热替换 + 重读 registry」的生命周期。因此 core 档在 runner 路径上被过滤掉的非核心 server，**在该子代理整个生命周期内都不会挂载**。
- **开关耦合**：现有 deferred 轮挂在 `MCP_STARTUP_TIERING` / `PLATFORM_MCP_HOTSWAP` 闸门后（`dsh-profile.js:1105` `mcpTieringEnabled`）。runtime-profile 自己要能独立打开这条轴，不能依赖一个旧的环境变量总闸。

不补上这条通道，core 档的「先快就绪、后补能力」只在 cell 一侧成立；runner 一侧的 core 档是「裁掉就再也回不来」。

## What Changes

- 复用既有 deferred 轮，不新造挂载机制：core 档首写核心集 → 就绪后走 `deferredTier: true` 全量写 → 需要时重启/热替换子代理 → 重读 registry 确认 deferred server 进入 roster。
- 把这条后挂载生命周期补到 runner/compose 路径：物化只决定首写集；就绪后的二次改写由运行时生命周期驱动，`patchPaths` 之外增加一个 deferred 交付阶段。
- runtime-profile 的 `mcpStartup: core` 轴独立启用 deferred 交付，不把 `MCP_STARTUP_TIERING` 作为前置条件；`all` 档仍保持现状一次性全量写、逐字节等价。
- 证据口径：真机上 core 档就绪后，日志出现 deferred 行，重读 registry 的 roster 计数 = 核心集 + deferred 集；缺一则不算交付。

## Non-goals

- 不重新定义核心集（core 名称仍来自部署配置 `mcpStartupCore` / `MCP_STARTUP_CORE_NAMES`）。
- 不改变子代理槽位、工具面、组合层缩减（那是 runtime-profile change 的范围）。
- 不在本 proposal 内改 MCP 传输协议、不引入常驻 sidecar 预拉取。
- deferred 轮在无热替换能力的 harness 上的降级策略，沿用既有「一次性全量写」行为，不为它新增第二套生效分支。

## Capabilities

### New Capabilities

- `deferred-mcp-mount`: core 就绪后 deferred server 的补挂交付通道——首写核心集、就绪后全量写、重启/热替换、重读 registry 对账，以及 runner/compose 路径上对应的生命周期。

## Impact

- `agent-runner/compose.js` / `manager.js`（物化首写集与就绪后 deferred 交付阶段的分界）
- `dsh-profile.js`（`deferredTier` 写面与预算复用；runtime-profile 轴独立开闸）
- 就绪后 registry 重读与 roster 对账证据（复用 cell 路径既有接缝）
- 无新依赖；不改 dsh-matrix 钉版；不新增 k8s 清单
