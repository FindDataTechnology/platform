## Why

`fix-dispatch-to-parked-post` 已给派发车道加了 Guard 6（目标不可运行即 409）。归档时按 4.1 的要求把九处建回合的调用点逐个读了一遍，结论是**同一个洞还有四个入口**：

| 入口 | 位置 | 目标解析 | 查存活 |
|---|---|---|---|
| 委托·persona | `server/routes/delegation.js:151` | 只折名 `rosterPresetId` | 否 |
| 拍板送达 | `server/routes/fleets.js:3368/3382/3399` | `member` 行存在即放行 | 否 |
| 接棒边 | `server/fleet-handoffs.js:241/257/333` | `db.getMember(e.to)` | 否 |
| 事件唤醒 | `server/fleet-event-wake.js:66` | `roster` 缺省就是折名 | 否 |

（另四处已查存活：派发 Guard 6、`reconcileFleet` 的 `!target.alive` 即 `pauseJob`、MC 桥的 roster 认领、委托-a2a 的目录校验。）

**这不是纸面推断——接棒车道已经在产线上炸过。** cell `1da519d4c1c0bf89` 的 `member_turn_events`（8062 行，2026-10-23T13:36Z → 2026-11-14T17:00Z）：

- `source=manual, edge_kind=handoff, "Unknown agent preset: policy-brief"` **9 条，最近 2026-11-14T01:43:39Z**。提案里记的「手动补跑 6 次」走的其实正是这条——接棒跳就是 `createManualTask` 造的 manual 任务。
- 更老一批（2026-11-04T22:36–22:38，同一接棒车道）：`if-shiftlead` 7、`if-optimizer` 4、`ob-chief` 4、`ob-deployer` 3、`ob-reviewer` 2、`xb-chief` 2。

`paused` 的语义边界与派发那条一样：它只挡节奏火种，挡不住「上游回合结束后沿声明的边接棒」。所以一旦有人手动派活给一个活着的上游岗位，而边指向死岗位，接棒立刻造出一条 100% 失败的回合——账本里它长得像一次普通失败。

有一个容易读反的读数，必须写下来：上产（11-14T13:53Z）后 3 小时内 `Unknown agent preset` **零复发**。这不是「洞堵上了」——同一时段接棒车道还跑过一轮（14:17:10Z）。零复发的真因是那条死目标舰队的节奏任务处于 `paused`，上游不点火所以接棒不发生。**判定活性要靠入口可达性，不能靠「最近没报错」。**

## What Changes

- 四条入口（接棒边、事件唤醒、拍板送达、委托-persona）SHALL 在创建回合前解析目标可运行性；不可运行 SHALL NOT 创建回合。
- 判据 SHALL 复用派发面已上产的同一份（`resolveFleetTarget` + `dispatchTargetRunnable`），SHALL NOT 新增第二套。
- 接棒与事件唤醒 SHALL 记一条失败回合行（`member_turn_events`，`error_kind=runtime_not_ready`），文案点名岗位与原因——与既有「链深越界」「工具岗缺 args」两处拒绝同形。
- 拍板送达 SHALL 以 409 拒绝，委托 SHALL 以 400 拒绝（与其既有「未知市场 agent」同档），文案点名岗位与停用原因。
- 工具岗与集群岗 SHALL 沿用派发面的豁免。
- 判据 SHALL 是纯函数且单独可测。

## Impact

- 受影响规格：`agent-fleet-orchestration`
- 受影响代码：`server/fleet-target-runnable.js`（新增，判据本体）、`server/routes/fleets.js`（改用共享判据 + 拍板送达接线）、`server/fleet-handoffs.js`、`server/fleet-event-wake.js`、`server/routes/delegation.js`、`server.js`（两处 seam 注入解析器）
- 不受影响：`validateFleetDraft`（草稿写入面已有校验）、`reconcileFleet`（节奏暂停层不变）、工具岗运行期能力判定、派发 Guard 6 的行为
- 风险：四处新增拒绝。被拒的调用今天 100% 失败，所以「改成立刻拒绝」不减少任何有效工作，只把失败提前并给出原因。接棒/唤醒两处多写一行 `member_turn_events`，量与它们今天写失败行的量同阶。
- 遗留（本变更不覆盖）：
  - `cron` 建作业把 `::` 形式的工具名写成 `preset` 而没带 `tool:` ⇒ 归成 `persona`，执行期解析不出。**这是写入面形状问题，不是存活判据问题，另开 `fix-cron-preset-shape`。**（订正：原先此处写「产线 12 条，最近 11-13T03:05Z」是把账本里 `source=cron` 的行错记到这条路上——查实那 12 条是池认领工具任务（`eb378d6e0` 已修已上产），另 18 条是目标已死的 persona 类；本形态产线上一条都没有，详见 `fix-cron-preset-shape` 的 Why。）
  - `trigger:"manual"` 任务不经 `reconcileFleet` 扫掠，其余手动入口需各自举证；本变更收口的是已经证实的四条。
