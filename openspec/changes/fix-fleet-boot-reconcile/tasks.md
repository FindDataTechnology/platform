## 1. 先写能红的用例

- [x] 1.1 新增 `scripts/test-fleet-boot-reconcile.mjs`：① 有节奏无作业 → 启动对账补出；② 再跑一次零动作（任务 id 不变）；③ 一支舰队抛错不影响其它；④ 已归档舰队不物化；⑤ 引擎未就绪跳过不抛；⑥ 既有 `reconcileAllFleets` 语义不变——在实现之前必须红（首跑红：`Cannot find module server/fleet-boot-reconcile.js`）
- [x] 1.2 记录红输出

## 2. 实现

- [x] 2.1 `server/fleet-boot-reconcile.js`：`bootReconcileFleets({db, cronApi, resolveTarget, rosterPresetId, isEngineReady, log})`——未就绪返回 `[]`；否则 `reconcileAllFleets`；有动作时打一行摘要；有 error 时逐舰队 warn；整体 try/catch 不让启动失败
- [x] 2.2 `server.js`：在 `Promise.all` 收口后 fire-and-forget 调用，`resolveTarget` 用**整轮一次**的 catalog 快照（避免逐岗重新 merge 阻塞事件循环），`isEngineReady: () => cron.isEngineInitialized()`

## 3. 回归

- [x] 3.1 `test-fleet-boot-reconcile` 6/6、`test-fleet-core` 27/27、`test-pack-memory-release` 4/4 全绿
- [x] 3.2 `openspec validate fix-fleet-boot-reconcile --strict` 通过
- [ ] 3.3 出片后在产线实证：重启 pod 后，个人幕僚团常务岗出现 recurring 任务

## 4. 上线

- [ ] 4.1 出片 + 四份清单同片 + relay/skopeo 实证
- [ ] 4.2 pod 内验证：`bootReconcileFleets` 在位；重启后该岗位有 `trigger=schedule` 作业且 `sourceTag.memberId` 指向新常务岗
- [ ] 4.3 顺带建另外 8 支舰队的常务岗（32 条已路由无人接的决策），靠启动期自愈自动物化作业
