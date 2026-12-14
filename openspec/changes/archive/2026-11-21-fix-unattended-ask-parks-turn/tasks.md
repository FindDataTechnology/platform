# Tasks — fix-unattended-ask-parks-turn

> 判据：排期回合不再因为「问了没人答」烧掉整轮预算。每条都写明怎么验、以及撤掉闸会不会红。
> 两个原因各占一半，**先修桥（§1）、再补闸（§2）**——只修一个都还在烧预算（见 design.md §0）。

## 1. 结构性修复：取消走这一轮自己的桥

- [x] 1.1 `collectTurn` 增 `answerQuestion` 选项，缺省回落 `ctx.dshBridge?.answerUserQuestion`（cell 车道行为不变）；worker 车道注入 `(p) => worker.bridge.answerUserQuestion(p)`，与既有 `cancelSession` 同形。**验证**=`scripts/test-unattended-ask-lane.mjs` 2/2（注入的桥收到 `{sessionId, askId, cancelled:true}`、主桥零调用；未注入时回落主桥且语义不变）
- [x] 1.2 **不再吞错**：`{accepted:false}` 打 `[cron] unattended ask not cancelled (unknown to that child) session=… askId=…`，抛错打 `[cron] unattended ask cancel failed …: <原因>`。**验证**=同一套件「cell 车道」那条即打出该 warn（旧代码 `.catch(() => {})` 什么都看不见）
- [x] 1.3 **反向自证**：把注入三元表达式改回硬编码 `ctx.dshBridge`（只改这一处、其余逐字）⇒ **`pass 1 / fail 1`**，失败的正是「worker 车道…不打主桥」，而「cell 车道回落主桥」照旧绿；还原后 2/2

## 2. 宿主侧闸：没人看得到就问不到

- [x] 2.1 `server/context.js` 增 `hasViewerFor(sessionId)`：遍历 `ctx.clients`，`viewedSession === sessionId && readyState === OPEN` 即真。**验证**=`test-user-questions-host.mjs` 里「有 viewer / 无 viewer」两态各断言一次
- [x] 2.2 `server/dsh-events.js` 的 `userQuestion/ask` 分支：广播之后，若 `!hasViewerFor(sid)` 起宽限计时器；到点**再查一次** viewer，仍无则以显式无人值守答案结掉（`answers: [{ id, selected: [], custom: 文案 }]`，每条问题一条），并打 `[dsh] unattended-ask resolved session=… askId=… graceMs=…`。**验证**=实测日志 `[dsh] unattended-ask resolved session=cron-unattended askId=a-unattended graceMs=40`
- [x] 2.3 清理三处：`tool_end` 删 pending 处、`clear()` 处、`server/ws.js` 的 `answer_question` 被接受处。**验证**=「答案先到只发一条」用例断言 `answerUserQuestion` 未被再调用
- [x] 2.4 env `DSH_UNATTENDED_ASK_GRACE_MS`：缺省 90000；`0` 关闭；负数/非数字按缺省（拼错 env 不许静默关闸）。**验证**=`0` 时无 viewer 用例**不**产生任何合成答案，且 ask 保持 pending
- [x] 2.5 扩 `scripts/test-user-questions-host.mjs` 五条：无 viewer 到点结掉 / 有 viewer 不结 / 宽限内 viewer 出现不结 / 答案先到只发一条 / `0` 关闭。**验证**=15/15 全绿（含既有 10 条）
  - 踩到的坑记在这里：合成会话必须先 `ctx.webTurnSessions.add(sid)`，否则通知泵按「未认领」在 ask 分支之前就把它丢了（既有用例「an unclaimed session's ask is dropped silently」就是这个语义），闸会看起来完全没生效
- [x] 2.6 **反向自证**：撤掉 `scheduleUnattendedResolve(ctx, sid, pending);` 这一行（只撤这一处、其余逐字）⇒ **`pass 14 / fail 1`**，失败的正是「无 viewer 到点结掉」，其余四条全绿；还原后 15/15

## 3. 规格

