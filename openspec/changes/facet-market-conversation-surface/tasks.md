# Tasks

## 1. 会话 client

- [x]1.1 新增前端会话 client：按配置打 C3 托管端点（默认）或 C2 本地网关；支持 BYOK provider 透传。
- [x]1.2 流式 delta 接入渲染；结束/错误结构化收尾。

## 2. 页内窗口

- [x]2.1 `ConversationTranscript.tsx` 从"读壹座 store"改为"接会话 client"，消掉 store shortcut。
- [x]2.2 `facet/web/src/App.tsx` pack 详情页 `onOpenChat` 改为页内开窗（挂 conversation-window ChatKit + client），保留次级"去壹座"链接。
- [x]2.3 `/t/<slug>` 分享页同步接入。

## 3. 诚实降级

- [x]3.1 端点不可达 / 未登录 / 无 provider 三态如实显示 + 下一步，不渲染假对话。
- [x]3.2 匿名档位按 WindowSession 注入，额度不可得不伪造。

## 4. 验收

- [ ] 4.1 谦面 pack 详情页内嵌窗口与某 agent 跑通一轮，与壹座外窗同形（仅强调色不同）。
- [x]4.2 无 provider 时显示两条路径，不跳转、不假绿。
- [x]4.3 `openspec validate facet-market-conversation-surface --strict` 通过。
