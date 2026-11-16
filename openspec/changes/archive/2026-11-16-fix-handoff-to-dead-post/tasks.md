## 1. 先证伪（红）

- [x] 1.1 新增 `scripts/test-target-runnable-entrances.mjs`：用假 resolver 驱动四条入口——接棒跳、事件唤醒、拍板送达、委托-persona——目标为死 persona 时**必须不创建任务且写一条失败账本行**；在接线前这些用例必须失败（或入口根本不存在该拒绝）
- [x] 1.2 同文件钉住三条例外：活 persona 放行、工具岗不被误拒、集群岗不在本判据内
- [x] 1.3 反向自证：把 `targetRunnable` 临时改成恒 `{ ok: true }`，1.1 的四个入口用例全部转红；逐个入口各证一次（姿势不同，错法不同）

## 2. 判据搬家（一份，可注入）

- [x] 2.1 新增 `server/fleet-target-runnable.js`：纯函数 `targetRunnable(target, resolve)`，零依赖、不 import catalog/db；`resolve` 为必需参数（缺省不放行，调用即抛）
- [x] 2.2 `server/routes/fleets.js` 的 `dispatchTargetRunnable` 改为薄壳委托给 `targetRunnable`，**保留既有导出名与默认参数**；`scripts/test-dispatch-target-runnable.mjs` 6 例一字不改仍全绿（搬家没搬坏的证据）
- [x] 2.3 不新增第二套判据：`resolveTarget` 一行不改，四个入口也不各自解析

## 3. 接线（四条入口）

- [x] 3.1 接棒边：`server/fleet-handoffs.js` 在 persona/a2a 跳建任务前判；不通过则记 `member_turn_events`（`failed` / `runtime_not_ready`）并 `continue`，文案点名岗位与原因
- [x] 3.2 事件唤醒：`server/fleet-event-wake.js` 在 `createWakeTask` 前判；不通过则记失败行并跳过该目标
- [x] 3.3 拍板送达：`server/routes/fleets.js` 的 `execute-now` 在 persona/a2a 手动回合前判；不通过返回 409（文案含岗位标题与原因）
- [x] 3.4 委托-persona：`server/routes/delegation.js` 在 `createManualTask` 前判；不通过返回 400（与既有「unknown market agent」同档）
- [x] 3.5 解析器注入：`server.js` 把 `resolveFleetTarget` 加进 `igniteFleetEdges`（1725 行附近）与 `triggerFleetEventWake`（1708 行附近）的 deps；不靠反向 import 造环

## 4. 回归

- [x] 4.1 `node --test scripts/test-dispatch-target-runnable.mjs scripts/test-target-runnable-entrances.mjs scripts/test-fleet-decision-lane.mjs scripts/test-delegation-admission.mjs scripts/test-fleet-event-wake.mjs scripts/test-fleet-artifact-handoff.mjs` 全绿
- [x] 4.2 既有行为零变化证明：活目标路径的账本行数、任务字段与改动前一致（接棒/唤醒各跑一次既有用例即可）
- [x] 4.3 `openspec validate fix-handoff-to-dead-post --strict` 通过

## 5. 交接

- [x] 5.1 记录在案但不处理：`cron` 建作业把 `::` 形式工具名写成 `preset` 而没带 `tool:` ⇒ 另开 `fix-cron-preset-shape`（已立并实现，未上产）。（订正 2026-11-15：此条原先写的「产线 12 条，最近 11-13T03:05Z」归属错误——那 12 条是池认领工具任务、已由 `eb378d6e0` 修复上产，本形态产线零条。）
- [x] 5.2 **已上产 sha-433fe02（2026-11-15）**：按 `paas-release` 走——血缘闸用 `node scripts/check-snapshot-base-lineage.mjs --deployed-from-pod platform --candidate <ref>`（仓里没有 `check-deploy-lineage.mjs`，在役基线从 pod 现取；本轮它一小时内变过三次，出片前那一刻实测 `2b078598a ⊆ fecfbf198`）；四份核心同片（`platform.yaml`×2 / `platform-demo.yaml` / `agent-runner-serving.yaml`×2 / `agent-runner-c.yaml`×2），`--live` 三个能力标记全 present；pod 内 `BUILD-INFO.baseCommit=fecfbf198`、`fleet-target-runnable.js` 在位、`target_not_runnable` 在 `server/fleet-event-wake.js`，且镜像内跑 `scripts/test-target-runnable-entrances.mjs` 10/10。回滚＝四份 image 行改回 `sha-0b1c5b7`。