- [x] 3.1 delta 只改 `Pending asks resolve over the host-to-runtime request channel` 一条（**一个 MODIFIED 段、一个 requirement**），保留两条既有 scenario 原名，新增两条
- [x] 3.2 `openspec validate fix-unattended-ask-parks-turn --strict` 绿

## 4. 上产

- [ ] 4.1 出片（`fd-build-channel` 判路 → `fd-build-snapshot`），镜像内 `scripts/test-unattended-ask-lane.mjs` 与 `scripts/test-user-questions-host.mjs` 全绿
- [ ] 4.2 滚四份核心清单到同一片（`platform.yaml`×2、`platform-demo.yaml`、`agent-runner-serving.yaml`、`agent-runner-c.yaml`），血缘闸 `check-snapshot-base-lineage.mjs --deployed-from-pod platform --candidate <ref>` 通过，`fd-image-coherence-gate.py --live` 一致
- [ ] 4.3 上产后复核两条判据，都只看**上产后新增**的行：
  - ① **主因**：worker 车道的排期回合再出现率——`member_turn_events` 里 `carrier='worker' AND error_kind='timeout' AND detail LIKE '%ask_user_question%'` 新增应为 **0**；出现任何一行都说明桥还是没投对
  - ② **次因**：宿主闸生效的正面证据是日志 `[dsh] unattended-ask resolved`（`kubectl logs | grep -c`），以及**没有**新的 `[cron] unattended ask not cancelled` warn
  - 存量 9 行不回填也不计入
- [ ] 4.4 **首例真实 ask 的读数（2026-11-15，负结果）与本次留痕修补**：
  - 事实：`02:59:45.799Z` cell `2b043ce050ca134c` 会话 `cron-job_1794152521626_0kn7g5--r1794704438500` askId `48d35584…`，`tool/result` 落在 `03:14:45.803Z` —— **900,011 ms**，正是子侧 `DSH_ASK_FALLBACK_MS`（15 min）兜底，收尾 `Error: the ask window closed before the user answered` ⇒ **没有任何回答到达那座桥**。即时取消（毫秒级）与 90s 闸（成功的无人值守答案）都不曾生效。
  - 当时在役 `sha-0ddcecf` 源基 `45e81cb88` ⊇ `af065b756`（`fd-infra-deploy 3ae6619` 明注）⇒ 两半都在线上，仍发生了 ⇒ spec「SHALL NOT remain pending」在该路径未兑现。
  - 归因现场已不可得：两条投递路当时都不打成功日志，而服务该 ask 的 pod 已被三次滚动清掉（`kubectl logs` 只随 pod 存活）。两条候选成因**处置方向相反**：① 控制台标签页一直开着该会话 ⇒ `hasViewerFor` 为真 ⇒ 闸按 spec 让路（`ws.js` 连接即带 `viewedSession=currentSessionId()`，标签页活着就一直占位）；② `answerUserQuestion` 打到不持有该 askId 的桥 ⇒ `accepted:false` 且无人检查（`dsh-events.js:86` 旧形态）。`trace.record` 的 session_id=webSid 证明路由走的是 web 支（非 collector），与①兼容。
  - 修补（`dc7088b40`，行为零变化）：闸武装时 viewer 在场打 `[dsh] unattended-ask skipped`（session+askId）；resolve 后 `accepted===false` 打 `[dsh] unattended-ask NOT accepted`（带 reason）。cron 路径 receipt 判定已有。测试 17/17 + 2/2。
  - **4.3 的 ①② 维持不勾**：下一个真实 ask 要靠新日志定死是①还是②，再分别跟进（① 治本=viewer 判据加新鲜度/活跃度，② 治本=投递对象改成该 turn 自己的桥，都是独立变更，不塞进本变更）。

## 归档豁免

归档豁免：2026-11-21 4.1/4.2 的读数取自归档分支副本（be7001d9d，已勾并附证据）；main 副本是旧快照
归档豁免：2026-11-21 4.3 的①已证（滚版后 ask 超时 0 行）、②由 §5.5 日志直读 via=primary 闭环，仅「①还是②」的最终归因留待下一例真实 ask
