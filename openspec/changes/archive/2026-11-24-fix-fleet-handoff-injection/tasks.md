# Tasks

## 1. 复现（先红后绿）

- [x] 1.1 写接线级回归。**与原计划不同**：原计划「起真 server 跑一轮接棒」，调研后否掉了——没有任何测试走 `server.js` 的 `ctx.triggerFleetHandoffs`，起真 server 要有 dsh 在线、要 40s+，而且**它测的仍然不是「server.js 少了一个参数」这件事**。改为两层判据：
  - `scripts/check-fleet-dispatch-resolvers.mjs`：读 `server.js` 的调用点，断言每个派发入口都带 `resolveTarget`（这是唯一能抓到「少传参数」的形态）。
  - `scripts/test-fleet-dispatch-resolvers.mjs`：驱动三个派发接缝，断言解析器在运行时真的被调用到、且收到的**是边目标**。
  - 理由记录在 design.md「判据为什么选这个」。
- [x] 1.2 红色输出存档：`evidence/red-before-fix.txt`（两条 finding + exit=1）。

## 2. 修复

- [x] 2.1 `server.js:2004` `ctx.triggerFleetHandoffs` 补 `resolveTarget: resolveFleetTarget`。
- [x] 2.2 注释说明「删掉会让接棒链静默死亡（2026-11-17 事故）」并指向本 change。
- [x] 2.3 **追加发现**：`server.js:1987` 的 `triggerFleetEventWake` 传的是 `resolveFleetTarget`（错键名），而 `deliverFleetEventWake` 解构的是 `resolveTarget`——**事件唤醒车道同样从来没通过守卫**。这是 11-17 那次改写的第二处，11-19 的「延迟唤醒不再崩进程」把它从崩溃改成了静默。一并修复。

## 3. 防复发

- [x] 3.1 `scripts/check-fleet-dispatch-resolvers.mjs`：扫描三个接缝调用点，白名单为显式常量（当前为空）。红证见 `evidence/red-before-fix.txt`。
- [x] 3.2 扫描器自检：8 条样例（缺参数红 / 正确绿 / 字符串内忽略 / 行注释忽略 / 块注释忽略 / 多行调用红与绿 / 嵌套括号）。**自检抓到了扫描器自己的 bug**（字符串里的调用没跳过），已改为单趟 tokenizer。
- [x] 3.3 接入 unit 套件：`node scripts/unit-shard.mjs --list` 已收录，总数 944。
- [x] 3.4 反向验证：撤掉修复后闸 exit=1，装回后 exit=0。

## 4. 收口

- [x] 4.1 既有受影响测试全绿：`test-fleet-orchestration`(19) / `test-fleet-wake-never-fatal`(2) / `test-fanout-aggregation`(5) / `test-fleet-artifact-handoff`(5) / `test-bots-event-wake`(3)。
- [x] 4.2 逐 hunk 核对 `44d551270`：它删的正是**这两处**（接棒 `resolveTarget: resolveFleetTarget`、唤醒 `resolveTarget: resolveFleetTarget`），没有第三处。同一次提交还删了 boot reconcile 段，但那由 `fix-fleet-boot-reconcile` 另行承接，与本 change 无关。11-19 的 `4d22148a4` 把唤醒补回来时写成了 shorthand `resolveFleetTarget`，键名与接缝解构的 `resolveTarget` 不符——这就是第二处缺陷的直接来源。
- [ ] 4.3 出片后在真实 cell 上验证接棒与唤醒各跑一次（`member_turn_events` 有新行），输出落 `evidence/`。

## 5. 记录

- [x] 5.1 本 change 发现的两个缺陷同源于 2026-11-17 的 `44d551270`，同一种形态（调用点少传/错传依赖）。这一点值得写进 `fleet-handoffs.js` 的注释：**守卫在函数入口是对的，但调用方的 try/catch 会把它的声音吃掉**。

---

归档豁免：2026-11-25 4.3 出片后在真实 cell 上验证接棒与唤醒各跑一次（`member_turn_events` 有新行）——需真实 cell 上的舰队运行，非本机可执行；代码修复已上产（见本 change §5.1 记录的两个缺陷同源根因）。
