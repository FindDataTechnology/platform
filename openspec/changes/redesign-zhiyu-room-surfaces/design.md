# Design

## Context

见 `proposal.md — Why`。这里只记实现必须依赖的现状事实，均为 2026-11-25 实测：

**数据分布（房间 `zy_0abf5f80d114d07a42` 最近 300 条）**：
`system 211 / event 50 / human 25 / agent 14`。其中 `agent` 行里 `patrolLike = 0`——
巡检报数走的是 **system**，不是 agent。所以「主次」不是「对话 vs 运行」，是「事件 vs 发言」。

**报数行的 meta 已有什么**：`{ fleetId, bridge: "report", at, deepLink, delivery{form,ok,ack_*,idem,to} }`。
**没有**：岗位、窗口、维度、成败。这些在 meta 里不存在，只在 `content` 文本里。

**但结构化数据本来就在库里**：`POST /report` 收到的是
`{ metrics: {}, resources: {}, blockers: [], summary: "..." }`，
`db.appendReport()` 把 `metrics/blockers/resources/summary` 分开存。
是 `fleet-room-bridge` 在渲染 room message 时把它拍平成一段散文。

**`member_reports` 在这个部署里是空的（实测 0 行），而房间里有 151 条报数**：
那些报数的 `fleetId`（`fleet_1793411839219_jv6bm9` 工厂集群）不在本 pod 的 `fleets.db` 里
（那里只有「政策盯梢」「工单分诊」两台）。**写报数的实例与房间读面不共享一个库。**

**但结构化数据在桥进程手里**：`candidateFor()` 组装的 `cand.report` 已经包含
`{ at, memberTitle, summary, metrics }`，其中 `metrics` 的键就是「维度」
（由 `server/routes/fleets.js` 的 stream 构造：`for (const s of latest.slots) metrics[s.key] = value`）。
桥把它拍成 `content` 文本后，把 `metrics` 丢在了 `items` 里，没有写进 room message 的 meta。

**缺的只有 `blockers`**：`latestReport` 有，但 summary 流没带出来。

**既有 spec 已经要求过可分辨**：`zhiyu-room` 的 scenario「六类内容一眼可分」写着
「MUST NOT 把差异很大的东西压成同一档灰色小字」「事件行不会与对话气泡混同」。
**这条从未兑现**——渲染只有 `row.kind === "agent" ? 左 : 右` 两个分支，
system/event 全部落进「右」，穿上了人气泡的外衣。

## Goals / Non-Goals

**Goals**
- 系统行/事件行不再冒充发言（形态与事实一致）
- 报数的成败与阻塞项可一眼扫到、可只看异常
- 26 席的在场面板首屏可见真实成员
- 会议状态不离开房间就知道

**Non-Goals**
- 不改消息写入口径、per_stream 归属、回合路由、计费
- 不改历史保留期口径（本改动让系统行在保留期内更可读，不动保留策略）
- 不重做设计系统（令牌已健全：OKLCH + light-dark + 语义色）
- 不做房间列表页与访客嵌入页的重设计（只保证同一套骨架不破）

## Decisions

### D1: 结构化字段在写入房间消息时抄进 meta，不回查、不解析

**选择**：`fleet-room-bridge` 在写 room message 时，把 `cand.report` 里的真字段
（`memberTitle / metrics / blockers / at`）一并写进 meta。

**为什么不是回查**：实测证明报数的写入实例与房间读面**不共享一个库**
（`member_reports` 0 行，房间 151 条报数）。跨实例回查要先建寻址，成本远大于收益。

**为什么不是解析文本**：摘要措辞随岗位与场景变（现有样本里就有「窗口判定：UTC …」与
「Window 2（爬取健康）轮巡完成」两种写法），正则一脆，运行表就静静退化成猜。
而真字段本来就在桥手里——抄一份是零风险的。

**代价与接受理由**：meta 每行会变大（约几百字节）。这些行本身受保留期约束
（`zhiyu-room` 的「空间历史 SHALL NOT 无界增长」），且在保留期内它们要被反复读——
用一次写放大换每次读的准确，方向是对的。

