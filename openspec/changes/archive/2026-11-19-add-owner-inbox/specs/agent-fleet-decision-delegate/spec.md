## MODIFIED Requirements

### Requirement: 角标只计需要主人的事项

应用入口「等你 N 件」角标 SHALL 只计 route=owner 的 open 条目；route=deputy 的条目 SHALL 计入常务岗自己的队列视图。主人 SHALL 可在管理面查看 deputy 队列（含裁决中/已裁决/跟踪中的问题单）。

**所有**展示该角标或等价计数的面 SHALL 采用同一口径（route=owner 的 open 条目），不得各自取全量或取含 deputy 的合计：应用入口徽标、舰队行/总览的未决数、舰队详情页的拍板按钮文案、拍板抽屉标题的计数，以及待办收件箱的徽标（openspec: owner-inbox）。任何一面若无法按该口径计算，SHALL 如实标注不可用，MUST NOT 回退成全量计数。

#### Scenario: 委托后角标下降

- **WHEN** 66 条 open 中 40 条路由 deputy 且尚未裁决
- **THEN** 主人角标计 26（route=owner），deputy 队列视图计 40

#### Scenario: 主人可收回委托

- **WHEN** 主人对一条 route=deputy 的条目选择收回（recall）
- **THEN** 条目转路由 owner 并计入主人角标，deputy 队列移除

#### Scenario: 抽屉标题与徽标同一口径

- **WHEN** 某舰队 26 条 open 路由 owner、40 条路由 deputy，主人打开该舰队的拍板抽屉
- **THEN** 抽屉标题的计数 SHALL 读作 26，与入口徽标一致；deputy 的 40 只出现在常务岗视图

#### Scenario: 计数不可得时不冒充全量

- **WHEN** 某一面无法按 owner 口径计算未决数
- **THEN** 该面标注计数不可用，MUST NOT 显示含 deputy 的全量数字
