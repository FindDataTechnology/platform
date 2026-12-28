# serious-social-room-scope-evidence Specification

## Purpose

为 serious-social 蓝图的 `us-zhiyu-room-scope`（一场一域——空间的内容与权限不越界）故事提供可执行验收契约：以 `gateway/zhiyu/*` 与 `gateway/fleet-room-bridge.js` 的真实房间作用域收口为验收对象，以 `scripts/test-serious-social-stories.mjs` 的 `acc-zhiyu-scope-1` 探针与 `scripts/test-zhiyu-room-scope.mjs` 的 loopback HTTP 测试为判据，锁住跨空间读面/写面互不可见、作用域只认 ACTIVE 席位与可复跑探针口径。

## ADDED Requirements

### Requirement: 两个独立空间之间的会话、成员与嵌入席位互不可见
存在两个独立空间 A 与 B 时，B 的成员对空间 A 的读面与写面 MUST 与「房间不存在」得到同一结果（404）且响应体不含 A 的任何内容（房间 id/标题、消息正文、成员或嵌入席位 id/ref、owner 邮箱）；B 的成员查询房间列表、话题板、通知与聚合指标 MUST 只覆盖自己所在（ACTIVE 席位或本人为 owner）的空间，A 的会话、成员与嵌入席位 MUST NOT 被计数或泄露，反向（A 的 owner 访问 B）同样不可见。

#### Scenario: B 的成员查询看不到 A 的任何会话/成员/嵌入席位
- **WHEN** 运行 `node scripts/test-serious-social-stories.mjs --story us-zhiyu-room-scope --scenario acc-zhiyu-scope-1`
- **THEN** 输出 `pass us-zhiyu-room-scope.acc-zhiyu-scope-1: …` 并退出 0；真实 loopback HTTP 下 A（owner + agent 席位 + 嵌入 guest 席位 + 机密会话）与 B（owner + 成员 carol）互相独立，carol 的 `GET /api/zhiyu/rooms` 只列 B 且不含任何 A 的标识；对 A 的读面（room 详情/messages/events/stream/meetings-open/widget/attachments-status/fleet-subscriptions）与写面（POST message/PATCH room/leave/takeover/remove/end）全部 404 且不泄露；`/api/zhiyu/topics?q=机密` 为空、`/api/zhiyu/notifications` 不泄露 A；`/api/zhiyu/metrics` 只计 B（rooms=1、guestMembers=0、members 为 B 的成员数）；反向 A 的 owner 只能列 A、访问 B 404

### Requirement: 空间作用域只认 ACTIVE 席位，退场/被移除的旧成员即刻失去访问
空间读面、订阅路由、投递机器面与会议机器面 MUST 以席位状态 `state === 'active'`（或 owner 身份）为准；已离开或被移除的成员即使仍在其他空间（B）持有有效席位，MUST NOT 继续列出或读取空间 A 的列表/详情/消息/订阅，MUST NOT 继续向 A 投递（403），MUST NOT 通过会议机器面读取 A 的会议发言（403），且 A 结束时 MUST NOT 向其发送纪要尾段；退订话题后话题板不再列出该话题。

#### Scenario: 退场成员在 B 仍活跃时也看不到 A 的任何入口
- **WHEN** 运行 `node --test scripts/test-zhiyu-room-scope.mjs`
- **THEN** `tests 2 / pass 2 / fail 0`；第二条测试中 dave 曾在 A 投递成功、离开 A 后（仍是 B 成员）`GET /api/zhiyu/rooms` 只列 B、`GET /api/zhiyu/rooms/<A>` 及 `/messages`、`/fleet-subscriptions` 均 404、capture-ingest 投递 403；被 owner 移除的 erin 同样失去 A 的列表与订阅、投递 403；会议机器面 `to-say` 对非成员 carol/dave 返回 403 且不泄露 A 的会议发言，A 的 owner 仍可读；A 结束时不向 dave 发纪要而向仍 ACTIVE 的 alice 发 1 条；dave 退出 A 的话题后话题板不再列出该话题

### Requirement: 故事场景判据以真实实现的可复跑探针为证据
`scripts/test-serious-social-stories.mjs` 对 `us-zhiyu-room-scope.acc-zhiyu-scope-1` SHALL 锚定 `gateway/zhiyu/*` 与 `gateway/fleet-room-bridge.js` 的真实作用域收口并真跑 `scripts/test-zhiyu-room-scope.mjs`；任一断言不成立 MUST 具名 fail 非零退出。change `acceptance.yaml` MUST 以 `command-succeeds` 绑定 `acc-zhiyu-scope-1`，且与蓝图 `links.changes` 双侧登记。

#### Scenario: 场景判据可复跑且声明校验通过
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs serious-social-room-scope-evidence` 与探针命令
- **THEN** 声明校验输出 `serious-social-room-scope-evidence: 1 scenario declaration(s) valid`，探针输出 `pass us-zhiyu-room-scope.acc-zhiyu-scope-1` 并退出 0