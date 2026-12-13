# tide-role-write-face-lockdown — Design

基线：本卡分支 `drive/role-write-fac`，base `0464f26f`。下面所有 `path:line` 都按这棵树读过，
不是记忆，也不是本地更早的树。

## Context

- F19（proposal.md:7-12）：career 3.1 是 `toolFace=review` 的审核卡，却用 Bash 重定向 / `python -c`
  写了 22 行实现（`compat_entry.py` + 测试）。审核与验证的分权在 shell 层不存在。
- 工具面只物化三条编辑 deny + push（`agent-runner/harness/acp-config-dir.js:243-244`）；
  重定向 `>` / `>>` / `tee` / `python -c "open(...,'w')"` 一条都不在 deny 里，也无法用前缀规则表达。
- 更硬的一条：**dsh 车道对 `resources.toolFace` 没有消费点**——声明了不报错也不执行，只有 ACP/claude
  车道物化（`packs/tide-guide/skills/tide-pack-change/references/pack-change-internals.md:114`）；
  claude 车道无 settings 落点时才 fail-loud（`claude/settings.js:397`、`:405`）。所以「工具面拒写」
  只在 claude 车道存在，而且只挡住三条编辑工具；换到 dsh 车道连物化都没有。
- 驳回只写在散文里：verifier「Do NOT edit feature code…You may add a notes/evidence file only」
  （`scripts/tide-run-backlog.mjs:1923`）、reviewer「a notes/ file is the only thing you may add」
  （`:1957`）。gate 的四项检查（`server/tide-gate.js:163` `runTideGate`）没有一项读这句话。
- 结论的真相在台账：admit 只读 `wave_reviews`，同 taskId「最新一条赢」
  （`lib/wave-ledger.js:724` `reviewRowIsNewer`；`server/tide-task-plan.js:645` `latestReviewFor`，
  `:709-712` admit 由它取 review 行）。所以「作废」有现成写面：补一条更晚的 block 行即可压过 pass。
- 运行器每轮结束已经在读 worktree：`readDirtyEntries`（`scripts/tide-run-backlog.mjs:176`，真
  `git status --porcelain=v1 -z --untracked-files=all`）、per-run baseline（`:2873-2887`，回合前取样
  `:3019`）、settle 后的岗位产物探针缝（`:3104-3165`）。缺的只是「脏文件是否越界」这一条判据。

## Goals / Non-Goals

**Goals**

1. review/verify 轮在 worktree 留下 `notes/` 之外的改动时，该轮 verdict 必须作废，且台账可复核
   （事件 + 文件名 + HEAD 快照 + 复跑命令）。
2. 正常 review/verify（只读 + notes）零影响：不新增回合、不新增依赖，每卡只多一次 `git status`。
3. 判据跨 harness 一致：dsh / claude / doubao 车道同一把尺子，不依赖 toolFace 是否物化。
4. 判定是纯函数，IO 只收在收集器一处；用真 git 仓库的正例与负例对拍（node --test）。

**Non-Goals**

- 不做文件系统沙箱（② 只读工作树），理由见 D1。
- 不改正式规格层；spec delta 只进本 change（`openspec/changes/<change>/specs/`），归档是 steward 的事。
- 不覆盖 proposer / planner / steward 的写面：它们本来就要写文件，steward 另有 HEAD 产物探针
  （`scripts/tide-run-backlog.mjs:1095-1108`）。
- 不把 Bash 前缀 deny 当安全边界（D4）。

## Decisions

### D1 选 ③（轮后 worktree 探针）作为强制判据；①②降级或否

- **①「Bash 按命令模式拒写」——不当边界，只留窄口径卫生。** Claude Code 的 permission 规则是
  前缀匹配 `Bash(cmd:*)`；`echo x > f`、`cat > f`、`tee f`、`python -c "open(...,'w')"` 的 argv[0]
  各不相同，要挡就得把每个写向前缀都 deny，等于把 shell 拦成残废，仍漏 `sh -c`、`node -e`、
  heredoc。且 dsh 车道没有消费点（pack-change-internals.md:114）——事故车道上连声明都不生效。
- **②「review/verify 用只读副本工作树」——否。** 同 UID 进程可以 `chmod +w`，读副本不是边界；
  每轮一次真克隆/检出是分钟级成本；而且 review 与 `tide-regate` 的判据都必须看实施者提交后的
  那棵树（`scripts/tide-regate.mjs:75` 读同一个 worktree），副本会制造第二真相。
- **③「轮后 diff，非 notes 变更 → 该轮作废」——采纳。** 它不阻止写，但让「写了」无法变成「通过」
  ——这正是 F19 的伤害面（审核结论被写面污染）。读的是真实文件系统，不读 agent 自述；跨 harness
  一套代码；成本一次 `git status`（复用 `:176`）。

### D2 污染判据 = 轮内增量，不是「全树脏」

```
polluted = dirty(轮结束) − dirty(轮开始) − openspec/changes/<change>/notes/ − 运行残渣白名单
```

- 轮开始快照必须**紧贴 `dispatchTask` 之前**取（`scripts/tide-run-backlog.mjs:3019-3022`），
  不能复用 per-run baseline（`:2873-2887`）：同一 run 里 implement 卡留下的、不在其白名单的
  残余会被错算到 review 头上。
- 同时比 HEAD：轮开始 HEAD ≠ 轮结束 HEAD ⇒ 也是 polluted（review/verify 自己 commit 的形态）。
  collector 的交付提交在探针之后（`:3059-3068`），不会误伤。
