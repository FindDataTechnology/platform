# Tasks

## 1. task 分类器（纯函数，先于派发接线）

- [x] 1.1 （已完成）scripts/tide-task-classify.mjs classifyOpenTasks。 `scripts/tide-task-classify.mjs`：`classifyOpenTasks(tasksMd)` → `{codeable:[{id,text}], envGated:[{id,text}], unclassified:[...]}`。关键词集：真机/模拟器/GitHub 公开仓/CI 结论|CI 绿/nightly/真 runner/Maestro/集群/待真实 tag/独立仓|独立部署/生产存储/真 usage/断言…真数。
- [x] 1.2 （已完成）纯函数单测：混合/纯编码/env-only 各断言。 单测：给真实 `tasks.md` 片段（含纯编码 + 真机尾巴混合）断言分类正确；负例（纯编码文件）全归 codeable。
- [x] 1.3 （已完成，真跑）27 条实跑：13 ENV-ONLY / 9 CODE / 7 MIXED；agent-session-supervisor 30 全 codeable。判据钉进测试 MUST FIRE。 **区分度自证（criterion-must-fire）**：对当前 27 条在途 change 实跑分类器，断言 env-gated 命中的 change 集合 ≈ 只剩真机/CI 尾巴的那批（~15），且 `agent-session-supervisor` 的 29 条编码 task 全进 codeable。空白/恒一类 = 失败。

## 2. 卡片与派发接线

- [x] 2.1 `server/tide-task-card.js`：卡片携带 `codeableTaskIds` / `envGatedTaskIds`（D1 产出），prompt 里点名 env-gated 项"需环境自证，做不了就如实 BLOCKED，别假勾"。
- [x] 2.2 （已完成）tide-run-backlog 派发前分类：env-gated 剥离、纯尾巴 change 跳过、prompt 点名'别假勾、标 BLOCKED'。 `scripts/tide-run-backlog.mjs`：派发前跑分类；把 env-gated 清单打出来、codeable 编入卡。

## 3. gate 的 env_gated_pending

- [x] 3.1 `server/tide-gate.js`：acceptance 只验 codeable 部分；当 codeable 全 pass 且卡带未验 env-gated → verdict `env_gated_pending`（新第四态，≠pass/fail/unknown）。
- [x] 3.2 `server/tide-dispatch.js`：settle 认第四态——不记 done 的 pass，但允许推进（codeable 已验可合）；env-gated task 保持未勾。（`completeTask` 只收 pass|fail|unknown，喂 pass 就是假绿；故 `env_gated_pending` 写 `task.env_gated_pending` 事件 + `evidenceRef.gateVerdict`，task 留 `ready`，返回 `advanced:true`。）
- [x] 3.3 单测：codeable 全 pass + 余 env-gated → env_gated_pending；env-gated 绝不记 pass；merge 准入默认仍要 codeable 全 pass。

## 4. 跨仓派发

- [x] 4.1 卡片 `repos:[{id,path,fileWhitelist,branch}]` 声明；`tide-run-backlog` 支持逐仓子卡 + `pairId`。（`--repos id:path[:branch],...`；`planCrossRepoChildren` 生成 `<prefix>-<change>--<repoId>` 子卡，共享 `pairId`。）
- [x] 4.2 成对门：单边（一仓已推、另一未落）→ blocked(`unpaired_cross_repo`)，不单边报完成。（`evaluateCrossRepoPairing` = 纯判定；`settleCrossRepoPair` 把判定写成 ledger gate（fail→blocked）；runner 按每仓子卡 `done` 汇总成 change verdict。）
- [x] 4.3 单测：两仓 change 单边落 → blocked；两仓都落 → 通过；单仓 change 行为不变。

## 5. 在途冲突探测

- [x] 5.1 （已完成）scripts/tide-repo-inflight.mjs checkRepoInFlight + assertRepoDispatchable。 `scripts/tide-repo-inflight.mjs`：`checkRepoInFlight(repo)` → `{dirtyFiles, recentCommitMins, branch, foreign}`；阈值可配（默认脏>10 / 近<120min / --expect-branch 不符）。
- [x] 5.2 （已完成，真跑）tide-run-backlog 派发前调用；本树 14 脏+4min 提交 → REPO_IN_FLIGHT 拒派（--allow-in-flight 可绕）。 `tide-run-backlog` 派发前调用；命中 → 抛 `REPO_IN_FLIGHT` 点名，`--allow-in-flight` 可放行。
- [x] 5.3 （已完成）单测：脏树/最近提交/外来分支各拒派 + 放行。 单测：脏树/最近提交/外来分支各拒派一次；放行后可派。

## 6. 收口

- [x] 6.1 `openspec validate tide-dispatch-gaps --strict` 通过。
- [x] 6.2 notes 记录：分类器启发式的 27 条实跑误判、env_gated_pending 对 merge 准入的语义、跨仓 v1 只到成对门不自动 merge。
- [x] 6.3 真跑：本 change 自身经 tide（doubao ACP）跑了一轮——codeable 8 项收口、env-gated 1 项如实列 BLOCKED、gate 判 `unknown`（file-whitelist 超窄 + CI 未接）**未产假 pass**；证据见 notes/2026-12-10-impl.md 与 ledger task bl-tide-dispatch-gaps。
