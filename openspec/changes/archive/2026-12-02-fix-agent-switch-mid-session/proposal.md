# Proposal

## Why

2026-12-02 的壹座旅程基线发现：在**已有回合的会话**里点「与谁对话」中的 pack 角色，界面没有任何变化，用户以为切换成功；服务端日志却是 `[dsh] preset select failed: This session has already started`。dsh 只允许在空白会话重组合成（preset），但界面把 pack 角色行当作普通 persona 开关暴露出来——一个**必然失败**的动作被呈现为可用。

这不是新功能缺口，是「让用户以为自己做到了」的诚实性缺陷：非技术用户不会看日志，也不会知道要新建会话。

## What Changes

- `AssistantPicker`：当会话已有回合（`turns.length > 0`）时，**带 `packId` 的角色行**禁用，并在行内显示原因（复用现有五语文案 `chat.assistant.composeLocked`：「会话已开始，运行模式固定；新建对话可换。」）。
- `chooseAgent` 加同一守卫，保证即使被程序化触发也不会发出必失败的 `set_agent`。
- **不改服务端**：`switchAgentToInner` 的错误回复保留为纵深防御；不改 dsh 契约。
- **不改 custom preset / local agent 行**：本次证据只覆盖 pack 角色（它们经 `switchPresetToInner` 应用）。custom preset 的会话中行为留待下一轮实测。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `web-chat-ui`: 新增「会话已开始后，需要重组合成的角色切换 MUST 在 UI 侧拒绝并说明原因，不得静默失败」的要求。

## Impact

- **代码**：`web/src/components/AssistantPicker.tsx`（pack 角色行的 disabled/title/行内原因 + `chooseAgent` 守卫）。
- **文案**：复用 `chat.assistant.composeLocked`（zh-CN/en/ja/fr/es 均已有），不新增 key。
- **不改**：WS 协议、服务端 preset 契约、custom preset 行为。
- **验证**：`biome check` + 公共 CI 的 typecheck/design-lint；部署后用 ego 在真实会话里确认行禁用与原因可见。
