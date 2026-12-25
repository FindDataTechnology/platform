---
story: none
story_exempt_reason: "会话层基础设施：多主机租户会话存储 + 跨主机 resume + 租约绑定（stale-owner fencing）是平台级机制面，不直接对应单一产品故事；核心代码已落 main，剩余灰度切换（默认开启/消费者迁移/真机枪）由本 change 继续承接"
---
# Proposal

## Why

潮汐把 ACP 适配器交给手写的 `paas/agent-runner/harness/acp.js`（460 行手写 JSON-RPC），它只有内存 `#sessions` Map（进程死即丢会话）、唯一 30s 握手超时、spawnSpec 全靠调用方手填、stdout 非 JSON 静默丢弃。acpx（openclaw/acpx 0.23.0）已完成会话记录/事件日志/queue-owner 租约/死pid重连+偏好回放/conformance/33 profile——但它假设单机单用户（~/.acpx 本地文件），不支持我们的跨主机租户隔离、任务租约语义、pack 物化三件事。我们要引入 flotilla 作为**多设备执行层**：core 引用 acpx（pin 版本吃它的 session/queue/conformance），flotilla 只做楔子三件。这也是「世界需要一个多设备执行为基础的 AI native 工具」的最小落地形状。

## What Changes

- **New capability `flotilla-session-layer`**：cell/tenant 感知的会话存储（多主机、租户隔离、session identity 跟着任务走）；会话记录按 `(tenant/cell, task-address)` 寻址而非 `(machine, cwd)`；跨主机 resume：租约接管（`work-claim-lease`）后在新机器上恢复 ACP 对话；若 agent 不支持 resume 则明确报错不静默新建；过期/过期结算为 `interrupted`；stale-owner fencing 防双写；export/import 用于显式 handoff。
- **Modified `tide-coding-fleet`**：实施岗 ACP 执行从「catalog harness 直连」改为「flotilla session layer」；harness 声明改为 `flotilla`（或 `flotilla:<agent-profile>`），catalog 的 execute 面由 acpx agent registry 覆盖；回合证据取自 flotilla（ACP session id + event log + exit code）；flotilla 版本必须 pin 并在 `.openspec.yaml` 或 manifest 中声明。
- **acp-workspace-durability / acp-resume-mcp-freshness / harness-delivery-matrix**：行为不变，flotilla 作为实现者必须满足既有判据（persona 托管区块、MCP 代际新鲜度、安装矩阵四面证据），不产生 delta spec。
- **acp.js 退役**：hand-rolled 适配器被 flotilla 取代；原 harness-catalog 的 execute 段退役/迁移到 acpx agent registry + flotilla 扩展表（doubao 等非内置 profile）。

## Capabilities

### New Capabilities
- `flotilla-session-layer`: 多主机租户感知的 ACP 会话层——会话记录/事件日志/queue-owner 租约/跨主机 resume/stale-owner fencing/export-import，core 引用 acpx（pin 版本），只做楔子三件。

### Modified Capabilities
- `tide-coding-fleet`: 实施岗 ACP 执行从 catalog harness 直连改为 flotilla session layer；harness 声明改为 `flotilla`；回合证据源切到 flotilla；flotilla 版本 pin 要求。

## Impact

- 代码：`paas/agent-runner/harness/acp.js` 退役 → 新 `flotilla` 模块（引用 acpx runtime exports，pin 版本）；`lib/harness-catalog.json` execute 段迁移/裁剪；`tide` worker 池（server/worker-slots.js）接入 flotilla 会话 id 与 lease 绑定；`lib/wave-ledger.js` task_claims 关联 flotilla session record。
- 数据：新增 flotilla session store（tenant-scoped，SQLite/PostgreSQL per cell，或集中式）；废弃 acp.js 内存 Map。
- 依赖：acpx（npm，pin 具体版本，如 `0.23.0`）；Node ≥22.13（acpx engines 要求）。
- 风险：doubao 非内置 profile，需通过 `--agent '<argv>'` 注册 + `ACPX_AUTH_*` BYOK 注入真机验证；acpx pre-1.0 接口演进，pin 版本可控。