## 1. 先证伪（红）

- [x] 1.1 新增单测：`dispatchTargetRunnable()` 对「persona 目标不在 roster」必须返回 `{ok:false}`——在未实现该函数/未接线前必须失败或不存在
- [x] 1.2 同文件钉住三条例外：活着的 persona 放行、tool 岗放行（能力由运行期判）、cluster 岗不在本判据内
- [x] 1.3 反向自证：把判据改成恒真，1.1 必须转红（证明用例真的在看判据，而不是在看「没报错」）

## 2. 接线

- [x] 2.1 `server/routes/fleets.js` 导出纯函数 `dispatchTargetRunnable(target, resolve = resolveFleetTarget)`：非 cluster/tool 时调用 `resolve`，`alive !== true` 即拒
- [x] 2.2 派发路由在 Guard 4（cluster 拒绝）之后、创建任务之前调用它；拒绝走 409，文案含岗位标题与原因
- [x] 2.3 不新增第二套存活判据、不改 `validateFleetDraft` 与 `reconcileFleet`

## 3. 回归

- [x] 3.1 `node --test scripts/test-fleet-architect.mjs scripts/test-team-dispatch.mjs` 全绿
- [x] 3.2 确认被拒路径不写 `member_turn_events`（断言在单测里）

## 4. 交接

- [x] 4.1 记录在案但不处理：其它手动入口（`trigger:"manual"` 任务）不在 `reconcileFleet` 扫掠范围，需各自举证 —— **已逐条举证，见下「手动入口清点」；结论是另开变更，本变更不扩范围**
  续做项不在本变更：接棒/事件唤醒/拍板送达/cron 建作业四条入口复用同一存活判据 ⇒ 已立 `fix-handoff-to-dead-post`。
- [x] 4.2 已上产：镜像 `sha-bb912d4`（digest `sha256:73c2119e…`），快照 base `9fa2f7cf`；`image` run 成功。四件引用同片、`fd-image-coherence-gate.py` 一致；镜像内 `dispatchTargetRunnable` 在 `server/routes/fleets.js:244`、Guard 6 在派发路由第 1324 行；外部 `/api/config` 与 `/` 均 200；会议录音（401 非 404）、团队目录、voice、teamDir 全在片里。

## 实测记录（2026-11-14）

- 1.1–1.2：`scripts/test-dispatch-target-runnable.mjs` 6 例——死 persona / 活 persona / tool 豁免 / cluster 不在判据内 / a2a 双向 / 缺 target 不抛。
- 1.3 红证：把判据临时改成 `return { ok: true }`，**正好 2 例转红**（死 persona、a2a 死目标），其余 4 例保持绿——证明用例在看判据，不是在「没报错」。
- 3.1：`node --test` 三个文件 **24/24**（含 `test-fleet-architect.mjs` 的既有死目标用例、`test-team-dispatch.mjs`）。

## 手动入口清点（4.1 的举证，2026-11-14T17:00Z）

「哪些入口能造出一条注定失败的回合」不是靠猜——九处 `createManualTask` / `addJob` 调用点逐个读了目标解析路径：

| 入口 | 位置 | 解析目标 | 查存活 |
|---|---|---|---|
| 派发 | `server/routes/fleets.js:1380` | `resolveFleetTarget` | **是**（Guard 6，本变更） |
| 舰队节奏 | `server/fleet-reconcile.js:248` | `resolveTarget` → `!target.alive` 即 `pauseJob` | **是**（本来就有，是这条链唯一没失职的一层） |
| MC 桥认领 | `server/mc-bridge.js:137` | `roster.some(p => p.id === persona)` | **是**（默默拒，回 `unknown persona on this cell`） |
| 委托·a2a | `server/routes/delegation.js:113` | `catalog.getAgentEntry` 且 `mode === "a2a"` | **是**（目录里没有即 400） |
| **委托·persona** | `server/routes/delegation.js:151` | 只做 `rosterPresetId(persona)` 折名 + 自派/授权面校验 | **否** |
| **拍板送达** | `server/routes/fleets.js:3368/3382/3399` | `member` 行存在即放行（成员存在 ≠ roster 里有这个人） | **否** |
| **接棒边** | `server/fleet-handoffs.js:241/257/333` | `db.getMember(e.to)` + `rosterPresetId(target.targetId)` | **否** |
| **事件唤醒** | `server/fleet-event-wake.js:66` | 同上（`roster` 缺省就是 `rosterPresetId`，纯折名） | **否** |
| **cron 建作业** | `server/routes/cron.js:55`、`server/ws.js:990` | `preset` 原样透传；不传 `tool:` 时 `targetType` 落 `persona` | **否** |

