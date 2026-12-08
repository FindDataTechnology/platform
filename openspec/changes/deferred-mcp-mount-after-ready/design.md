# Design

## 背景与分界

`runtime-profile-tiers-and-subagents` 只交付离线启动集过滤：core 档补丁只含核心集，all 档逐字节等价。「core 就绪后把其余 deferred server 补挂进运行中子代理」不在该 change 计分，由本 change 承接。

## 复用既有 deferred 轮（不新造机制）

- 预算分段：`dsh-profile.js` `applyMcpStartupBudget(entries, { deferredTier })`；deferred 写面移出就绪预算。
- 二次写：`deferredTier: true` 的写重写共享 patch，热替换路径下就绪后再写；就绪后 `writeMcpPatch({..., deferredTier:true})`，打 `deferred N server(s) written and child restarted`。
- 对账：restart/热替换之后重读 registry，deferred server 是否进 model roster 以重读结果为唯一证据。

## runner/compose 路径缺口

`agent-runner/compose.js` 在物化时一次性写出 `mcp.patch.yml`（core 档先经 `filterCoreStartupMcp` 过滤）；`manager.js` 只在 spawn 时传 `patchPaths`，缺一个「就绪后二次改写 → 重启/热替换 → 重读 registry」的生命周期阶段。本 change 的实现重点就是把 cell 路径同语义的交付阶段延伸到该路径，而不是另写一套挂载器。

## 开闸与降级

- runtime-profile 的 `mcpStartup: core` 轴独立启用 deferred 交付，不依赖 `MCP_STARTUP_TIERING` 旧总闸；`PLATFORM_MCP_HOTSWAP` 关闭时沿用既有「一次性全量写」降级。
- harness 不声明后挂载旋钮时，物化 warning 点名并回落一次性全量写，不承诺就绪后补挂。

## 明确不做

- 不改核心集定义；不动子代理槽位/工具面/组合缩减；不预拉常驻 sidecar；不新增生效分支之外的第二套补丁语法。
