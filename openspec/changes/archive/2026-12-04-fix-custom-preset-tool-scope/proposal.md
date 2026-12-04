# Proposal

## Why

自定义预设 / fleet deputy 席位忽略声明的 `mcpServers`/`mcpTools`：声明 2 个 server，实际挂 39 个，且声明的工具反被丢弃。

- 派生被拆成两条路：chat 走 `deriveScope`（认识 custom preset 行）；fleet/成员走 `memberFaceFor` → `faceForPresetFromPacks`，只匹配**已装 pack 的 agent**，custom preset `matched=false` 直接返回 `null`（`dsh-profile.js:3733-3781`），`writeMemberMcpPatch` 的 `face !== null` 安全阀于是**不裁剪**。同时 `FULL_MODE_TOOL_SCOPE` 关闭让 custom 分支不产出 `mcpTools`（`:3208`、`:3321-3323`）。
- 真机：运行中进程 `/proc/34874` 的 `member-user-deputy-*` 目录 `surface.json` `"servers": 39`；同 cell `user_presets` 里 `user.deputy-*` 的 `mcp_servers=["fleet","fd-memory"]`、`mcp_tools` 有 fleet 5 leaf + fd-memory 2 leaf；共享 `tool-filter.json` 的 `byPreset["user-deputy-*"]={}`。
- 后果：每回合为 39 个 server 付费（蓝图「pack 上下文经济学」的反面），且 `fleet` 的 `decision_resolve/decision_escalate_to_owner/escalate` 不在 top-level union → register-shadow 注册期直接丢掉——**声明的工具反而不可用**。

## What Changes

- 成员路径对 custom preset 回落到 `deriveScope(presetId)`（同一 bridge），把 `row.mcpServers`/`row.mcpTools` 变成 `faceForPreset`；或让 `memberFaceFor` 接受 custom preset 行。
- 打开/翻转 `FULL_MODE_TOOL_SCOPE`（并与第 4 条一起确保 override 生效）。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。实现 `full-mode-tool-scope` 的「自定义预设获得 tool 维度」，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `dsh-profile.js`（memberFaceFor/faceForPresetFromPacks/deriveScope）、成员 patch 写入。
- 影响人群：所有 deputy/自定义 fleet 席位（token 成本 + 声明工具不可用）。

**Non-goals**：不改 pack persona 的非空面；不改 chat 路径（已正确）。
