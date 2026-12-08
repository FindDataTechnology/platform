# Tasks

> 本 proposal 由 `runtime-profile-tiers-and-subagents` 原 4.3b 移出承接：core 就绪后补挂 deferred server 的后挂载分段。**本轮只落 proposal + specs，不实现代码**；下列条目是后续实现的计划清单，全部未勾。

## 1. deferred 交付阶段

- [ ] 1.1 在 runner/compose 物化与运行时生命周期之间分界：首写补丁集只决定首挂；就绪后由生命周期驱动二次 `deferredTier` 全量写。判据：spawn 前不再一次性写死非核心 server 的最终集。
- [ ] 1.2 复用 `applyMcpStartupBudget` deferred 分支与既有重启/热替换接缝；deferred 写面不吃就绪预算。判据：单测断言 deferred 写面不继承 4s READY deadline。
- [ ] 1.3 就绪后重读 registry 作为 roster 对账唯一证据；补挂完成后 roster 计数 = 核心集 + 已挂 deferred 集，未进 registry 的 server 点名记录。

## 2. 档位轴独立开闸与降级

- [ ] 2.1 `mcpStartup: core` 独立启用 deferred 交付，不把 `MCP_STARTUP_TIERING` 旧总闸作为前置条件。判据：旧总闸默认/未设置时 core 档 deferred 阶段仍生效。
- [ ] 2.2 无热替换/后挂载旋钮的 harness 显式降级为一次性全量写，物化 warning 点名，不静默承诺补挂。
- [ ] 2.3 `all` 档保持一次性全量写，物化产物与现状逐字节等价（快照锁定）。

## 3. 真机对账

- [ ] 3.1 core 档真机：就绪后日志出现 deferred 行，重读 registry roster 含非核心 server；`all` 档对照一次。证据落本 change notes。
