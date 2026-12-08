## ADDED Requirements

### Requirement: 启动自愈的调用必须被「启动路径」判据钉住

启动期的两条自愈——对全部舰队做一次物化收敛（`bootReconcileFleets` / `reconcileAllFleets`）与把载入时判定为 `interrupted` 的执行补记为回合事件（`sweepInterruptedTurnEvents`）——其**调用** SHALL 由针对启动路径的判据保证：断言启动流程确实调用了它们（或对启动入口源码的引用做断言），MUST NOT 只由「函数本体可被直接调用」的单元测试覆盖。判据 `scripts/check-boot-selfheals-wired.mjs` SHALL 挂在 CI 上，断言启动入口引用并调用两条 seam（含经 `server/boot-selfheals.js` 聚合调用的形式）；任一处调用被删即红。

#### Scenario: 调用被删即红

- **WHEN** 启动入口不再调用这两条自愈之一（例如无关的大清理提交顺手删掉 boot seam）
- **THEN** 启动路径判据变红
- **AND** 函数本体测试仍绿 MUST NOT 被视为通过

#### Scenario: 判据锚在启动入口

- **WHEN** 审查该判据
- **THEN** 它断言的是启动入口对自愈 seam 的引用/调用（经聚合模块时连同聚合模块的引用一并断言），而不是模块内部的纯函数行为

#### Scenario: 聚合调用形式仍被识别

- **WHEN** 启动入口把两条 seam 收进 `runBootSelfHeals` 聚合模块并只调用该聚合模块
- **THEN** 判据同时检查启动入口的聚合调用与聚合模块对两条 seam 的 import + 调用，全部存在才算通过
