# dashboard 人性化需求（用户 12-12 18:30 交办，b7 转达，协调岗事实输入）

## 用户定性

「coding 方案最大的问题是只有命令行和 skills，不适合人查看；以后的构建者是 agents，
但人理解/管理系统开发是必要的。」——tide dashboard 要从数据投影升级为**为人组织的
界面**：回答「我现在该关心什么 / 产品做到哪了 / 系统最近在干什么 / 我该怎么介入」。

## 现状（b7 调研，实施直接引用）

1. 现有看板 = 数据投影不是界面：/api/tide/overview 波次列表、/api/tide/tasks 262 卡
   平表，FleetsView 渲染成单行 li。人看不出「现在该关心什么」。
2. tide-dashboard 蓝图 4 故事全是 pack 托管机制面，没有一条覆盖「人如何理解系统」——
   蓝图缺口，先补故事（蓝图升 v4）再实施。
3. 数据面已够富：task_ledger/task_events/wave_reviews/session_budget/蓝图 board。

## 新故事五条（提案岗转正时逐条成文）

- us-human-attention-queue：一屏「我现在该关心什么」——failed（判词摘要+恢复路径）>
  blocked（缺什么）> 待裁决 > 在跑进度。可展开到事件时间线。
- us-story-panorama：44 故事全局视图（按领域分组热力网格，钻到详情：关联 change/
  证据/判词）。
- us-agent-activity-timeline：按时间轴的 agent 活动流（岗位/change/gate 判词/tide ask
  轮次），可过滤。
- us-human-intervention：看板发起介入——对 failed/blocked「要求返工」（drive --rework）
  或「追加指令」（tide ask）。仅 local 模式。
- us-board-reads-are-honest：每个数字注明来源与新鲜度；投影失败显 ErrorState 不显假零。

## 约束

只读公开数据面；人介入动作仅 local 模式；纯静态前端；不动 console.blocks 七块语义。
新故事+change 挂 tide-dashboard 蓝图，links 双侧登记。

## b7 验收口径（写进 change 的 acceptance）

① 先故事后实施（蓝图 v4 strict 过再立 change）；② 判据对真实数据触发（attention
排序在现存 blocked/failed 上验次序）；③ 诚实读面（ErrorState/空态/新鲜度缺一打回）；
④ 人介入有真端点证据（真点一次 rework/ask 落台账事件）；⑤ b7 真浏览器验收。

## 载体

新 change `add-human-tide-board` 挂 tide-dashboard 故事；三卡：数据面（三端点+诚实性）
→ 前端（三视图+介入按钮）→ 验收（真数据+真浏览器）。试点视图：attention queue
（最高频人机接触面）。

## 巡检补充（7e 18:35，安全红线必须先落）

1. **us-human-intervention「仅 local」是判据陷阱**：local 鉴权=loopback 免登录 owner@local；
   非 loopback 绑定（或暴力 0.0.0.0）下「仅 local」= 公网无鉴权 RCE 面（rework/ask 都能
   触发 agent 会话）。验收必须带负例：**非 loopback 绑定时该面 404/401、绝不渲染按钮**。
2. **honest-reads 判据先落**：每个数字带「来源+采样时间+失败 ErrorState」；judge=停掉
   ledger 进程看它诚实报错而非显示 0。attention-queue 的排序输入本身就是读面，两故事
   acceptance 同时覆盖。
3. **F18 规则**：故事 links.repos 非空则 links.changes 必须指向真实 change
   （add-human-tide-board 本身），否则 strict 红。
