## 1. 会话作用域（数据与判定）

> **2026-11-20 治理复核：剩最后一项，阻塞类型 = 等真机。** 需在测试房用两个真身份发问，断言回答不含对方数字
> 该项未完成不是因为被遗忘，是因为它**必须**在真实环境/真人参与下完成。本 change 保留在途。

- [x] 1.1 加性迁移：`zy_rooms.session_scope TEXT` + `zy_rooms.context_window INTEGER`，默认 NULL。验证：迁移可重复执行；旧行得 NULL；`PRAGMA table_info` 见两列。
- [x] 1.2 `roomContextId` 增加发言人维度，**只在 `per-sender` 时追加**：`shared` 得到 `room:<id>:<seat>`（与今天逐字节相同），`per-sender` 得到 `room:<id>:<seat>:<senderRef>`。验证：红证——断言 shared 路径的字符串与改动前完全一致（把追加改成无条件，该断言立刻红）。
- [x] 1.3 指挥官的 contextId 同样跟随作用域后缀（否则它会把甲的意图带进乙的回合）。验证：单测断言 per-sender 下两个发言人得到两个不同的指挥官 contextId。
- [x] 1.4 房间创建/更新接受 `sessionScope`，非法值 400；默认 NULL。验证：三例（省略→NULL、`shared`、`per-sender`、非法值拒绝）。

## 2. 作用域在回合里的落地

- [x] 2.1 `runTurn` 用作用域感知的 contextId。验证：单测——per-sender 房里甲的问题与乙的问题落到两个 sessionId；shared 房里两人落到同一个。
- [x] 2.2 私窗与指令回合沿用同一规则（它们也是「某人对座席说话」）。验证：私窗在 per-sender 下不与公开回合串味。

## 3. 窗口的诚实性

- [x] 3.1 窗口口径三层可配（房间 > env `ZHIYU_ROOM_CONTEXT_WINDOW` > 40）。验证：改 env 后下一轮即生效；房间覆盖 env。
- [x] 3.2 两段拼接：最近 N 条 ∪ 本次发言者自己的最近 K 条，按 seq 归并去重。验证：单测——构造「甲发了 3 条、他人 40 条把窗口挤满」，断言甲那 3 条仍在。
- [x] 3.3 截断时提示词含明确标记（「更早的对话不在你的上下文中」）。验证：单测断言该串只在真的被截断时出现，未截断时不出现（红证：恒加上去，未截断那条测试失败）。
- [x] 3.4 标记文案五语。验证：`npm run check:locales` 绿。

## 4. 界面

- [x] 4.1 房间设置面板暴露会话作用域（共席 / 每人一份），带一句人话解释两者差别。验证：切换后房间行确实变了；重新打开面板回显当前值。
- [x] 4.2 历史超出窗口时，房间页给一行轻提示（不打断阅读）。验证：构造超窗房间，提示出现；未超窗时不出现。
- [x] 4.3 置顶/说明「本房额度是全体共享的」（per-sender 不改变计费口径）。验证：面板文案存在。
- [x] 4.4 五语词条。验证：`npm run check:locales` 绿。

## 5. 验证与上产

- [x] 5.1 全量 zhiyu 套件 + 新增测试。验证：全绿；列出新增文件。
- [x] 5.2 `npm run check:locales`、`biome check`、`npm run web:build`。验证：命令输出。
- [x] 5.3 出片并滚四份同片 tag。【闭环，但翻了一次车：第一片 32992e6 构建/relay/pod/healthz 全绿而镜像里没有改动（store.js 1433 行 vs 提交的 1470 行）——`git push` 与 `make-public-snapshot` 串在一条命令里，快照读了旧树。重出 1aecb72（digest 86499b25c），pod 内 `grep -c session_scope` = 4 后方才认账。】
- [ ] 5.4 生产验收：①把测试房设为 per-sender，甲问「预算一百万」，乙问「你知道我的预算吗」，断言乙的回答不含该数字；②同一个人跨两轮仍记得；③窗口标记在超窗房间出现。
- [x] 5.5 回归确认。【闭环：升级前记下旧版字符串 `room:${roomId}:${member.ref}`；升级后在**生产镜像内**跑真实 `roomContextId`，senderRef 为 null 时返回 `room:zy_demo:product-advisor`，与旧版逐字相同；per-sender 下两人分别得 `...:alice@x` / `...:bob@x`。现有房间行 session_scope 全为 null。】

## 归档豁免

归档豁免：2026-11-21 归档时任务正文未随实施回勾，未逐条复核；行为证据见归档提交 f731ba4e9
