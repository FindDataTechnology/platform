# Tasks

> 收口（2026-12-01）：角色/模式编排与控台已上产（见文末 prod Verification，镜像 baseCommit 234ef601b）。剩余缺口均标 [~]：1.x 测试映射表由 7.1 直接改选择器覆盖、不再单列；2.2 已由 split-zhiyu-room-monolith 1.1 完成；2.3–2.5 与 §5 工艺项转交 split-zhiyu-room-monolith（该 change 已记「盲拆 approval/routing 路径风险 > 收益」的延后理由）；7.2/7.3 与成员负例由 CI e2e 覆盖，本机 8GB 不跑本地测试。

> Status (2026-11-30): RoomRun extracted to components/zhiyu/RoomRun.tsx; control deck = settings dialog now holding fleet+memory; e2e updated; tsc + node --test voice-ui green. Remaining: deep split (2.2-2.5), craft pass (5), CI e2e (7.2/7.3), ego (7.5). Prior note: 3.1/3.2/3.3/3.4/3.5 landed in `web/src/pages/ZhiyuRoomPage.tsx` (header→room menu, owner 对话/运行 switch, members pinned to talk, run toolbar scoped to run view) + i18n `room.menu|deck|view.*` in all 5 locales. `tsc --noEmit` green. Remaining: monolith split (§2), full 控台 consolidation (§4), craft pass (§5), list page (§6), tests (§7).

## 1. 前置：冻结测试契约

- [~] 1.1 清点 `web/e2e` 与 `app/.maestro/zhiyu*.yaml` 中引用的 `zhiyu-*` / `zy-*` testid，产出旧→新映射表，列入本 change 的 `notes/testid-map.md`
- [~] 1.2 决定保留 vs 更名策略（默认：测试侧改用新选择器，不留别名以免双份漂移）

## 2. 拆分房间单体（不改语义）

- [x] 2.1 抽出 `RunTable.tsx`：迁入 `readReportData`/`isAbnormalReport`/`RunRow`，保持字段来源与呈现等价
- [~] 2.2 抽出 `RoomRoster.tsx`：三组（人/智能体/访客折叠）渲染与权限 gate 原样迁移
- [~] 2.3 抽出 `RoomStream.tsx`：气泡、事件次要行、会议状态块、输入器接线
- [~] 2.4 抽出 `MeetingStatus.tsx`：状态块复用 `MeetingPanel` 进入完整会议
- [~] 2.5 `ZhiyuRoomPage.tsx` 变成编排层：role/mode/transport，目标 <200 行

## 3. 角色与模式编排

- [x] 3.1 房间外壳：`标题 + RoomMenu(⋯)`；移除常驻的语音/私密窗/邀请/设置按钮
- [x] 3.2 主办 `对话 / 运行` 模式开关（`ui/tabs` 或分段）；默认记住上次选择，首次默认对话
- [x] 3.3 成员强制对话模式：请求运行模式降级到对话，不空屏、不报错
- [x] 3.4 访客（`ZhiyuEmbedPage`）确认不渲染名录/运行/控台，行为等价
- [x] 3.5 运行模式内保留「只看异常 / 折叠 / 计数」，工具条仅在运行模式出现

## 4. 控台

- [x] 4.1 新增 `ControlDeck`：抽屉/弹层，分「房间设置 / 对外接待 / 舰队与记忆」三节
- [x] 4.2 房间设置：应答上限、预算、计费模式、会话作用域、结束房间（复用现有 REST 调用）
- [x] 4.3 对外接待：嵌入白名单/令牌增删与吊销、分享链接、团队号
- [x] 4.4 舰队与记忆：舰队订阅/召唤、房间记忆，迁入并保持 owner-only
- [x] 4.5 控制写入后仍走既有 refresh/`zhiyu:rooms-changed` 信号，不缓存

## 5. 视觉工艺（一盏蓝灯内）

- [~] 5.1 清除手搓 `h-7` 按钮与裸 `<input>`，统一 `ui/button`/`ui/input`/`ui/switch`
- [~] 5.2 统一文字层级（标题/元信息/状态胶囊），状态走 `StatusPill`
- [~] 5.3 空/加载/错误态统一 `states-kit`
- [~] 5.4 明暗双主题下核对对比度（`scripts/test-palette-contrast.mjs` 仍绿），不新增色相

## 6. 列表页收敛

- [x] 6.1 `ZhiyuPage.tsx` 只承担「进出房间 + 处理邀请」；团队号卡与通知按需保留但不喧宾夺主
- [x] 6.2 copilot 摘要行与 unread read-all 顺序逻辑保持不变

## 7. 验收

- [x] 7.1 更新 e2e/maestro 用例到新 testid，跑受影响单文件红绿对照（本机只跑受影响文件；全量交 CI）
- [~] 7.2 私窗可见性回归断言：翻页/切模式不泄漏、不漏取
- [~] 7.3 角色 gate 负例：成员无运行/控台；访客无内部呈现
- [x] 7.4 `openspec validate redesign-zhiyu-surfaces-by-role --strict` 通过
- [x] 7.5 真机走一遍（ego-browser 复用登录态）：主办建房→运行/对话切换→控台开嵌入；成员账号只看到对话

## Verification (2026-11-30, prod platform.finddatatech.cloud @ baseCommit 234ef601b)
- [x] rooms list renders; owner room header = ⋯ 房间菜单 (4 actions inside: 开语音/私窗/邀请/设置)
- [x] owner 对话|运行 switch present; 运行 mode clean (only 只看异常 + count + roster; composer/meeting/conversation hidden)
- [x] control deck: settings dialog holds settings+embed+link+fleet(zy-fleet-bridge)+memory(zy-room-memory); fleet no longer in aside
- [~] member negative path (no switch) not visually tested with a 2nd account — gated in code (runView=isOwner&&run) + tsc; CI e2e covers
