# Proposal

## Why

上一轮只把**入口页**做到了“对人友好”，其余页面从未经过同一套审视。线上真机已能看到具体问题：市场 `#/packs` 首屏是「搜索框 + 一排骨架卡 + 大片空白」；领域 `#/domains` 的 “Read the solution →” 重复多次、层级偏平；详情面与登录工作面的文案、空态、节奏都没被审过。更关键的是：**谦面一半页面的组件是从壹座复用的**（市场、创作台、console/ui），没有一次共同的 refinement 会让两个宿主越长越分叉。这次要一次性把“所有可达页面”收敛到同一套手艺，并保证共享组件在两个宿主里都成立。

## What Changes

- **一次覆盖全部可达页面的精细化**：
  - 公开浏览面：`#/packs`（市场）、`#/catalog`（目录）、`#/domains`（领域）、`#/docs`（指南）；
  - 详情面：`#/packs/<id>`、`#/domains/<id>`、MCP/bench/本体图/素材画廊等深度视图；
  - 登录工作面：`#/mine`、`#/curate`、`#/fleets`、团队控制台、`#/studio`。
- **先系统审计，后逐页 refine**：先找跨页不一致（页头层级、容器宽度、列表列数、三态形状、动效词汇），再按页面类型分别做 `clarify/distill`（文案）、`layout/typeset`（层级与节奏）、`onboard`（空态与激活）、`polish`。
- **允许改共享组件**：`PackMarketView`、`PackDetailPage`、`AgentStudioPage`、`console/*`、`ui/*` 可改，但必须同时在谦面与壹座两个宿主验收，且不引入“只对谦面好”的分叉视觉。
- **surface brief 扩成多路由 + 双宿主**：现有 brief 只覆盖 `facet/web/index.html`；本次扩成覆盖全部路由与共享组件的契约，供 `impeccable context` 正确判路。
- **不换世界**：保持蓝白工作台 + 印章红 + 琥珀警示；无新色、无新字体、无新动效词汇。

## Capabilities

### New Capabilities
<!-- 无新能力：都是既有门面与地基行为的细化 -->

### Modified Capabilities

- `facet-platform`: 新增「市场首屏不是骨架空屏」「跨页一致性（页头/容器/列表/三态/动效）」「详情面可读性」「工作面空态给下一步」等要求；明确共享组件在谦面宿主的验收口径。
- `web-design-system`: 新增「为谦面精修的共享组件必须在壹座宿主同样成立」的要求——共享原语与 packs/studio/console 组件不得出现只在单一宿主成立的视觉或交互分支。

## Impact

- **代码**：`facet/web/src/*`（谦面自有页）、`web/src/components/packs/*`、`web/src/pages/AgentStudioPage.tsx`、`web/src/components/console/*`、`web/src/components/ui/*`（仅在确有共享缺陷时）。
- **设计契约**：`facet/web/DESIGN.md`（谦面表面）、`paas/DESIGN.md`（壹座 Night Workbench）两份同时约束；surface brief 扩展。
- **守卫**：`scripts/check-locales.js` 五语 parity、`scripts/test-facet-shell-labels.mjs`、`scripts/design-lint.mjs`、`web` typecheck/build。
- **发布**：一次出片，**两面验收**（facet.finddatatech.cloud + 壹座 Store 面）。
- **前置**：`facet-human-friendliness` 已上线，实施前先 `openspec archive` 它，避免两个 change 同时改入口页。
