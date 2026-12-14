# Tasks — fix-cold-open-stuck-skeleton

## 1. 前置核查（守卫收窄前必须确认没有别人依赖旧语义）

- [ ] 1.1 grep 全仓 `m.current` / `\.current` 在 chat-store 与 web 侧的消费方，
      列出所有依赖「sessions 帧把视图拉回 live session」的路径
- [ ] 1.2 逐条确认：断线重连走的是 `switch_session resync`（server 侧 never-navigate），
      不读 `current`；多标签/多设备同步若依赖 `current`，记录并写进 design 的 Risks
- [ ] 1.3 确认 `pendingNewSession` 与 `isNewChatArrival` 的交叉分支在 goal 改动后
      顺序不被破坏（`isNewChatArrival` 判定必须仍在 targetId 判定之前）

## 2. store 守卫

- [ ] 2.1 `packages/core/src/store/chat-store.ts` `case "sessions"`：
      `currentSessionId` 在 `pendingSession || pendingNewSession` 时保持原值
- [ ] 2.2 同文件 `case "session_loaded"`：apply 判定的比较基准改为
      `pendingSession ?? currentSessionId`（`isNewChatArrival` 分支先行）
- [ ] 2.3 两处改动各留一行注释写清「为什么是这样」（列表帧不是视图指令 /
      判定基准是切换目标）

## 3. 回归测试（确定性复现，不依赖真 cron）

- [ ] 3.1 新增 e2e：`switch_session(Y)` → 注入 `sessions{current: X≠Y}` →
      注入 `session_loaded{id: Y}`；断言骨架屏消失、该会话转写出现、
      `currentSessionId === Y`
- [ ] 3.2 新增 e2e：`switch_session(Y)` → 注入外来 `session_loaded{id: Z}` →
      注入 `sessions{current: Z}` → 注入 `session_loaded{id: Y}`；
      断言 Z 只进缓存（视图不替换），Y 最终落定
- [ ] 3.3 新增 e2e：`new_session` → `sessions{current: 其它}` → 结构性的
      空 `session_loaded`（`isNewChatArrival`）；断言新建握手仍被消费、
      `pendingNewSession` 清零
- [ ] 3.4 对照测试：无 pending 时 `sessions{current: X}` **仍然**更新视图
      （证明 D1 的收窄没有扩大到正常路径）

## 4. 验收

- [ ] 4.1 `node --test` / `pytest`（按仓库既有前端测试入口）全绿
- [ ] 4.2 真机复现脚本：在 cron 活跃时段冷开深链 10 次，0 次停在骨架屏；
      并把脚本与输出留档到 change 的 evidence
- [ ] 4.3 `openspec validate fix-cold-open-stuck-skeleton --strict` 通过

## 归档豁免

归档豁免：2026-11-21 归档时任务正文未随实施回勾，未逐条复核；行为证据见归档提交 07c3a17e3
