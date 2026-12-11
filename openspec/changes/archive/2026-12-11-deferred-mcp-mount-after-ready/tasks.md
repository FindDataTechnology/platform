# Tasks

> 本 proposal 由 `runtime-profile-tiers-and-subagents` 原 4.3b 移出承接：core 就绪后补挂 deferred server 的后挂载分段。1.1–2.3 已在 runner/compose 路径落地（离线件 `node --test test/mcp-deferred-mount.test.mjs` 16/16 绿）；3.1 真机对账未做。

## 1. deferred 交付阶段

- [x] 1.1 在 runner/compose 物化与运行时生命周期之间分界：首写补丁集只决定首挂；就绪后由生命周期驱动二次 `deferredTier` 全量写。判据：spawn 前不再一次性写死非核心 server 的最终集。
  > 证据：物化只写核心集并把全量集作为 `spec.deferredMcp` 返回（`agent-runner/compose.js:260-300`、`:475`）；生命周期接缝在 `agent-runner/manager.js:2174`（`child.start()` 成功后调用 `#mountDeferredMcp`，`:2236`），二次写面 `agent-runner/compose.js:486`（`writeDeferredMcpPatch`）。测试 `test/mcp-deferred-mount.test.mjs`「1.1 core tier: the spawn-time patch carries ONLY the core set」「manager: a core-tier spawn delivers the deferred set after ready」断言 spawn 时 patch 仅含核心集、就绪后变成全量集。
- [x] 1.2 复用 `applyMcpStartupBudget` deferred 分支与既有重启/热替换接缝；deferred 写面不吃就绪预算。判据：单测断言 deferred 写面不继承 4s READY deadline。
  > 证据：`agent-runner/compose.js:486` 调 `applyMcpStartupBudget(list, { deferredTier: true })`（定义已从私有改为导出，`dsh-profile.js:1172`）；重启接缝 `agent-runner/child.js:172` → `agent-runner/harness/dsh.js:292`（同 spawnSpec 原地重建，带 generation 防旧 pump 误报 onExit）。测试「1.2 deferred write does not inherit the 4s READY deadline」：同一 remote entry，ready 面 4000ms、deferred 面 15000ms；「1.2 through the runner write」断言站点 pinned 4400ms 被抬到 15000、stdio 1500 不动。
- [x] 1.3 就绪后重读 registry 作为 roster 对账唯一证据；补挂完成后 roster 计数 = 核心集 + 已挂 deferred 集，未进 registry 的 server 点名记录。
  > 证据：`agent-runner/mcp-deferred.js:86`（`deliverDeferredMcp`）在补写+交付后调 `debug/toolRegistry`，`rosterCounts`（`:37`）输出 `core=x/n deferred=y/m total=...`；未进 registry 者由 `formatRosterLine`（`:56`）点名并附 `describeMissingState`（`:67`）的 connectState。测试「1.3 a deferred server that never reaches the registry is named」「1.3 a registry read failure is UNKNOWN, never verified」；manager 级「a deferred server that never registers is named in the spawn log」。

## 2. 档位轴独立开闸与降级

- [x] 2.1 `mcpStartup: core` 独立启用 deferred 交付，不把 `MCP_STARTUP_TIERING` 旧总闸作为前置条件。判据：旧总闸默认/未设置时 core 档 deferred 阶段仍生效。
  > 证据：`agent-runner/compose.js:262-305` 只看 `runtimeTier.mcpStartup`，全程不调 `mcpTieringEnabled`；测试「2.1 core tier defers with the old master switches OFF」同进程先断言 `mcpTieringEnabled({MCP_STARTUP_TIERING:"0",PLATFORM_MCP_HOTSWAP:"0"}) === false`，再断言该环境下 core 档仍产出 deferred plan（未设置与 "0" 两态都测）。
- [x] 2.2 无热替换/后挂载旋钮的 harness 显式降级为一次性全量写，物化 warning 点名，不静默承诺补挂。
  > 证据：能力闸为 harness 目录新字段 `execute.mcpDeferredMount`（`lib/harness-catalog.json:99` dsh=true，其余缺省=false；读面 `lib/harness-catalog.js:125`，校验拒绝非布尔）。`agent-runner/compose.js:281-292` 在对端缺能力时告警（点名 harness + `mcpDeferredMount` + 无法补挂的 server 名单）并回落一次性全量写、无预算键。测试「2.2 a harness without mcpDeferredMount degrades to one full write and the warning names it」断言 `deferredMcp === null`、warning 三段点名、产物无 `startupTimeoutMs`。
- [x] 2.3 `all` 档保持一次性全量写，物化产物与现状逐字节等价（快照锁定）。
  > 证据：快照件 `test/fixtures/mcp-patch-all.snapshot.yml` 取自本改动前的树；测试「2.3 the all tier's mcp.patch.yml is byte-identical to the pre-change snapshot」逐字节断言。`all` 档不产生 deferred plan、不进 `applyMcpStartupBudget`（`agent-runner/compose.js:262` 仅 core 分叉）。

## 3. 真机对账

- [ ] 3.1 core 档真机：就绪后日志出现 deferred 行，重读 registry roster 含非核心 server；`all` 档对照一次。证据落本 change notes。