产线证据（cell `1da519d4c1c0bf89` 的 `fleets.db`，8062 行，2026-10-23T13:36Z → 2026-11-14T17:00Z）：

- **接棒车道是活的**：`source=manual, edge_kind=handoff, "Unknown agent preset: policy-brief"` **9 条，最近 2026-11-14T01:43:39Z**——提案里记的「手动补跑 6 次」走的其实是这条（接棒跳就是 `createManualTask` 造的 manual 任务）。
- **cron 建作业是另一处**：`source=cron`（无 edge_kind）的 `"Unknown agent preset: websearch::web_search"` **12 条，最近 2026-11-13T03:05:45Z**——`::` 形式的工具名被写成 `preset` 而没带 `tool:`，于是 `addJob` 把它归成 `persona`，执行期解析不出。与本变更拒掉的那种「工具岗目标被当作 preset 走」是同一个错，只是发生在写入面。
- 还有一批更老的（2026-11-04T22:36–22:38，同一接棒车道）：`if-shiftlead` 7、`if-optimizer` 4、`ob-chief` 4、`ob-deployer` 3、`ob-reviewer` 2、`xb-chief` 2；`source=cron` 侧 `if-sentinel` 3、`ticket-resolve` / `ticket-triage` / `user-preset-2` / `walkthrough-reader` 各 2。
- **上产（11-14T13:53Z）后 3 小时**：失败 5 条**全部是 `timeout`**，`Unknown agent preset` 零复发。但这**不是「洞堵上了」**——接棒车道同一时段还跑过一轮（14:17:10Z）。零复发的真因是那条死目标舰队的节奏任务处于 `paused`（`reconcileFleet` 那一层在工作），上游回合不点火 ⇒ 接棒不发生。一旦有人手动派活给活着的岗位、而上游声明了指向死岗位的边，这条洞立刻回潮。

**处置：本变更只收口派发这一条已证实的入口（范围写死在 proposal 的 Impact 里），其余四条另开变更**。若在本变更里顺手改接棒/唤醒，等于把一处已验证过的 409 变成四处的行为变更而 spec delta 只覆盖一处——那正是「写面与执行面形状不一致」的同族问题。

## 5. 出片过程本身暴露的三处（当日已修，属发布闸）

出片用新脚本时，它连续拦了自己三次——三次都是真缺陷，记在这里以便日后不重犯：

- [x] 5.1 **自扫表**：发布闸的 FORBIDDEN 表写出它要拒的词（内网域名/仓库名），于是拒了自己 3 处。加 `SELF_EXEMPT`；同族问题在快照闸侧用 `ALLOWED`（按 `label + path` 逐条，因为匹配就是按 label 比的）。
- [x] 5.2 **校验集合 ≠ 推送集合**：先走盘、再比 index，实测差 9 个（`gui-test-screenshots/*.png` 被随快照发布的 `.gitignore` 排除）。改成**先建临时仓 `git add -A`，再对 `git ls-files` 跑校验**——校验的就是要推的。
- [x] 5.3 **空推**：重跑 `make-public-snapshot.mjs` 会重建目录、冲掉 seed 进去的 `image-publish.yml`，于是推了 2646 个文件却**一条 CI 都没触发**（看起来像 GitHub 抽风）。现在发布闸要求树里必须有该 workflow，红证：临时移走后 `拒绝发布：1 处`。
