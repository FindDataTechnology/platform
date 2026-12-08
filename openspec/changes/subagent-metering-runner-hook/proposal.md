# Proposal

## Why

`runtime-profile-tiers-and-subagents` 已在 **cell 路径**交付子会话独立计量：子会话回合落自己的一行 `subagent_usage_events`，带 `parent_session_id` / `parent_turn_id` 反链，父行不合并子会话 token；归因走 upstream descriptor → dispatch 链接 → none 空键 warn 三路径；落账失败隔离，不抛进回合。

真机对账（5.3）暴露了一条未覆盖的链路缺口：**runner A2A 路径的子会话不落表**。

- 落表调用方全仓仅一处：`server/dsh-events.js:457` → `recordSubagentUsage()`（`server/usage-telemetry.js:86`），写当前 cell 的 `app.db`。
- `agent-runner/` 下没有任何 `recordSubagentUsage` / `subagent_usage_events` 调用点；runner 的回合经 `agent-runner/manager.js` 本地 `#meterLine` + fleet 事件上报，不写 cell `app.db`，也不调子会话落表。
- 结果：经 runner A2A 派发的子代理，其花费在平台账本里既不可归因也不可审计；父行与子行的双读数对账在这条路径上无法成立。

这条缺口与档位组合缩减无关，是计量覆盖面的独立问题，由本 proposal 承接；`runtime-profile-tiers-and-subagents` 的 5.3 保持 BLOCKED 并指到本 proposal。

## What Changes

- **runner 识别并上抛子会话回合**：`agent-runner` 在派发子代理 / 子会话回合收尾时，把子会话 `turn_ended` 事件（prompt/completion/total tokens、model、outcome）与归属键一起上抛到平台计量通道；runner 自身仍是内存态登记表，不持有历史账本。
- **平台复用既有 recorder 落账**：接收通道复用 `recordSubagentUsage()` 与 `resolveParentIdentity()`，写同一张 v154 `subagent_usage_events` 表；归因三路径（upstream descriptor → dispatch 链接 → none）在 runner 路径同样生效。
- **父行不并子 token**：runner 路径父回合行只计父会话自身，子会话花费独立成行，无双算、无并表。
- **双读数真机对账**：一个父回合派发 3 个子代理，台账应有 3 行子行（父反链非 null、真实 agent、`outcome=ok`）+ 1 行父行；按同一 `turn_id` 与 usage_telemetry / provider 侧对账 Σtoken。
- **失败隔离**：上报或落账失败 MUST NOT 抛进父回合或子代理执行；落账缺口留 warn 点名，不丢子回合事件。

## Non-goals

- 不改 cell 路径既有落账 / 归因 / 隔离合同（`server/dsh-events.js` 现有行为保持）。
- 不重定 token 口径、不新增第二张计量表；复用 v154 `subagent_usage_events`。
- 不接外部 harness 子代理（ACP child → Codex/Claude Code）的计费与准入面。
- 不重启 runtime-profile 的 composition/toolFace/mcpStartup 组合缩减轴；本 proposal 只补计量覆盖面。

## Capabilities

### New Capabilities

- `subagent-metering-runner-hook`: runner A2A 路径子会话回合的上报挂钩与平台落账——归属键上抛、复用既有 recorder/归因写同一计量表、父行不并子 token、失败隔离，以及双读数真机对账。

## Impact

- `agent-runner/manager.js` / `index.js`（子会话回合事件与归属键上抛；不持历史账本）
- 平台侧接收落账通道（复用 `server/usage-telemetry.js` `recordSubagentUsage` / `subagentUsageByParent`，必要时在 `server/dsh-events.js` 或并列接收分支接线）
- 复用 v154 `subagent_usage_events`，无反向 DDL；无新依赖；不改 dsh-matrix 钉版；不新增 k8s 清单

## 现状锚点（本 proposal 立项时实测）

- 落表唯一调用点：`server/dsh-events.js:457`；recorder：`server/usage-telemetry.js:86`；表迁移：`db.js:2041` v154。
- 归属链接登记：`server/dsh-events.js:430` `linkSubagentChild()`；子回合截获：`:435` `captureSubagentChildTurn()`。
- 真机摸底：cell `3fdc7b8e8ac03b68` 表在、`subagent_usage_events` 0 行；cell `1da519d4c1c0bf89` 仅 1 行 cron 子会话（parent 反链 null、`agent_id=local`、`attribution_source=none`、152889 tokens），非 fan-out 证据。
