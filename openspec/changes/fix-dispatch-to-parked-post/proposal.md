## Why

派发车道（`POST /api/fleets/:id/dispatch`，岗位之间的「派活」）有 Guard 1–5：同舰队、非自派、边权限、工具岗参数须是 JSON、限流。**没有一条判「目标岗位自己还能不能跑」。**

于是可以把活派给一个目标已经不存在的岗位。这一轮从创建那一刻起就不可能成功，但它在账本里长得像一次普通的回合失败。

产线实测（2026-11-14，cell `1da519d4c1c0bf89`，24h 窗口 600 行）：

| 形态 | 条数 | 读作 |
|---|---|---|
| `Connection error.` | 28 | 上游/网络，与本变更无关 |
| 运行时重启（`claimed` / `mid-turn`） | 27 | 已知的「PATCH 重启共享 runtime 打断在飞回合」 |
| **`Unknown agent preset: policy-brief`** | 2 | **本变更**：派给一个 `target_kind=persona` 但 roster 里没有的岗位 |
| **`Unknown agent preset: websearch::web_search`** | 2 | **本变更**：工具岗的目标被当作 preset 走 |

`fleet_1794064092202_yz64fb`（「走查最小团队集群·试跑」，pack `M1Kh6eQMuJTA3FCElrwIEA`）的简报岗 `target_id=policy-brief`：**7 天 336 行、全部失败**，手动补跑 6 次（`trigger:"manual"` 任务 6 个，`lastRun` 从 11-13T03:01 到 11-14T01:43）。

分层的真相（读过码才分清，别混为一谈）：

- 舰队层**没有失职**：`reconcileFleet` 已把这条未物化/已死目标的节奏任务建出来并置为 `paused:true`（`pausedBy:"fleet"`）；同舰队的工具岗任务 `targetType:"tool"` 也在，它失败的原因是 `Search relay unreachable`，与目标解析无关。
- **失效的是「暂停」的语义边界**：`paused` 只挡住 cadence 火种，挡不住手动/派发车道。于是「把这个岗位停掉」在人工补跑和派活面前不生效，而每一次都换回一条 100% 失败的回合。

历史账：上一变更 `fix-pool-claims-tool-posts` 的 design 已把这类明确留成另案——「`policy-brief`（`target_kind=persona` 但 roster 里没有这个岗位）应在写入面就被 `validateFleetDraft` 的 `resolver().alive` 拒绝；它为什么进得来，需要另案看当时是否走了绕过路径」。本变更是那个另案在**派发面**的收口：写入面（草稿）已有校验，派发与手动补跑没有。

## What Changes

- 派发 SHALL 在创建任务前解析目标岗位的可运行性；目标不是「活着」时 SHALL 以 409 拒绝，并说明「这个岗位被停用的原因」（目标不存在 / 待补岗），SHALL NOT 创建一个注定失败的回合。
- 判定 SHALL 原样复用 `resolveFleetTarget`（与写入面 `validateFleetDraft`、读面 `deriveMemberStatus` 同一口径），SHALL NOT 在派发面新增第二套判据。
- 工具岗与集群岗 SHALL 放行本判据：工具存活由运行期如实判定（`add-tool-posts` 的既有决定），集群岗在 Guard 4 已被拒。
- 判定 SHALL 是纯函数并可单测（与 `servingPathFromEntryUrl` 同类的导出方式），以便两条方向都被钉住：死目标拒绝、活目标放行。

## Impact

- 受影响规格：`agent-fleet-orchestration`
- 受影响代码：`paas/server/routes/fleets.js`（派发路由 Guard 6）
- 不受影响：`validateFleetDraft`（草稿写入面已有该校验）、`reconcileFleet`（暂停层行为不变）、工具岗运行期能力判定
- 风险：一处新增 409。被拒的调用今天 100% 失败，所以「改成立刻拒绝」不减少任何有效工作，只把失败提前并给出原因。
- 遗留（本变更不覆盖）：`trigger:"manual"` 任务不进 `reconcileFleet` 的扫掠范围，所以「手动补跑绕过岗位停用」在**其它**手动入口上仍可能存在——本变更只收口派发这一条已证实的入口，其余入口需各自举证后再改。
