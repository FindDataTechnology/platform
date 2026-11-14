## Why

规格里写明目录派生预设「**SHALL be regenerated (with an idle-runtime restart) whenever the
merged catalog changes**」，但实现只在**下一次 ready / idle 转移**上把那次重启补上
（`flushCatalogPresetRestart`）。于是有一条静默的不收敛路径：合并后的目录变了、重启却被
撞掉（`bridge not ready` 或 `busy`），此后 runtime 一直空转、再没有转移发生 —— 写进
roster 的预设**永远送不到子进程**，而宿主这边认为它已经在位。

**实测（2026-11-13/14，fast e2e 整轮三次复现）**：`packs.spec` 订阅带 agent 的包之后，
后面的 `websearch`/`registry-connect` 那类红已经修掉（见 `1e1395949`），但整轮仍稳红这几条：

- `focus-overlay:174` 卡在 `waitPresetInRoster`（外层 poll 已给到 **90 秒**）——不是等得不够，
  是 roster 90 秒内从没出现 `overlay-tuner-e2e`；
- `pack-agent-scoping:144` 拿到 `currentAgent === "local"`（选人面回落到内置 agent），
  同一原因；
- 日志侧证据：这两处失败之前，`[dsh-profile] catalog agent presets: …` 里从未出现那两个
  包 agent 的 id，也没有对应的 `[dsh] runtime restarted for N catalog agent preset(s)`。

**代价不止测试**：生产 2026-10-20 那次事故（代码注释里记着）是同一处机制的另一种形态——
"every prompt on a cloud-merged agent failed for the rest of the cell's life"。也就是说这条
路径失败时**用户侧的表现是「选了这个角色，它一直不在」**，而不是报错。

### 已证实的成因（2026-11-14，加临时日志的两文件复现）

`custom-presets` → `focus-overlay` 这一对（正是真实文件顺序）稳定复现，日志把链条完整摊开：

```
[mcp-delivery] skills patch: deferred restart executing (waited 0min)
[dsh-bridge] spawn generation=100 provider=volces model=…
[dsh] catalog agent preset restart failed: dsh restart already in progress     ← 两次
[TEMP-catalog] pending kept after restart failure                              ← 两次
[mcp-delivery] skills patch: runtime child restarted with the fresh patch (attempt 1)
```

结论：**两个独立的「延迟重启」机制会撞车** —— skills patch 的延迟重启正在 spawn
（generation=100），catalog 预设的重启随后发起，被 `dsh restart already in progress`
挡下；输的那一方只把 `catalogPresetRestartPending` 挂着等下一次转移，而真正起来的
子进程带的是**旧 roster**，于是目录里的包 agent 从没进过 runtime。

用户/测试侧看到的是这条错误（不是「加载中」）：
`getAgentPresets()` 在 `dshBridge.isReady()` 为假时直接返回 `[]`，于是
`switchPresetToInner` 报 **"No agent modes are available in this deployment"** ——
连内置的 `standard` 都选不了。实测该次失败即由此产生（`focus-overlay:289` 的
`idleSwitch` 收到这个错误）。


## What Changes

- pending 的重启从「只等下一次 ready/idle 转移」改为**有界自愈**：置位后若在
  `CATALOG_RESTART_RETRY_MS`（拟定 5000ms）内仍未送达，且 runtime 空闲，则自行再试；
  连续失败到 `CATALOG_RESTART_MAX_ATTEMPTS`（拟定 3）后停止并留下可读的一行日志，
  等下一次目录变更或运行时转移再继续 —— **不是**紧循环（代码里那句 "a retry loop on a
  failing restart would spin" 仍然成立，本变更只在「置位之后」补一个延迟重试）。
- 重试期间 pending 的标志语义不变：置位＝「roster 已写、子进程还没重启到它」；送达即清。
- 目录再次变更时清空重试计数（新的一次目录变更是新的一次机会，不该被上一次的额度用尽）。
- **重跑类重启（skills patch / credential / catalog presets）撞车时不再让输家静默作废**：
  至少要在补送里带上「我等的那次 roster 是否已被后续 spawn 带进去」的判据
  （比对子进程 spawn 时读到的 roster 与当前 roster），否则补送成功也可能送的是旧内容。

## Capabilities

### Modified Capabilities

- `agent-catalog`：目录派生预设的「变了就会被送达」由「等下一个转移」收敛为「有界自愈送达」。

## Impact

- 代码：`server/agent-session.js`（`flushCatalogPresetRestart` 的失败/拒绝分支 + 一个计时器），
  可能加 `scripts/test-agent-presets-restart.mjs` 或并入既有 preset 测试。
- 行为：负载下不再出现「目录里有了、runtime 里没有」的长期不一致；最坏情形是三次重试后
  仍失败，此时保持原状（等下一次转移），不比今天差。
- 数据：无迁移。
- 回滚：`git revert`；计时器与计数器都是进程内状态。

## 决定记录

- **为什么不是「加长测试等待」**：`waitPresetInRoster` 已经是 90 秒轮询，失败即「90 秒内从未
  出现」，再等没有意义；而且这是产品侧不收敛，测试只是诚实的报告者。
- **为什么不改成「同步阻塞到重启成功」**：`busy()` 里包含「有回合在流」，阻塞会把用户回合
  挡在重启后面；延迟重试在语义上与现有的「下一次空闲」一致，只是补上了「没有下一次」的情形。
- **为什么不重写整套队列**：这套机制刚在 2026-10-20 事故后成型（注释完整记录了事故），改动
  面越小越好；本变更只加一个「有界补送」。
