## 1. 指挥官模块（默认关闭）

- [x] 1.1 新增 `gateway/zhiyu/commander.js`：`createCommander({ callCommander })` 导出 `decide({ room, sender, message, seats })` → 结构化决定。输出契约见 design D1；不在 `seats` 里的 `seatId` SHALL 被丢弃并计数。验证：单测覆盖合法决定、幻觉座席被丢弃、`selfAnswer` 与 `dispatch` 互斥被拒。
- [x] 1.2 决定解析要有降级：模型返回非 JSON / 缺字段 / 超时 → 返回 `null`，由调用方走 D4 的降级路径。验证：三种坏输入各返回 `null`。
- [x] 1.3 `ZHIYU_ROOM_COMMANDER` 开关，默认 `off`；off 时 `onHumanMessage` 逐字节保持今天的行为。验证：开关 off 时 `test-zhiyu-router.mjs` 全绿且无需改动（红证：把默认值改成 on，既有广播断言失败）。

## 2. 接进回合入口

- [x] 2.1 `room-router.js` 的 `onHumanMessage` 在路由前调用指挥官；`dispatch` 结果取代「挨个征询」。验证：单测——指挥官说派给 A，则只有 A 被唤起，B 零调用零计费。
- [x] 2.2 `selfAnswer: true` 时，指挥官的回答作为一条 agent 行落库（sender 标记为指挥官），不唤起任何座席。验证：寒暄消息不再产生 pass/all_passed 行。
- [x] 2.3 指挥官决定落一条事件行 `meta.event: "commander_decision"`（含 intent / 承接对象 / 是否回执）。验证：房间里能读到该行。
- [x] 2.4 降级（`null` 或关闭）时落 `meta.event: "commander_degraded"` 带原因，并走今天的广播路径。验证：模拟超时，断言该行存在且座席仍被征询。

## 3. 即时回执

- [x] 3.1 `receipt: true` 时，在**任何**座席开始前落 `kind: "system"` + `meta.event: "commander_receipt"`，文本由系统按承接对象拼（不进模型）。验证：单测断言回执行的 created_at 早于第一个座席行的 created_at。
- [x] 3.2 回执行进对外白名单（`ECHO_EVENTS`），并在 cell 侧 `SYSTEM_SAY` 里有一句人话。验证：群事件面能读到，且不含内部事件名。

## 4. 弃权回流

- [x] 4.1 座席弃权后不直接结束：todo 一次 `redispatch`，指挥官可补派一个未问过的座席、自答、或给 `noOneReason`。验证：三例各断言最终落行。
- [x] 4.2 第二轮仍全弃权时强制走「说明理由」，不得再回流。验证：断言模型调用次数恰为 2（首轮 + 一次补派）。
- [x] 4.3 `noOneReason` 落 `kind: "system"` + 人话，并进对外白名单。验证：群里能看到「为什么这轮没人答」。

## 5. 计量与失败

- [x] 5.1 指挥官调用使用独立的 contextId 与 `-commander` 计费尾缀。验证：一条人类消息产生一条带 `-commander` 的 settle 行与若干座席 settle 行。
- [x] 5.2 指挥官调用独立超时（默认 12s），超时即降级。验证：注入慢调用，断言在 ~12s 内降级而非挂住整轮。

## 6. 界面与词条

- [x] 6.1 `ZhiyuRoomPage` 渲染 `commander_decision` / `commander_receipt` / `commander_degraded` 三类行。验证：房间内可见「由谁处理」「本次未由指挥官路由」。
- [x] 6.2 五语词条。验证：`npm run check:locales` 绿。

## 7. 测试与上产

- [x] 7.1 明确改写既有断言：`test-zhiyu-router.mjs` 里「广播 = 每个座席被问一次」的多条改为「指挥官决定为 dispatch-all 时」成立。验证：改写后全绿，且**列出改了哪几条**（这是语义变更，不是修 bug）。
- [x] 7.2 新增 `scripts/test-zhiyu-commander.mjs`：意图分类、派发、自答、降级、弃权回流、回执时序。验证：全绿 + 每条有红证。
- [x] 7.3 `npm run check:locales`、`biome check`、`npm run web:build`、全量 zhiyu 套件。验证：命令输出。
- [ ] 7.4 出片并滚四份同片 tag；pod 内按字面量验证指挥官模块在位。验证：digest 全等 + `grep -c commander` 证据。
- [ ] 7.5 生产验收：在真实群里发一条「本周产品线进展」——①先收到回执；②有人作答或收到「无人适合回答」的理由；③全程不再出现 40 秒死寂。验证：留时间 + 群里看到的内容。

## 归档豁免

归档豁免：2026-11-21 7.4 已由 fd-infra-deploy 989bc301 四份同片 + prod ZHIYU_ROOM_COMMANDER=1 闭环，未留 pod 内字面量读数
归档豁免：2026-11-21 7.5 未做——需真人在真实群发一条「本周产品线进展」，留待首批使用观察