## 实测记录（2026-11-14/15）

- 1.1/1.2：`scripts/test-target-runnable-entrances.mjs` **10 例**——判据本体（死/活/缺 target/工具岗与集群岗豁免/缺 resolver 抛）、派发薄壳与本体同源、接棒跳（死目标 0 任务 + `runtime_not_ready` 行；活目标 1 任务）、事件唤醒（死目标 `{refused}`、活目标造任务、`recordWakeRefusal` 写行）。
- 1.3 红证：把 `targetRunnable` 临时改成 `return { ok: true }` ⇒ **5 红 5 绿**：死目标判据、缺 target、接棒死目标、唤醒死目标转红；豁免项、活目标路径、薄壳同源保持绿（该红的红了、不该红的不动）。恢复后 10/10，且文件里零红证残留。
- 2.2 搬家没搬坏：`scripts/test-dispatch-target-runnable.mjs` 6 例**一字未改**仍全绿。
- 3.1/3.2 接棒与唤醒的拒绝行写的是 `error_kind=runtime_not_ready`（与既有「链深越界」「工具岗缺 args」同族），文案点名岗位与目标。
- 3.3 拍板送达：检查落在 `taskIndexFor(...)` 之后、**两个投递载体之前**——被停用的岗位仍有 cadence 任务，检查放在 `if (task)` 之后就会漏掉那条路。
- 3.4 委托：用**调用方原始的 persona id** 判活（目录里用户预设是点号形式 `user.preset-7`，运行期 roster 才是 `user-preset-7`；用折过的名字判会把每一条用户预设委托判死）。
- 3.5 注入：`server.js` 两处 seam 传 `resolveTarget: resolveFleetTarget`；两个 seam 在**入口**校验类型，缺了当场抛（不是循环中途抛掉半波）。
- 3.6（当日新增）**同一路由里只能有一个解析器**：拍板送达与既有 Guard 6 原本都走模块默认 `resolveFleetTarget`，绕过了路由自己绑定的 `targetResolver`（`ctx.fleetTargetResolver`）。测试注入假宇宙时两者会答不同的问题。现两处都绑定 `targetResolver`；委托路由同样认 `ctx.fleetTargetResolver`（生产不设 ⇒ 真目录）。
- 4.1 回归：**430/430**（所有 import 到这五个模块的 38 个套件）与 **771/771**（78 个舰队相关套件），两条独立口径全绿；期间修了 6 个套件的夹具（接棒/唤醒注入活解析器、委托与 a2a 两条补真实目录条目）。
- 4.2 活目标路径零变化：接棒/唤醒原有的「活目标造任务」用例（含产物流转、fanout 同波、coalesce 合并）全部保持绿，无字段变化。

## 为什么本轮不上产

- **滚一次的生产代价是确定的**：platform 单副本 + `hostNetwork` + `Recreate` ⇒ 每次滚有约 2 秒全站 502（记录在 `platform-roll-window-is-two-seconds-of-global-502`）。这只是代价，不是理由。
- **真正的理由是这个洞现在的暴露面为零而证据链已经完整**：上产（11-14T13:53Z）后 3 小时 `Unknown agent preset` **零复发**，因为死目标舰队的节奏任务是 `paused`，上游不点火 ⇒ 接棒不发生。也就是说这条守卫今天不救任何正在流失的回合。
- **而 24h 复核窗口正在同一条线上跑**（`fix-worker-softstop-salvage` 4.4，窗口自 11-14T13:53Z）。现在滚一片新的，窗口会横跨两个片，判据虽不受影响（软停代码本变更一行没碰），但归因会变浑。等 24h 读数收口、与下一次必要的出片同批带上，代价更低。
- 因此本轮交付到「代码 + 用例 + 红证 + OpenSpec 变更齐备、可随时出片」，不滚。
