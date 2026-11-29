# Proposal

## Why

壹座与谦面的 pack、智能体、智能体团队展示，今天表达的是**零件清单**：卡片主角是技能/角色/工具计数，详情是一张逐项枚举声明的规格书，团队卡是组织架构图。读者看不到两件最该先看到的事——**这个智能体能做什么（能力）**、**它真做成过什么（实绩）**。代码里已有 declared / effective / executed 三层证据模型（`lib/pack-pillars.js`）与运行时实绩数据（`agent-fleet-report-lane` 的报数、`agent-fleet-runs` 的回合链、`pack-usage-telemetry`、`run-card` 的 evidence-bundle），但展示面几乎只用了 declared 一层。现在把这些能力与实绩接上展示面。

## What Changes

- **能力优先**：卡片与详情的主位从「计数/枚举」改为「能力句（动词 + 产出）」。能力复用 manifest 既有 `outcomes`（`{title,detail}`）作为来源，不新增 manifest 字段；`outcomes` 缺失时按既有降级链。
- **新增「做过什么」证据块**：一处共享的 deeds 读面，按可信度接三路读数——bench 的 `run-card` 判定、cast 过团队的 `report_status` latest + 回合链、使用聚合；每一路都由读数派生，读不到渲染「尚无实测」，**绝不手写或编造**。
- **规格书降级**：详情的角色/技能/工具全量规格书从首屏降到「构成」折叠区；能力与实绩在前。
- **团队双栏**：团队展示区分**模板能力**（设计上能干这些）与**运行实绩**（该实例最近干成的事）；模板 SHALL NOT 被描述成已运行过的实例。
- **卡片**：主位为能力行 + 一条实绩徽标（有 executed 证据才出现）；技能/角色/工具计数降为次级「构成」行，未知仍省略、真实零仍显式。

## Capabilities

### New Capabilities

- `pack-deeds-evidence`: 展示面「做过什么」的派生证据读面——三路读数来源与可信分级、诚实空态、模板与运行实例的分离、证据到条目的归属。

### Modified Capabilities

- `pack-marketplace`: 市场卡片的五槽位把能力提升为主位、可得信号降为次级；详情把「你会得到/能力」前置并新增实绩段，规格书从固定第二屏降为「构成」折叠区。
- `agent-spec-sheet`: 共享规格书新增能力块与实绩块；团队编制段新增「模板能力 vs 运行实绩」双视，实绩只对运行实例呈现。

## Impact

- `web/src/components/packs/PackCard.tsx`（卡片层级）、`PackDetailPage.tsx` + `pack-sections.ts`（详情顺序与 deeds 段）、`AgentSpecSheet.tsx`（能力/实绩/团队双视）、新增 `DeedsSection` 及读数客户端。
- 服务端读面：一个按 pack/team 聚合的 deeds 投影（读自 bench 证据、fleet 报数、usage 聚合），匿名市场只给公开安全投影。
- 壹座与谦面共用组件，一处改动两面生效；不改变任何运行时契约（packId、技能名、MCP `registryName`、工具面声明、计费键）。
- 依赖在途的 `add-pack-bench-ability` 提供的 bench executed 证据；该变更未落地时 bench 一路按「尚无实测」降级。