**漂移风险**：meta 副本与 `member_reports` 可能不一致。可接受，因为报告一旦落库即不可变，
且读面**只**用 meta 副本、不混用两个来源——混用才会漂移。

### D2: 补 `blockers` 到 summary 流

`cand.report` 现在有 `{ at, memberTitle, summary, metrics }`，缺 `blockers`——
`latestReport` 里有，但 `server/routes/fleets.js` 构造 stream 时没带出来。

**选择**：在 stream 构造处补 `blockers`（截断到少量条目），bridge 再抄进 meta。

**理由**：`blockers` 是「哪一轮真出了问题」的唯一信号，也是运行表最该扫的东西。
现在它完全不可见。

### D3: 运行行的「维度」用 `metrics` 的键，不是摘要

`metrics` 由 `for (const s of latest.slots) metrics[s.key] = value` 构造——
**键就是维度名**（爬取健康 / 成本 / 缺发…），值是那一轮的读数。

所以「维度」是真字段，不需要从文本里拆，也不需要改外部岗哨。

**展示**：一行呈现「岗位 · 维度(来自 metrics 键) · 成败 · 时间」，展开看每个键的值与 blockers。

**多个键时**：一条报数可能带多个 slot。运行行以「有 blocker 的键」优先呈现，
其余折叠为「+N 项」。**不把整张 metrics 铺在一行里**——那又变成字墙。

### D4: 三分视图用一个筛选器，不做三个页面

一个 `全部 / 运行 / 事件 / 发言` 的分段控件，作用在同一个已加载的行集合上。

**理由**：spec 要求「筛选不改变可见范围，只改变呈现」。三个页面会诱使各页自己取数，
两处口径必然漂移（本仓已有先例：`facet` 成了「第五份清单」）。

### D5: 会议并入侧栏，`MeetingRoomPage` 降级为房间的一种视图

房间侧栏放一个会议状态块（状态 / 在场人数 / 是否在采集），点开进入完整会议视图。
`MeetingRoomPage` 保留但改为由房间视图承载，不再要求用户先离开房间。

**理由**：`zhiyu-room` 已要求「会议是房间的延伸形态」（见 `add-ai-native-meeting` 归档的
spec delta）。当前实现里两者是两套互不相识的页面，与这条相悖。

### D6: 状态色只用既有语义色，不新增色相

运行表的成败标记用 `--color-success` / `--color-destructive`，异常用 `--color-warning`。
**不引入新色相**——`zhiyu-room` 的「一盏蓝灯纪律」明令不得第二强调色，
且每个新色相都要在 light/dark 两套下重新验对比。

## Risks / Trade-offs

| 风险 | 缓解 |
|---|---|
| 回查让运行表多一跳请求 | 列表只用 meta 里的便宜信号（成败/阻塞计数），展开才取全文 |
| 旧行没有 reportId | 有 id 的走运行行，没 id 的退化为「系统行 + 摘要文本」——比现在好，不比现在差 |
| 冗余 `blockers:n` 可能漂移 | 报告落库即不可变；若将来报告可改，需同时更新计数（在写入处一次性做） |
| 三分视图让「全部」变慢 | 只对已加载行做前端筛选，不重新取数 |
| 改 `MeetingRoomPage` 可能破坏既有 e2e | 保留其 testid（`meeting-room`/`meeting-status`/`meeting-mic`/`meeting-leave`），只改承载方式 |

## Migration

无数据迁移。`reportId` 从新流入的行开始有；旧行原样保留，按退化形态呈现。
若要让旧行也享受运行表，需要一次性回填——**本 change 不做**，
因为旧行的报告 id 在 room message 里从未记录过，无法回填。

## Open Questions

1. `blockers: n` 冗余进 meta 还是每次回查？（倾向冗余，见 D3）
2. 「只看异常」是否也要覆盖 `delivery.ok === false`（投递失败）——
   那也是异常，但现在混在 delivery 里没人看。
3. 运行行的「维度」在数据里没有独立字段，来自 `summary` 文本。
   若要真字段，需要 `/report` 的调用方（舰队岗哨）在 metrics 里声明维度名——
   这属于外部写入方的改动，本 change 先用**摘要首句**作维度标签并注明这是兜底。