---
stories:
  - us-outcomes-memory-readable
  - us-outcomes-continue-work
  - us-outcomes-digest-export
  - us-outcomes-findable-attributed
lane: deep
---

# Proposal: facet-outcomes-reuse-loop — 记忆可读 + 从产出继续工作 + 产出简报 + 搜索与归属

## Stories

- `us-outcomes-memory-readable`
- `us-outcomes-continue-work`
- `us-outcomes-digest-export`
- `us-outcomes-findable-attributed`

## Why（2026-12-25 第三轮本地迭代）

第二轮 `facet-outcomes-consume-loop` 已让文档/看板/规则/验证可消费，但产出视图离“对未来和持续工作有高价值的产出物”还差四步：

| 缺口 | 现状证据 |
|---|---|
| 记忆产出只有“已记录”，读不到内容 | `WorkspacePanel.tsx` 仅对 document/dashboard 提供预览按钮；memory 卡片只有摘要，文件记忆和工具写入正文都不可读 |
| 产出物只能看，不能直接带到下一步工作 | 卡片没有“继续工作”入口；用户想去新对话接着做，只能重新建会话并手抄路径和上下文 |
| 产出价值无法带出视图 | 没有导出/复制入口，交接或汇报只能截图或逐条抄；规则状态与资源消耗无法一次带走 |
| 产出多了找不到，持续工作归属不清 | 产出视图没有搜索框；持续工作合并多会话后只显示“N 次出现”，看不出背后有几个会话 |

## What Changes

1. **后端投影**：`lib/conversation-outcomes.js` 为 memory 产出派生可读正文 `memoryContent`（文件类取最新 diff 新文本，工具类从 rawInput 抽取 content/text/memory 等字段，限 4000 字符并标 `memoryContentTruncated`），随 occurrence/outcome 返回；不新增存储、不改 API 路由。
2. **前端产出视图**（`WorkspacePanel.tsx`、`AcpChatView.tsx`、`lib/acp-chat-client.ts`）：
   - 记忆卡片「查看记忆」弹层：有路径读最新文件渲染，无路径展示 `memoryContent`，缺失/不可读明确报错
   - 卡片「继续工作」：新建对话草稿并预填产出上下文提示词（不自动发送、不动已有会话草稿），草稿随现有草稿持久化；规则/验证提示词带状态边界
   - 工具栏「复制简报」：按当前范围生成 Markdown 简报写入剪贴板（纯函数 `buildOutcomesDigest`），按钮显示已复制
   - 搜索框按标题/路径/摘要/最近变更/来源会话/命令实时过滤主区与实现细节；持续工作卡片显示去重会话数
3. **收口**：`docs/fix-log.md` 记账；单测/biome/build 全绿；本地 3220 Playwright stage7 实测并出截图；提交推送 `gitee/main`，不发布。

## 本轮不做

- 不做规则确认回写规则发布/RBAC 生效链（仍只记人工确认台账）
- 不做产出物置顶/收藏与跨项目知识库
- 不做运行中逐 token 实时产出刷新
- 不做线上发布与 OpenSpec 归档
