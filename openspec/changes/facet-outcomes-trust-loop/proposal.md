---
stories:
  - us-outcomes-freshness-trust
  - us-outcomes-cost-time-attribution
  - us-outcomes-continue-context-pack
  - us-outcomes-change-inbox
  - us-outcomes-rule-review-handoff
lane: deep
---

# Proposal: facet-outcomes-trust-loop — 产出物可信度 + 代价归属 + 上下文包 + 变化流 + 规则审阅交接

## Stories

- `us-outcomes-freshness-trust`
- `us-outcomes-cost-time-attribution`
- `us-outcomes-continue-context-pack`
- `us-outcomes-change-inbox`
- `us-outcomes-rule-review-handoff`

## Why（2026-12-25 第四轮本地迭代）

第三轮 `facet-outcomes-reuse-loop` 让产出物可读、可继续、可导出、可搜索，但产出视图仍缺“可信度与变化流”：

| 缺口 | 现状证据 |
|---|---|
| 卡片状态只看生成当时，文件后来被删除或外部修改仍显示“已产出” | `lib/conversation-outcomes.js` 的 `statusForKind` 只依据工具块判状态；outcome 投影不检查文件现状，只有点预览时才报错 |
| 产出级耗时/Tokens 没有展示，持续工作成本只取首会话 | `projectSessionOutcomes` 已算 `cost.durationMs`，但 `WorkspacePanel` 卡片只显示调用次数；workspace 汇总 `resource.cost` 仅在为 null 时取第一个会话值，多会话不合计 |
| “继续工作”提示词只有标题/路径/摘要 | `buildOutcomeContinuePrompt` 规则不带 diff、验证不带输出片段、记忆仅 300 字，也没有“发到当前会话”去向 |
| 持续工作只是合并列表，没有待处理与变化流 | 没有待确认规则/失败验证/缺失文件收件箱，没有“自上次查看以来”标记，轨迹里的 occurrence 不能回到原会话回合 |
| 规则审阅止于本地布尔台账 | 审阅接口已接受 `note` 但 UI 没提交备注；没有跨会话待审集中入口与审阅记录导出；确认状态容易被误读为已生效 |

## What Changes

1. **后端投影与路由**：
   - `lib/conversation-outcomes.js`：新增 `annotateOutcomeFreshness(projection, probe, checkedAt)`，按文件存在性/内容与最新 `diff.newText` 一致性/mtime 给出 `freshness.state = ok | missing | modified` 与 `checkedAt`；新增 occurrence `turnDurationMs`/`turnTokens`、outcome `cost.turnCount/turnDurationMs/tokens`；workspace `resource.costs` 按币种累加、同币种合计到 `resource.cost`，混币种 `cost=null`。
   - `facet/acp-chat.js`：`GET /api/acp-chat/outcomes` 对源/工作区投影用真实文件系统探测并标注 freshness（重新请求即重新核对）；审阅路由沿用 `note` 持久化，新增 `GET /api/acp-chat/outcomes/rule-reviews?cwd=&limit=` 返回工作区跨会话规则审阅记录（可选）。
2. **前端（`WorkspacePanel.tsx`、`AcpChatView.tsx`、`lib/acp-chat-client.ts`）**：
   - 卡片展示新鲜度徽标（正常不噪、缺失/外部修改显式提示 + 「重新核对」）、耗时/调用次数/所在回合 Token；资源条展示多币种成本。
   - 待处理收件箱 + 新变化（`facet.acpOutcomes.lastSeen.v1` 本地基线）+ 轨迹「打开原回合」跳转高亮。
   - `buildOutcomeContinuePrompt` 升级为上下文包（规则 diff 摘录、验证命令/结果/输出片段、记忆正文 1200 字、历史次数与来源）；卡片提供「继续工作」（新对话草稿）与「发给当前会话」（追加到当前会话草稿不切会话）。
   - 规则弹层增加审阅备注、`buildRuleReviewLedger` 审阅记录 Markdown 导出按钮；确认状态文案明确为「已确认（待发布，未生效）」，绝不写已生效。
3. **收口**：蓝图 v4（16 story）与 change 过 strict；单测/biome/build 全绿；本地 3220 Playwright stage8 实测并回归 stage5/6/7；记账、提交、推送 `gitee/main`，不发布、不归档。

## 本轮不做

- 不做规则发布/生效自动化与 RBAC 接入（只做审阅备注、跨会话待审队列、审阅记录导出与阶段文案）
- 不做 Orca 底层交互补齐（fork/rewind、PR/merge、commit 对比、编辑器搜索）
- 不做跨项目全局知识库、计费结算与预算控制
- 不做线上发布与 OpenSpec 归档