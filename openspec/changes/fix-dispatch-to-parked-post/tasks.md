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

- [ ] 4.1 记录在案但不处理：其它手动入口（`trigger:"manual"` 任务）不在 `reconcileFleet` 扫掠范围，需各自举证
- [x] 4.2 已上产：镜像 `sha-bb912d4`（digest `sha256:73c2119e…`），快照 base `9fa2f7cf`；`image` run 成功。四件引用同片、`fd-image-coherence-gate.py` 一致；镜像内 `dispatchTargetRunnable` 在 `server/routes/fleets.js:244`、Guard 6 在派发路由第 1324 行；外部 `/api/config` 与 `/` 均 200；会议录音（401 非 404）、团队目录、voice、teamDir 全在片里。

## 实测记录（2026-11-14）

- 1.1–1.2：`scripts/test-dispatch-target-runnable.mjs` 6 例——死 persona / 活 persona / tool 豁免 / cluster 不在判据内 / a2a 双向 / 缺 target 不抛。
- 1.3 红证：把判据临时改成 `return { ok: true }`，**正好 2 例转红**（死 persona、a2a 死目标），其余 4 例保持绿——证明用例在看判据，不是在「没报错」。
- 3.1：`node --test` 三个文件 **24/24**（含 `test-fleet-architect.mjs` 的既有死目标用例、`test-team-dispatch.mjs`）。

## 5. 出片过程本身暴露的三处（当日已修，属发布闸）

出片用新脚本时，它连续拦了自己三次——三次都是真缺陷，记在这里以便日后不重犯：

- [x] 5.1 **自扫表**：发布闸的 FORBIDDEN 表写出它要拒的词（内网域名/仓库名），于是拒了自己 3 处。加 `SELF_EXEMPT`；同族问题在快照闸侧用 `ALLOWED`（按 `label + path` 逐条，因为匹配就是按 label 比的）。
- [x] 5.2 **校验集合 ≠ 推送集合**：先走盘、再比 index，实测差 9 个（`gui-test-screenshots/*.png` 被随快照发布的 `.gitignore` 排除）。改成**先建临时仓 `git add -A`，再对 `git ls-files` 跑校验**——校验的就是要推的。
- [x] 5.3 **空推**：重跑 `make-public-snapshot.mjs` 会重建目录、冲掉 seed 进去的 `image-publish.yml`，于是推了 2646 个文件却**一条 CI 都没触发**（看起来像 GitHub 抽风）。现在发布闸要求树里必须有该 workflow，红证：临时移走后 `拒绝发布：1 处`。
