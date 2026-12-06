# Design

## Context

见 proposal.md。关键事实（2026-12-02 prod 日志）：

- `switchAgentToInner` 对 `hasCatalogAgentPreset(id)` 为真的角色走 `switchPresetToInner`；dsh 对已有回合的会话拒绝重组合成，返回 `This session has already started`，服务端回 `{type:"error"}`。
- `AssistantPicker` 的 composition 行已有 `canCompose = turns.length === 0` 门（`disabled={!canCompose}` + `composeLocked` 文案）；pack 角色行走的是 `agentRow`，只有 `isStreaming/pendingConfig` 门，没有 `canCompose`。
- custom preset 行同样经 preset 路径，但本轮基线里选中后 persona 生效（header 切换），证据不足以下结论，故不动。

## Goals / Non-Goals

**Goals:** 让 pack 角色在已开始会话里不再呈现为可用；原因在行内可见。

**Non-Goals:** 不做「选择后自动新建会话」的新流程；不改服务端；不处理 custom preset（留待实测）。

## Decisions

**D1：只锁 `packId` 行。** 依据是 `switchAgentToInner` 的 `isPack` 分支与日志实证；custom preset 的行为未被证实为失败，贸然禁用会回退真实能力。

**D2：复用 `chat.assistant.composeLocked`。** 五语已有且语义准确（「运行模式固定；新建对话可换」）；新增 key 会多五个文件的漂移面。

**D3：行内原因而非仅 tooltip。** 目标用户不会 hover 才发现；在角色名下方渲染一行 10px muted 文案，与 composition 行的描述样式一致。

**D4：`chooseAgent` 守卫是防御层。** UI 禁用已足够，但键盘/程序化路径仍应拒绝，避免再次发出必失败请求。

## Risks / Trade-offs

- **[custom preset 也会失败但未锁]** → 保留现状并在基线报告里记为待实测；若复现，按同一模式加锁。
- **[用户想换角色却只看到禁用]** → 文案明确指向「新建对话」，且页头有「+ 新建」入口；不做自动新建以免改变会话边界语义。

## Migration Plan

纯前端；随下一次镜像回滚即恢复。无数据迁移。
