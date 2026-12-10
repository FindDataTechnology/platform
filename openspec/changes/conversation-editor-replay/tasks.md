# Tasks

## 1. Spike：dsh 历史注入可行性（gate） ✅ DONE

- [x] 1.1 构造实验：新建 dsh session → 注入 2 轮历史（user/assistant 各一对）→ 提问「上一条我说了什么？」→ 验证回复体现前缀上下文 — **verify**: 实验脚本 + 输出证据落 `notes/2026-12-11-dsh-history-injection-spike.md`；结论 **NO**
- [x] 1.2 按 spike 结论定范围：**no** → 任务 4 降级为「仅 facet kernel session」，壹座路径在本 change 标 **BLOCKED** 并在 change 里记录原因「依赖 dsh 历史注入能力」 — **verify**: design Open Questions 更新为结论；tasks 范围同步

## 2. kernel fork 契约

- [ ] 2.1 `packages/facet-kernel/src/session.js` 增 `forkSession(sessionId, fromTurnId)` 契约：返回新 session 句柄 + 前缀历史 + lineage `{forkedFrom: {sessionId, turnId}}`；不支持历史注入的适配器返回结构化「不支持」 — **verify**: 契约单测（假适配器）：支持路径前缀完整、不支持路径 fail-closed（不返回空会话）
- [ ] 2.2 dsh 适配器实现：**标记为不支持**，返回结构化错误 `{ok: false, reason: "history_injection_not_supported"}` — **verify**: 单测断言返回结构化错误而非空会话

## 3. chat-kit 组件（两宿主单源）

- [ ] 3.1 `ForkableTurn`：轮 wrapper，hover/菜单出现「从此处重来」；无 Router 上下文可渲染，跳转能力经 props 注入（缺省无动作） — **verify**: RTL 测试：hover 出入口、点击回调触发、无 Router 渲染不炸
- [ ] 3.2 `VersionToggle`：原版本/新版本切换（受控 props：原轮/新轮 id + 当前显示） — **verify**: RTL 测试：切换回调、两版本内容可分别渲染
- [ ] 3.3 版本 bump chat-kit（minor，0.1.x → 0.2.0）+ 两宿主引用升级 — **verify**: 两宿主 build 过；chat-kit 自身测试绿

## 4. facet hosted 接线（仅 kernel session 路径）

- [ ] 4.1 `facet/session-routes.js` 增 `POST /api/session/:id/fork`（body: `{fromTurnId}`）：走 kernel `forkSession`，返回新 sessionId + lineage — **verify**: 路由测试：fork 后原 session 快照不变、新 session 存在、lineage 正确
- [ ] 4.2 `ConversationTranscript` 接入 ForkableTurn（轮级入口）+ fork 后把被 fork 轮输入预填进 composer + VersionToggle 在重跑后出现 — **verify**: 组件测试：fork 回调→composer 预填；重跑→toggle 出现

## 5. 壹座接线 — **BLOCKED: 依赖 dsh 历史注入能力**

- [ ] 5.1 `chat-history` session 记录增 `forkedFrom`（JSON + 索引列，无破坏性迁移） — **verify**: 迁移测试：旧记录无损；新记录字段可查
- [ ] 5.2 `ChatPage` 轮级 fork 入口（复用 chat-kit ForkableTurn）+ fork 会话的 lineage 显示（列表副行 + 对话头「来自 <会话> 第 N 轮」） — **verify**: 页面测试：fork 后列表出现来源行；点来源跳回原会话
- [ ] 5.3 编辑重跑走既有 prompt 通道（不重放前缀） — **verify**: 用例断言：fork 重跑只产生 1 次模型请求（前缀轮 0 次）

## 6. e2e 与收口

- [ ] 6.1 一条完整 e2e：fork 第 N 轮 → 编辑 → 重跑 → 对照切换 → 原会话未变（facet kernel session 路径） — **verify**: e2e 绿；原会话逐字节不变
- [ ] 6.2 `openspec validate conversation-editor-replay --strict` + 归档；主 specs 增 `conversation-fork-replay` — **verify**: 退出码 0；archived 目录存在

## Workflow follow-up

- 任务 1 的 spike 结论决定本 change 范围，先于一切实现；BLOCKED 标注用「依赖 dsh 历史注入」句话写清。
- chat-kit 版本 bump 后，11.6/11.7 的 component 迁移直接吃新版本，避免二次返工。
