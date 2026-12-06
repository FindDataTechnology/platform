# Design

## Context

- 默认人格解析在 `server.js` 的启动块：`persistedPreset = explicit || stewardDefault || managerDefault || DEFAULT_AGENT_PRESET`，然后校验是否在 `knownPresetIds()` 里。`knownPresetIds()` = `standard` + 持久化到 `$DSH_HOME/.agent-presets.defs.json` 的 catalog 预设。
- 预设定义文件**只在** `writeCatalogAgentPresets(entries)` 里写；它由 catalog 变更（`syncCatalogAgentPresets`）驱动。启动早期顺序是：`ensureFamilyManager` 种行 → 之后才写 boot patch。因此**首次种下的行不在 defs 里**，旧的 `FAMILY_MANAGER_DEFAULT` 因而必须"下一次启动"才生效（代码注释里明写的两段式）。
- 用户预设的 id 来自显示名（`db.assignUserPresetId` → `user.<slug>`）。改名即换 id。
- 前端 `AssistantPicker` 的组合行来自 `presets`（WS `list_presets`），角色行来自 `agents`（连接即推送）。两条通道，冷启动时只有后者必然送达。
- dsh 只允许在**空白会话**上重组预设；`switchPresetToInner` 通过 `preset/select` 或重启两条路都受此约束。

## Goals / Non-Goals

**Goals**

1. 新账号的第一屏由一个"记得你业务、能起草团队/专家"的人格承载，而不是通用编码助手。
2. 默认解析可解释、可迁移一次、可关。
3. 选择器只回答"与谁对话"，不提供运行组合行；名册可搜。
4. 已开始会话里的角色切换不再静默失败，也不靠用户自己新建会话。
5. 冷启动丢失的名册能自愈。

**Non-Goals**

- 不改变 `standard` 作为组合根/兜底的地位。
- 不引入第二套预设/人格机制；主理人就是普通的自建预设（custom preset）。
- 不做"人格市场推荐"或自动安装。

## Decisions

**D1：主理人是自建预设，不是 pack。**

复用既有 `user_presets` + `deriveScope` 的 custom 分支：它已经支持显式 `mcpServers` 声明（focus layer 会据此裁面），也自动获得 live-select（`isCustomPreset` → `true`）与工具面隔离。缺点（相对 pack）：没有 skills 根。接受——主理人的能力来自读+起草工具，不来自技能包；部署若装了 `team-steward` pack，解析器优先选它（D3）。

**D2：种子必须显式 id。**

`createUserPreset` 增加可选 `id`（仅内置种子使用），冲突时返回 `null` 而不是覆盖。主理人的 id `official-steward` 因此与显示名解耦；改文案不会孤儿化 `agent.preset`。用户预设继续走名字派生（不破坏既有行为）。

**D3：解析顺序 = 显式 → 已装 pack → 内置 → standard。**

- "显式"由新偏好 `agent.preset.explicit` 判定，外加"持久化值不是 `standard`"这一推断（非 `standard` 只可能来自切换）。用户切换成功时写入该标记（`markPresetExplicit`），包括切回 `local`（其落点是用户的 own preset）。
- 已装的 `team-steward` 优先于内置：它带 skills，是升级版。
- 内置优先于 `standard`：这是本变更的目的。
- 全部不可用时回落 `standard`，并在日志里写 `source=fallback`。

**D4：首次启动同步一次预设名册。**

种下行之后，若 `knownPresetIds()` 还不认识它，立刻用 `catalog.getChatAgentEntries()` 调一次 `writeCatalogAgentPresets`。这消除了旧的两段式（第一次启动回退，重启后才生效），代价是一次同步读 + 一次文件写。幂等：无变化时不写盘。

**D5：组合根不进选择器。**

`compositionRows` 过滤 `standard`。理由：它与 `local` 是同一运行时；点它走最贵的重启路径；且它带来对 `presets` 名册的硬依赖（名册缺失 → 整行消失）。保留 `code`/`minimal`/`cordis` 的既有开关逻辑（部署可 opt-in）。

**D6：已开始会话的切换 = 自动新建会话。**

服务端在 `switchAgentToInner` 里：若目标需要重组装（`hasCatalogAgentPreset(id)`）且当前会话已有回合，先 `startNewSession(ws)`，再走既有切换。前端不做双请求（此前实现过 `new_session` + `set_agent` 竞态），只发 `set_agent`。

判定"已有回合"用聊天镜像（`db.getChatMessages(currentSessionId)`）里是否存在非空 user/assistant 行——与服务端判定的是同一份事实。读取失败时按"已锁定"处理（保守）。

**D7：切换成功时同步 agent 标签并重推名册。**

`commitPresetChoice(id)`：持久化 → 标记显式 → `commitAgentForPreset(id)`（从 preset 反推 catalog agent，变化才广播）→ 广播 `current_preset` → 用 `ctx.presetsMessage()` 重推名册（宿主未提供时静默跳过，保证 runner/单测可用）。

**D8：首启前景面收敛。**

`showFirstRun`（观察卡）与 `showDoor`（建队门卡）互斥：观察卡在场时不渲染门卡（三岔已在卡内），问卷活动期间两者都不渲染（问卷仍独占前景）。观察卡的读取状态只影响"观察内容"，不影响三岔按钮。

## Risks / Trade-offs

- **[默认人格变化影响所有新账号]** → 部署可用 `FIRST_AGENT=standard` 一键回到旧行为；已显式选择过的账号不受影响。
- **[自动新建会话可能打断用户]** → 只发生在"用户在已开始会话里主动换角色"时，且旧会话保留在列表；这是把"必然失败"换成"真的成功"。
- **[custom preset 工具面依赖 FULL_MODE_TOOL_SCOPE]** → 该开关关闭时 `mcpTools` 为 null（全量），但 `mcpKeep`（服务端列表）仍生效，focus layer 仍会裁面。已在设计里确认（`deriveScope` custom 分支）。
- **[名册重推带来一次额外往返]** → 只在用户主动切换后发生，代价一次 `presets/list` RPC。
- **[迁移只做一次]** → 旧的自动 `standard` 被改成主理人后写入显式标记，之后用户若手动选回 `standard` 不会被再迁移。

## Migration Plan

1. 代码上线后首次启动：种主理人 → 同步名册 → 解析（无显式标记且 `agent.preset=standard` → 主理人）→ 写回 `agent.preset`，不下发显式标记。
2. 回滚：设 `FIRST_AGENT=standard`（或 `off`），下次启动解析回 `standard`；已写入的主理人预设行无害保留。
3. 无数据破坏：不删除任何用户预设；主理人行可被用户改名（文案），不可被"重置"覆盖。