- 残渣白名单写死在一个导出常量里（可测）：`node_modules/`、`.facet*`、`coverage/`、`.nyc_output/`、
  `*.log`、`.DS_Store`。判定函数 `judgeWriteFacePollution({ role, change, pollutedFiles, headMoved })`
  → `{ status, ok, reason, evidence: { files } }`，status ∈ `pass|fail|unknown|not_applicable`。
- 只判 `reviewer` / `verifier` 两岗（`autoRegateRoleOf` 取值，`:811`；`roleProductKeyOf` 归一，
  `:894`）。merge 占位卡是 `kind=review` 但 `role=tide-steward`（`:3045-3048` 有同一条区分），
  不是审核轮，**不得**被这把尺子打。
- 读不到 git（worktree 不在、git 缺失）→ `unknown`：不判负也不判过，卡留 ready 并打日志
  （与 `:1173`「读不到脏文件判不了」同姿态）。

### D3 作废写面：改判 + 事件 + 压过 pass 的 block 行

- 新 reason 码 `review_face_polluted`；新事件 `task.review_polluted`（detail 带 role / files /
  HEAD 前后快照）。
- 新 ledger 写面 `refuseTaskForWriteFacePollution(taskId, { role, probe })`：照
  `refuseTaskForMissingRoleProduct`（`lib/wave-ledger.js:2012-2043`）的 `ready → blocked → failed`
  两跳 + 一条事件；只动 `ready`（`done` 是既成事实，`queued/offered` 还没跑）。
- 追加一条**更晚**的 block 审核行：
  `recordReview(waveId, { changeId, reviewer: "tide-write-face-probe", verdict: "block", reasons, taskId })`
  （`lib/wave-ledger.js:656`）。没有这一步，先落的 pass 仍会被 admit 当成结论（`:724` 只认最新）。
- 顺序：探针跑在 `commitDelivery`（`:3059`）**之前**；探针 fail 就不提交该轮、不写 pass，
  并把 polluted 文件原样点名（不进任何 commit）。

### D4 ① 只做窄口径卫生（减少误操作，不改判据）

`review` / `verify` 的 deny 追加 `Bash(git commit *)`、`Bash(tee *)`（`acp-config-dir.js:243-244`）。
它们是「少一次手滑」，不是边界；proposal 的判据仍由 D1/D2/D3 判。文档与注释必须写明这条边界，
避免下一次误读成「工具面已经挡住写」。

### D5 ② 明确不做

理由见 D1。若未来要真沙箱，那是一个独立的容器/挂载议题，不在本 change 的写面里。

### D6 可观测与复跑

- 控制台一行（收集器）：`taskId: ✗ 写面污染（role=reviewer，3 文件：a.py, tests/b.py, …）→ failed(review_face_polluted)`。
- 台账：`tide show <taskId>` 能看到 `task.review_polluted` 与两条 transition；
  `tide admit --change <id>` 因最新的 block 行而拒绝，reasons 带文件名。
- 复跑：`node scripts/tide-regate.mjs <taskId> --role reviewer`（不新增 tide 动词，避免第二套结论面）。

## Risks / Trade-offs

- [测试残渣被误判成污染] → 残渣白名单 + 轮开始快照；误判只失败一张 review 卡（可 rework 重跑），
  不会把污染带进 change；事件点名文件，人能一眼分辨。
- [agent 写了又删/还原] → 净值零：没有落地的写既不是污染也不是交付，不追（探针读的是净值）。
- [review 卡与 implement 卡同一 run 的交叉归因] → 轮开始快照每卡各取一次（D2），不复用 per-run baseline。
- [跨仓 review 卡] → 探针读 `task.repo`（`:3005`），不读 runCwd；读不到即 unknown。
- [性能] → 每张 review/verify 卡一次 `git status`（~10-50ms），相对分钟级回合可忽略。

## Migration Plan

1. 卡序（tasks.yaml）：2.1 纯模块 + 真 git 测试 → 2.2 ledger 写面 → 2.3 收集器接线 → 2.4 spec delta
   → 2.5 toolFace 卫生 → 3.1 review → 4.1 verify。
   落地顺序有一步台账事实要交代：本波建卡时 2.x 还不存在，`bl-<change>--merge` 的 needs 被冻结成
   `1.1`（实测台账行）。1.1 收尾后必须再跑一次
   `node scripts/tide.mjs dispatch --changes tide-role-write-face-lockdown --repo . --cwd .`
   让 2.x/3.1/4.1 进台账、merge 占位卡按 `reclaimAndRegister`（`scripts/tide-run-backlog.mjs:690`，
   queued 可回收）重建 needs。若 merge 轮先被 promote，`tide admit` 会拒（缺 review/verify 行），
   steward 回合按 `stewardFirstStepLine` 当场结束——只是浪费一轮，不会错误合并。
2. 开关：`TIDE_WRITE_FACE_PROBE=off` 一键回滚（与 `roleProductProbeEnabled`（`:885`）/
   `TIDE_AUTO_REGATE` 同形，默认 on）。
3. 回滚不动数据：新事件与新 reason 码都是增量；已 failed 的卡走 `tide-rework`（`blocked → ready`）。
4. 上线后第一次真跑要留两类证据（进 `notes/`）：一张只写 notes 的正常 review（pass，证明不误伤）、
   一次故意 `echo >> 源码` 的负例（fail + 事件 + 文件名，证明判据会在真实数据上触发）。
5. `tasks.md` 是人读投影（schema：由 steward/收尾回填），本卡白名单不含它——新增 2.x 编号在
   steward 收尾时同步，不在本卡手改。

## Open Questions

- proposer / planner 的写面是否也要一条「只准写 change 目录」的净值探针？它们的产物本来就是
  change 文件，notes-only 不适用；留给下一张蓝图缺口，不在本 change 顺手扩。
