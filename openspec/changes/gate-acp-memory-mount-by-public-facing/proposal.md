# Plan the ACP private-face mounts by public-facing

## Why

`fix-serving-public-facing` 立了一条硬规则：面向访客（public-facing）的部署不得挂载平台主人的私有记忆。dsh 宿主已经在 `agent-runner/manager.js` 的 `#spawnChild`（dsh 分支）守住了这条（`this.memory && descriptor.public_facing !== true`），但 ACP 宿主的 `#spawnAcpChild` 没有守卫：`if (this.memory)` 与 input-request 行都无条件追加。

这些行由 runner 在组合阶段追加，绕过 `compose.js` 对 `descriptor.mcpServers` 的收窄，所以不在这里守就直接泄漏：一个 `public_facing: true` 的 ACP agent 会挂上平台主人的私有记忆 store，并对主人开提卡面。这正是 `fix-serving-public-facing` 那条注释逐字警告的失败模式，只是换到了 ACP 宿主。

本 change 是根仓 `openspec/changes/gate-acp-memory-mount-by-public-facing` 在 paas 仓的实现侧 delta（`harness-adapter` 能力）。

## What Changes

- **ACP memory 行按 public-facing 门控**：`#spawnAcpChild` 挂 memory 行的条件与 dsh 一致——`descriptor.public_facing !== true` 才挂。
- **同类 runner 追加行统一门控**：input-request 行同样判 `public_facing`。任何未来新增的 runner 追加私有面行 MUST 同样门控。
- **判据**：public-facing ACP spawn 的 MCP 行不含 memory / input-request；非 public-facing 时含。
