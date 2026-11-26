# Proposal

## Why

智语房间现在 87% 的消息是 system/event 行（实测最近 300 条：system 211、event 50、human 25、agent 14），
但界面只按 `kind === "agent"` 分左右——**所有 system/event 都穿上人气泡的外衣**，一条「会议已结束」
长得和你亲手打的那句话一模一样。这是界面对「谁说的」撒谎，而智语 lane 的其他部分（per_stream 归属、
needs_confirmation）一直在保证这件事准确。

同时那 161 条舰队报数是有语义的工作汇报（岗位/窗口/维度/成败），却被拍平成散文塞进聊天流，
既读不动也筛不了；`blockers` 这个「哪一轮出问题了」的唯一信号完全不可见。26 席的在场面板里
13 个是测试残留访客，真实成员被稀释。

## What Changes

- **修说谎**：system/event 不再渲染成人气泡；系统事件走细时间轴，工作汇报走运行表
- **报数带 id 回查**：`fleet-room-bridge` 在消息 meta 上写入 `reportId`，房间按 id 回查
  `db.appendReport` 已存的结构化 `metrics/blockers/resources/summary`，**不解析文本**
- **运行表**：一行一条（岗位 · 窗口 · 维度 · 成败 · 时间 · 展开），`blockers` 非空即高亮异常，
  同类自动折叠；可只看异常
- **在场分组**：人类 / 智能体 / 访客三段，访客默认折叠
- **会议并入侧栏**：房间内一个会议状态块（进行中/人数/静音态），点开才是完整会议视图；
  `MeetingRoomPage` 从孤岛改成房间的一种视图
- **两档密度**：运行表紧凑、发言宽松，一个开关切换「全部 / 运行 / 事件 / 发言」

## Capabilities

### New Capabilities
- `zhiyu-room-surface`: 空间视图如何呈现三类内容——工作汇报、系统事件、人机对话——
  以及在场成员如何分组。管的是「同一份房间数据，按性质给出不同密度与容器」，
  不是某个具体组件。

### Modified Capabilities
- `zhiyu-room`: 修改「站内 SHALL 提供：空间列表、空间视图（消息流含发送者归因与流式呈现）、
  在场面板…」一条——发送者归因现在只是「有署名」，要求扩展为「按性质分容器，且系统行
  MUST NOT 以发言人形态呈现」。
- `fleet-room-bridge`: 增加一条——落到空间里的报数行 SHALL 携带可回查的报告标识，
  使结构化字段（metrics/blockers）可被读面使用，而不是只能读拍平后的摘要文本。

## Impact

- `web/src/pages/ZhiyuRoomPage.tsx`（1433 行，主改动）、`web/src/pages/MeetingRoomPage.tsx`、
  `web/src/components/zhiyu/MeetingPanel.tsx`
- `gateway/fleet-room-bridge.js`（meta 加 `reportId`，一处）
- 新增只读接口：按 reportId 取一份报告的结构化字段
- 既有约束必须遵守：`zhiyu-room` 的「一盏蓝灯纪律」（不得同屏多盏蓝、不得第二强调色）
  与「空间历史保留期」（本改动让系统行在保留期内也变得可读，不改保留口径）
- 不动：消息写入口径、per_stream 归属、回合路由、计费