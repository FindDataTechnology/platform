# Proposal: stop-accepting-inert-surface-containers (paas delta)

## Why

`builtin-surface-binding` 的「声明面校验」要求仍写着 `container` 枚举 `nav`/`settings`/`agentsTabs` 三者都可声明；但实现已把只有 `settings`/`agentsTabs` 这两个读面不会合并的容器改为校验期拒绝（`surfaces_container_unsupported`）。规范与实现漂移，需同步。

## What Changes

- 修改 `builtin-surface-binding` 的「声明面校验」要求：容器闭集分两级——`SURFACE_CONTAINERS` 是字段枚举，`MERGED_SURFACE_CONTAINERS` 才是可声明集合；未合并的枚举值在校验期被拒并点名，不接受后静默丢弃。

## Capabilities

### Modified Capabilities
- `builtin-surface-binding`: 声明面校验只接受读面会合并的容器（`nav`）；`settings`/`agentsTabs` 被拒并带 `surfaces_container_unsupported`。

### New Capabilities
- 无（新能力 `surface-container-support` 在工作区根 openspec 仓）。
