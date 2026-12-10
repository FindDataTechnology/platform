# scope-fleet-bridge-by-role — Proposal

## Why

ACP 舰队成员现在会在 descriptor 派生的 MCP 行之后**自动追加** `fleet` 与 `fleet-architect` 两组桥行，且追加发生在 `resources.mcpTools` 裁剪之后，不再经过逐岗工具面。结果是执行岗（worker/reviewer/verifier）也能拿到 `fleet_apply`、`fleet_draft`，可以改舰队编制。这与 `acp-fleet-tool-parity` 的“与 dsh 对等”本意相反：对等是同一来源，不是同一整面。

## What Changes

- 桥行追加前按成员的**生效工具面**（pack `resources.mcpTools` + 角色默认）再裁一次；`fleet_apply`/`fleet_draft` 对任何非 conductor 角色一律不出现。
- conductor：`fleet` 的 `report_status`/`escalate`/`dispatch_post`/`decision_queue`/`decision_resolve`，`fleet-architect` 只留 `fleet_list`/`fleet_spec_read`/`fleet_turns_read`。
- worker/reviewer/verifier：`fleet` 只留 `report_status`/`escalate`；`fleet-architect` 为空。
- steward：`fleet` 留 `report_status`/`escalate`/`decision_queue`/`decision_resolve`；`fleet-architect` 为空。
- 桥行缺席（owner 未知、public-facing、被工具面裁掉）沿用既有可观测字段；不得表现为“神秘地少了几件”。
- dsh 路径继续走它的 member patch；ACP 与 dsh 用同一份“桥行来源 + 逐岗裁剪”语义，不另造一套。

## Capabilities

### Modified Capabilities

- `acp-fleet-tool-parity`: 桥行从“与 dsh 相同的整组”改为“同一来源、按成员生效工具面收窄”。

## Impact

- `paas/agent-runner/fleet-bridge-rows.js`：接受 `allowedTools` / 角色面，按白名单构造行。
- `paas/agent-runner/manager.js`：`#withFleetBridge` 传入成员的 `effectiveMcpTools`，而不是只传 owner/origin。
- 测试：worker `fleet_apply` 被拒、conductor 只读三件、steward 决策面、桥行缺席可读；dsh 同口径对照。
