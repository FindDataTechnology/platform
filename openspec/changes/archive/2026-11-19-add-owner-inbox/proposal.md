## Why

七条「等人批」的车道各自长在自己的页面里：舰队拍板（`/fleets` → 抽屉）、配置改动提议（同一抽屉里的一个 JSON textarea）、待填表输入请求（`/fleets` 的团队总览里一格）、技能候选与人格修订（`/tuning`）、团队调用授权（舰队页弹窗）、迭代铸版链、报数 digest 订阅。它们共享同一套纪律（提议≠生效、评测是证据、人批终闸），却没有共享任何一个入口。

后果是可测的：主人在做别的事时，除舰队拍板外没有任何一条会提醒他；角标只覆盖其中一条；多舰队时必须逐支点开才知道今天有没有事；而**批准前看不到后果**——`decision_items.detail`（改动摘要 + dry-run diff + settlement spec）服务端一直在存、一直在返回，但客户端类型里没有这两个字段，任何界面都不渲染它，于是配置改动与承载变更实际上是盲批。

## What Changes

- 新增**待办收件箱** `/inbox`：一次读取聚齐所有等人批的车道，每行回答四件事——哪条线/哪个舰队/哪个岗位、类型与严重度、**批准后会发生什么**（服务端按 `itemType` 生成，不采信 agent 自述）、可用动作。动作仍调各车道既有端点，不新增任何写入路径。
- 收件箱分两个页签：**等你**（open，需人裁定）与**在途**（已批未送达 / 已送达未执行 / 投递失败），后者回答"我批了，后来呢"。
- **计数口径统一**：所有显示「等你 N 件」的面（侧栏、舰队详情按钮、审批抽屉标题、收件箱徽标）一律计 `route=owner` 的 open 项；deputy 的数单独显示在常务岗视图。修掉现在三处不同口径的缺陷。
- **`detail` 上读面**：`DecisionItem` 补 `itemType`/`detail`，收件箱与审批抽屉渲染改动摘要与 dry-run diff。
- **评测改为落库即排队**：技能候选与人格修订候选不再需要人点「评测」——候选落库后自动进入既有评测队列（受既有每人日预算与去重闸约束）。人只做终审（接受/驳回），且「未评测」依旧不等于通过。
- **批量处理**：客户端逐条调各自端点、逐条回执；服务端不新增批量写入路径。「每条仍是一次独立可审计的裁定」这条不放松。
- **三端同时上线**：读模型与动作分发进 `packages/core` 共享；web 侧栏新增 standalone 入口；Expo app 新增「待办」tab；小程序新增待办页。三端同一形状、同一动词。
- 任何一条车道读失败只降级该车道那一组（错误说明），不省略、不填 0。

## Capabilities

### New Capabilities
- `owner-inbox`: 跨车道待办聚合读面——单次读取返回所有等人批的条目（含批准后果与被批注过的结构化证据）、分页签（等你/在途）、可执行动作清单、逐车道降级，以及三端共享的同一读模型与批量回执语义。

### Modified Capabilities
- `app-navigation`: 导航新增 standalone 的 `inbox`（待办）入口，工厂预设的可见入口数与顺序随之更新；`/inbox` 路由与深链。
- `sidebar-nav-families`: standalone 入口集合由「chat 与 tasks」扩为「inbox、chat 与 tasks」；family 数量仍为四个。
- `agent-fleet-decision-delegate`: 「角标只计需要主人的事项」扩到**所有**展示该角标的面（舰队详情按钮与审批抽屉标题当前计的是 owner+deputy 全量），并规定收件箱徽标同一口径。
- `skill-self-evolution`: 技能 A/B 评测门由「人点触发」改为「候选落库后自动排队评测」；人保留接受/驳回终审，未评测仍不得视为通过。
- `persona-self-evolution`: 同上，人格 A/B 评测门改为落库即排队。
- `mobile-app`: tab 壳新增「待办」tab（并补齐与现网一致的智语 tab），承载收件箱的等待/在途两页签与裁定动作。
- `miniprogram-client`: 新增待办页，读同一聚合端点，按小程序能力降级渲染（无 diff 渲染时以结构化文本呈现改动摘要）。

## Impact

- 服务端：新增 `GET /api/inbox`（只读聚合）与一个车道分发表；`server/routes/fleets.js` 两处计数改用 `countOwnerOpenDecisions`；`server/skill-evolution-routes.js` 与 `server/persona-evolution-routes.js` 的 propose 路径追加评测入队。无 schema 迁移，无新表。
- 客户端：`packages/core`（新读模型 + 动作分发）、`web/`（新页面 + 侧栏入口 + 修三轮计数 + 抽屉渲染 detail）、`app/`（新 tab）、`miniapp/`（新页面 + 入口）。
- 既有面：舰队审批抽屉保留（舰队作用域的深视图），但不再是唯一的拍板入口；`/tuning` 保留，评测按钮退化为「重跑」。
- 纪律不变：委托的不可委托类别（config-change/人事/花费）、判例三级分级、自动提案永不直接生效。
