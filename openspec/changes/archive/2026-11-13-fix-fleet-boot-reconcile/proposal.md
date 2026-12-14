## Why

舰队岗位的定时任务只有两个物化时机：**写舰队的路由**（建/改/归档成员）与 **catalog onChange**（persona 增减）。启动时没有。于是三种情形都会留下「有节奏、无任务」的死岗，而面板显示完全正常（有节奏、有岗位、有在岗状态），只是永远不出现回合：

1. 进程停机期间建岗；
2. 带外写入（运维脚本、迁移、修数据）建岗；
3. 平台重启前刚改过节奏而任务未落。

2026-11-13 实证：给「个人幕僚团」建常务岗（成员行 `cadence=20 * * * *`、委托策略 `deputyMemberId` 已生效、读面核对全部正常），它**不会跑**——因为没有对应的 recurring 任务。同一时刻全库 79 条 open 决策里，有 32 条已按策略路由给 deputy / deputy-triage，其中 **9 支舰队根本没有代理人**（只有「公司式集群」配了），这些队列永远不会有人清。

这类故障不红、不报错、不掉线：它就是静默。

## What Changes

- 平台启动、任务引擎就绪后，SHALL 对全部舰队执行一次对账（复用既有 `reconcileAllFleets`）。
- 该次对账 SHALL 幂等（第二次零动作）、SHALL NOT 为已归档舰队物化任务、SHALL 在引擎未就绪时跳过而不抛错、SHALL 逐舰队隔离失败。
- SHALL NOT 引入第二个调度器：执行真源仍是既有任务引擎。

## Capabilities

### New Capabilities

（无。）

### Modified Capabilities

- `agent-fleet-core`：「节奏规格物化为任务引擎任务并幂等对账」补三条启动期要求与三个场景。

## Impact

- 新增 `server/fleet-boot-reconcile.js`（薄封装：引擎就绪判断 + 逐舰队隔离 + 一行摘要日志）。
- `server.js`：在 `Promise.all` 收口（engine 已初始化）之后挂一次 `bootReconcileFleets`，fire-and-forget。
- 测试：新增 `scripts/test-fleet-boot-reconcile.mjs` 6 条（补出缺失任务 / 幂等 / 失败隔离 / 归档不物化 / 引擎未就绪跳过 / 既有 `reconcileAllFleets` 语义不变）。
- 产线收益：重启即修复所有「看得见但不跑」的岗位；本次同时解掉个人幕僚团常务岗的首个作业。
- 风险：启动时多一次全库对账（每舰队一次 listJobs 过滤，实测 60 舰队量级在毫秒级）；fire-and-forget，不影响就绪时间。
