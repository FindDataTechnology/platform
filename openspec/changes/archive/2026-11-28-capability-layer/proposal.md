# Proposal

## Why

能力（skills / MCP / memory / dashboard）今天在三个层次各有自己的声明，且**上游写死了收窄方向**：

- `lib/pack-manifest.js` 的校验器要求 `agent.resources.skills` 必须是 pack 自己声明的子集——agent 声明一个 pack 没有的 skill 会被拒绝；
- `lib/agent-serving.js` 的 `roleSkills()` 对查不到的声明做 `filter(Boolean)` **静默丢弃**，一个能力无声消失。

同时 `lib/pack-pillars.js` 的三支柱只覆盖 memory / toolkit / dashboard，**skills 没有面**。

这三条合起来描述的是「同一个人管理的所有东西」这个假设。而实际的产品形态是：agent 与团队可以是**租赁来的**，出租方有权不公开内部用了什么；agent 也会在服役中**迭代出自己的能力版本**（`skill-self-evolution` 已实现该闭环）。

因此需要一个统一的能力对象：既能表达「自己全看得见」，也能表达「对外只有一个壳」；既能继承，也能演化出分叉。

## What Changes

- 新增 `Capability` 对象，三个**正交**轴：`origin`（pack / team / agent / evolved）、`visibility`（private 默认 / tenant / public）、`scope`（shared / pinned / local）。三轴不得互相推导。
- **放开收窄**：agent 可以声明 pack 未提供的能力，但必须带 `lineage`（从哪个条目演化来，或显式标记为全新）。校验从「必须是子集」改为「不是子集必须说清出处」。
- 新增 `deriveCapabilities(manifest, { scope })`：pack / team / agent 三种 scope 返回**同一形状**，内部复用既有 `derivePillars`（不重写），并补上 skills 面。
- **租赁可见性**：`visibility` 默认 `private`，由用户/提供方显式放开。不可见的能力对外呈现为一个 opaque 占位，而不是缺席（缺席与「有但不可见」必须可区分）。
- **演化策略可配**：`manual`（现状）/ `auto-low-risk` / `agent-decides` 三档。`agent-decides` 意味着能力层是**可写**的，不是只读视图。
- 读面默认显示当前生效能力；`lineage` 按需展开，且受 `visibility` 门控。

## Capabilities

### New Capabilities
- `capability-layer`: 能力条目的三轴模型、三种 scope 的统一推导、扩展项的 lineage 规则、以及可见性投影。

### Modified Capabilities
- `pack-agent-scoping`: 工具/技能的资源解析从「只允许收窄」改为「收窄免说明、扩展需 lineage」；`roleSkills()` 的静默丢弃必须改为结构化报告。

## Impact

- `lib/pack-manifest.js`：`resources.skills` / `resources.mcpServers` 的校验规则放开（保留结构校验，新增 lineage 要求）。
- `lib/agent-serving.js`：`roleSkills()` 不再静默丢弃，改为返回「已解析」与「未解析（含原因）」两段。
- `lib/pack-pillars.js`：内部改为消费 `deriveCapabilities`，输出形状保持兼容（现有 5 个消费者不动）。
- 新模块 `lib/capability-layer.js`（纯函数，无状态）。
- 与在途 `unify-team-structure-ir` 对接：该 change 缺的「能力单一真源」由本 change 提供，两者不各造一份。

## Non-goals

- 不做「在能力层里直接编辑 pack 内容」的写路径（pack 编辑仍归 studio）。
- 不改变 `skill-self-evolution` 的既有闭环，只在能力层上暴露策略选择。
- 不实现租赁计费与合同（属萬星侧既有能力）。
