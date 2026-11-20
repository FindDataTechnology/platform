# Design — fix-unattended-ask-parks-turn

## 0. 先修桥，再补闸（两个原因，不能只修一个）

初版把原因判成「web 面没有等待窗」，那是**第二因**。真正让这 9 轮挂满 480 秒的是**第一因**：取消发给了错误的桥。

`collectTurn` 的取消注释自称覆盖 "scheduled task or worker slot — both use this collector"，但实现写的是 `ctx.dshBridge?.answerUserQuestion?.(...)`。worker 回合的 ask 活在 `worker.bridge` 的子进程里；cell 主桥没有那个 `askId`，按 first-wins 回 `{accepted:false}`，而结尾的 `.catch(() => {})` 把一切吞了。判据很硬：**9/9 行都是 `carrier=worker`**，cell 车道一例没有。

同文件里的 `cancelSession` 早就做对了，注释也写明了理由（"cancelling the primary would leave the round running … until it burned the full budget"）——所以这不是设计分歧，是**同一条纪律漏了一个出口**。修法照抄：新增 `answerQuestion` 选项，缺省回落主桥（cell 行为不变），worker 车道注入自己的桥。

两件必须一起做：

- 只修桥 ⇒ 「ask 到了 dsh-events、或采集器已撤、或用户关掉标签页走开」这三类形态仍然白烧。
- 只补闸 ⇒ worker 车道的 ask 根本不经过 dsh-events（采集器在更前面接走了），闸对它完全无效，而生产恰恰全是这种。

## 1. 判据选「有没有 viewer」，不选 source

排期轮（`source=cron`）是这次的实况来源，但**「没人能回答」的条件本身是「这个会话上没有 viewer」**：

- 用户开着会话看一眼就走 ⇒ 中断轮同样会挂满 480 秒，按 source 判漏掉它。
- source 要穿到 dsh 事件层：`member_turn_events.source` 写在 `server/routes/fleets-db.js`，而 `userQuestion/ask` 的处理点在 `server/dsh-events.js`，中间还隔着 worker 车道与 carrier 分支；穿一路参数只为做一个「有没有人」的判断，不值得。
- viewer 判据在宿主手里**已经现成**：`ctx.clients` 里每个 ws 带 `viewedSession`，`sendToViewers` 每次广播都在用它。

例外只有一个：bot 通道的问询**不会走到这个分支**（路由在更前面就把 bot 会话交给它们的 collector，注释写明了），所以这条闸不会碰 bot 的 10 分钟窗。

## 2. 宽限期：默认 90 秒，`0` 关闭

为什么要宽限而不是立刻结掉：刷新页面、切会话回来都在秒级；立刻结掉会让「用户正在看，只是刚刷新」的正当问询被平台抢答。

- 缺省 **90 秒**：远小于软停 480 秒（留足后续决策时间），又远大于一次刷新（约 1–3 秒）。
- `DSH_UNATTENDED_ASK_GRACE_MS=0` ⇒ 显式关闭这道闸，回到今天的行为。留这个口是因为「平台替人回答」是有争议的行为，出问题时一线要能一键退回。
- 负数/非数字按缺省处理（不静默关闸，避免拼错 env 名字把闸关掉还看不出来——这是本仓反复踩过的形态）。


## 3. 结掉的形式：**回答**，不是取消

两条通路都在协议里（`userQuestions/answer` 带 `cancelled: true` 或 `answers: [...]`）：

- **取消**会让工具调用以错误收场（`the user closed this question request`），模型看到的是「被拒绝」，很可能换一种问法再问一次——又一轮 90 秒宽限，且第二次仍然没人。
- **回答**让工具调用成功返回，正文就是平台要说的话。答案形状与客户端一致（`{ id, selected: [], custom: "…" }`），**不选任何选项**——平台不替主人做选择，只说明「没有人回答」并给出处置指引：

  > （无人值守）此刻没有人在看这个会话，这不是人类回答。不要在本轮再调用 ask_user_question；按现有事实与策略自行决定，并把未决问题写进本轮记忆，让主人事后能看到。

`selected: []` 是刻意的：合成一个选项值等于伪造主人的选择，把「没人答」伪装成「答了 A」。

## 4. 计时器要清的三处

| 时机 | 位置 | 动作 |
| --- | --- | --- |
| viewer 出现 | 计时器到点时**再查一次** `hasViewerFor` | 不清，靠到点复查（少一处状态同步） |
| 答案到达 | `server/ws.js` `answer_question` 分支（`accepted !== false`） | 清计时器（答案已在飞，别再造第二条） |
| ask 已结 | `server/dsh-events.js` `tool_end` 删 pending 处、`clear()` 处 | 清计时器 |

「到点再查一次 viewer」而不是「viewer 一连上就清」：后者要在 ws 的事件里加钩子，且 viewer 可能连上又走开（复查一次比追状态便宜）。

## 5. 反向自证（缺了它这条闸等于没装）

两半各一条，都实跑过：

- **宿主闸**：`scripts/test-user-questions-host.mjs` 的「无 viewer 到点结掉」那条。撤掉 `scheduleUnattendedResolve(ctx, sid, pending);` 这一行（只撤这一处，其余逐字）重跑 ⇒ **`pass 14 / fail 1`**，失败的正是它，另外四条（有 viewer / 宽限内出现 / 答案先到 / `0` 关闭）全绿。还原后 15/15。
- **桥注入**：`scripts/test-unattended-ask-lane.mjs` 的「worker 车道…不打主桥」那条。把注入三元表达式改回硬编码 `ctx.dshBridge` 重跑 ⇒ **`pass 1 / fail 1`**，失败的正是它，而「cell 车道回落主桥」那条照旧绿（证明两条断言各自独立，不是一起红）。还原后 2/2。

两条都做了「只撤一处、其余逐字」——同一时刻只让一个判据失效，才能说清是哪一处被抓到。

单测里还必须有一条正向的**行为**断言，而不是读源码：宿主闸那条断言 `answered[0].answers[0].selected` 为空数组（平台不替主人选项）+ `custom` 含「无人值守」；桥注入那条断言注入函数收到的载荷逐字等于 `{sessionId, askId, cancelled: true}`，且主桥调用数为 0。

## 6. 不做的事

- **不改任何舰队的提示词**：投研晨会集群那条暂时留着（它是真机教训的记录）。这条闸落地后它变成冗余，但删它要另一笔、且它没有害处。
- **不把 `ask_user_question` 从排期轮的工具面里摘掉**：按回合裁剪工具表是更大的面，且被看着的会话应当保留问询能力。
- **不回填存量 9 行**：它们如实记录了当时发生的事。

