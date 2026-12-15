# Review — tide-card-flow-pipeline

- verdict: fail
- reviewer: tide-reviewer
- at: 2026-12-13 (CST)
- 基线: `0116c5ef99c5c1d279c775d957df087c27fdad33`（HEAD == 基线；分支 `drive/card-flow-pipe`）
- 范围: 本卡 tasks 1.1–2.3（stage 1：规格 + 参考策略 + 探针）。3.x/4.x 属后续卡、未勾，本轮不计入实现面。

结论：**打回**。四条 must-fix 全部落在本卡自己的交付物 `prototype/`，每条 2–10 行可修；
修完按下面「复跑」四条命令重跑即可复审。

## 一、判据复跑（真实输出）

| 命令 | 输出要点 | rc |
|---|---|---|
| `npx openspec validate tide-card-flow-pipeline --strict` | `Change 'tide-card-flow-pipeline' is valid` | 0 |
| `node scripts/check-optimization-skeletons.mjs tide-card-flow-pipeline` | `✓ tide-card-flow-pipeline` | 0 |
| `node --test openspec/changes/tide-card-flow-pipeline/prototype/flow-policy.test.mjs` | tests 13 / pass 13 / fail 0 | 0 |
| `node openspec/changes/tide-card-flow-pipeline/prototype/probe-ledger.mjs` | running=6/10、queued=72、merge ready 最老 1160 分、batch 37/65、机制事件 `{}`、四 flag 全红 | 1 |

探针数字与 proposal 的 02:28 快照不同（6/72 vs 6/75、1160 vs 1153 分）→ 证明它读的是活台账，
不是把快照写死；「判据看 flag 不看绝对值」的口径成立。

## 二、逐条对拍（5 Requirement / 12 Scenario）

| Scenario | 覆盖证据 | 本轮判定 |
|---|---|---|
| R1-S1 产出件在盘、上游 blocked 也放行 | flow-policy.test.mjs:124-134 | 决策层过；`offered` 状态迁移与 `needs_paired_by` 事件在 3.1（未勾） |
| R1-S2 缺件保持 queued 并点名路径 | test:136-149 | 决策层过；`task_events.kind=needs_pending` 写入在 3.1（未勾） |
| R1-S3 缺 `via` 按整卡 done 解释 | test:151-161 | 过 |
| R2-S1 段满不挡别段 | test:68-94（verify 2/2 被拒、4 张按段放行） | 决策层过；`used/permits` 打印格式在 3.2（未勾） |
| R2-S2 blocked 释放许可 | test:106-121 | 只验了 `used` 输入变化；「释放事件可读」在 3.2（未勾） |
| R2-S3 Σ>maxLive fail-loud | test:96-104 | 内核返回 `SEGMENT_PERMITS_OVER_MAX_LIVE`；`rc≠0` 打印在 3.2（未勾） |
| R3-S1 同 change 三张只放一张 | test:176-191 | 单目标过；多目标 `detail.segment` 写错——见 must-fix 2 |
| R3-S2 不跨 change 连坐 | test:193-204 | 过 |
| R3-S3 同段重派不计 | test:206-218 | 过 |
| R4-S1 连续三卡只起一个 worker | test:221-232 | action 序列过；`segment_worker.*` 事件/session 数在 3.4（未勾） |
| R4-S2 空置超时退出留痕 | test:221-232 | action 过；事件 detail（段名+时长）在 3.4（未勾） |
| R4-S3 逐卡新建可判红 | test:234-243 | **不过**：判的是本地副本，不是交付函数——见 must-fix 4 |

## 三、四约束

| 约束 | 判定 |
|---|---|
| ① criterion-must-fire-on-real-data | 主判据过：旧策略在实测快照上被判红（test:48-66，断言 review/merge 被饿死）。R4 的红线判据**不过**（must-fix 4）。 |
| ② verification-chain-must-reach-the-judge | 本卡按纪律未提交，CI 结构性不存在（verifier notes 记 `ci: unknown`，未掩盖）。能走到的最远一环=真台账探针，已复跑且数字漂移 → 判事环节已到；但**不得声称「已生效」**。 |
| ③ closed-loop-must-have-probe-and-reader | 探针有、定时读者无；proposal:100 与 tasks.md:32 明写「定时读者未建 → 不宣称闭环」。措辞诚实，不构成打回；archive 时不得升级成「闭环」。 |
| ④ crawl-through-platform-not-hand-rolled-jobs | N/A——读本机 `~/.facet/tide.db`，不是外部数据抓取。 |
| ⑤ subproject-task | 全在 `openspec/changes/tide-card-flow-pipeline/` 内，`scripts/` 零改动。 |

## 四、Findings

### Must fix（打回依据）

**1. 探针的四态退出契约被自己的实现破坏**（`prototype/probe-ledger.mjs:5-11,36-39,143`）
- 是什么：头部与 tasks.md:29-32 都声明 0 绿 / 1 红 / 2 用法或台账错。
- 问题：台账文件存在但读不了（空文件、缺表、sqlite3 不可执行）时，`sql()` 里的 `execFileSync`
  抛错没人接，Node 以 **rc=1** 退出——与「病在」同码。将来的定时读者会把「探针坏了」读成「三病在」。
- 复现（实测）：`: > /tmp/x.db && node openspec/changes/tide-card-flow-pipeline/prototype/probe-ledger.mjs --db /tmp/x.db`
  → `Error: in prepare, no such table: task_ledger` + Node 栈，`rc=1`；契约要求 2。
- 修法：`main` 包 try/catch，sqlite 失败 stderr + `exit 2`（约 5 行）。
- 不修：探针把自身故障报成病征，证据链最不该错的那一环会撒谎。

**2. R3 推迟事件的 `detail.segment` 在多目标时写错**（`prototype/flow-policy.mjs:200-207`）
- 是什么：`deferredByChange` 每个 change 只留第一条被推迟卡的 `to` 段。
- 问题：一个 change 在同一 sweep 有两张去不同段的卡时，事件只报第一个段的段名。
- 复现（实测）：`planSegmentTurns({promotions:[A-i1 implement→review, A-r1 review→verify, A-v1 verify→merge], perChangeCap:1})`
  → `[{"change":"A","segment":"verify","deferred":["A-r1","A-v1"]}]`；A-v1 实际去 merge。
  proposal 实测 21 个 change 三段同时有卡在等，多目标是常态不是边角。
- 修法：按 `(change, to)` 出事件；R3-S1 单目标场景仍恰好 1 条，断言不变。
- 不修：下一轮 verifier 按事件判 R3 时会读到错段。

**3. R1「在 change 目录中存在」没有落地**（`prototype/flow-policy.mjs:144-177` vs `spec.md:14-17`）
- 是什么：spec 的边成立有两个条件——目录内存在 + 出现在上游白名单或下游 acceptance；内核只做了后者与「存在」。
- 复现（实测）：`pairNeeds({edges:[{task:"x",via:"artifact",path:"../../outside/secret.md"}], upstreamWhitelist:["../../outside/secret.md"], artifactExists:()=>true})`
  → `{"satisfied":true,"pairedBy":"artifact"}`。白名单里一个 `../` 或绝对路径即可放行。
- 修法：加 `changeDir`，`path.resolve(changeDir,p)` 前缀校验后再调 `artifactExists`（3 行）+ 一条 `../` 负例。
  若决定把「目录内」降级为调用方义务，就改 spec 正文，别让两处说法不一致。
- 不修：stage 2 会照抄这份「参考内核」，把洞一起抄进 `makeNeedsSatisfied`。

**4. R4 红线判据判的是本地副本，交付函数没被任何测试钉住**（`prototype/flow-policy.mjs:228-230` vs `prototype/flow-policy.test.mjs:234-243`）
- 是什么：内核导出 `workerResidencyOk`；测试文件在 :241-243 又定义了一份同名本地函数，:234-239 调的是本地那份，import 列表里也没有它。
- 复现（实测，在 `/tmp` 副本上做变异，仓库未改）：把 flow-policy.mjs:229 改成 `return true` 后跑原测试
  → `tests 13 / pass 13 / fail 0 / rc=0`。
- 后果：R4-S3 声称「判据可在真实台账上红」，实际没有任何测试能在交付函数被改坏时变红。
- 修法：import `workerResidencyOk`，删 test:241-243。

### Should fix

**5. `admitBySegment` 把段内饱和误标成 `global_full`**（`flow-policy.mjs:85-95`）
复现：demand review=5 / permits review=3 / used review=2 / globalFree=3 →
`[{"segment":"review","reason":"global_full","used":2,"permits":3,"leftover":4}]`；全局其实还剩 3 槽。
运维按 reason 去调全局天花板不会有效果。修：本次 admission 后段内无余量时标 `segment_full`。

**6. `validateSegmentPermits` 接受缺段/零段配置**（`flow-policy.mjs:27-33`）
复现：`validateSegmentPermits({implement:10},10)` → `{"ok":true}`；review/verify/merge 许可为 0 →
这三段永久饥饿，正是 design.md 风险表里那条「配得过紧，某段饥饿」的最坏形态。
修：四段必须齐且 ≥1（或显式允许 0 并在启动输出点名）。

**7. `flow_mechanism_absent` 是「四类事件任一」而非逐机制**（`probe-ledger.mjs:82-88,109-113`）
复现：在台账副本里插 1 条 `tasks.segment_switch_deferred` 后重跑探针 → 该 flag 消失，
而 `segment_worker.*` 仍是 0 条。3.3 先于 3.4 落地时，读者会误以为机制已齐。修：按机制分 flag。

**8. absence 证明的 `git grep` 没开 `-E`**（`proposal.md:42-43,53-54`；`tasks.md:16-17`）
`-e 'segmentWip|SEGMENT_WIP'` 在基本正则里 `|` 是字面量，只命中「两种拼写用竖线连起来」这个字符串，
单拼写命中会被漏掉。我用 `-E` 复跑八种拼写仍 `rc=1`，结论成立，但记录下来的命令证明不了它自己声称的东西。
修：命令改成 `git grep -n -E '...'`。

**9. R2 的 merge 段取法只有文字没有代码**（`spec.md:39-41`；`design.md:14-20`）
内核没有 `segmentOf`/`--merge` 逻辑，`used` 全由调用方给；fixture 里 `SNAPSHOT.running` 也没有
merge 键（test:30），照抄 stage 2 会按 `kind` 取，merge 恒 0。修：内核加 `segmentOf(task)`
（`task_id.endsWith("--merge")` → merge，否则 `kind`），附一条「kind=review 且 id 以 --merge 结尾」的单测。

### Nice to have

**10. `tasks.md:28` 引用「v0 stub 跑出的 11 fail/2 pass」**，树里没有 v0 stub，别人复现不了。
13/13 已可复跑，删掉这句或把 stub 一起交。

**11. `probe-ledger.mjs:28,91` 的 ceiling 没防非数字**：`TIDE_SESSION_MAX_LIVE=abc` → `NaN`，
`running < NaN` 恒 false，`capacity_idle_while_queued` 静默永不触发。加 `Number.isFinite` 兜底。

## 五、工作区纪律复核

- 只改点名文件：`git status` = 本 change 目录未跟踪 + `.facet-acp-sessions.json`（框架写入的 ACP 会话登记，
  非实施岗改动，不计越界）。`scripts/`、`lib/`、`server/` 零改动。
- 未跑全量测试：只跑了上面四条单文件命令，符合纪律。
- 未合并 main：HEAD == 基线 `0116c5ef9`，无新 merge 提交。
- 未 commit：change 目录仍为 untracked，无 staged。

## 六、复审方式

修完 must-fix 1–4 后，按第一节四条命令重跑（外加 §四 中每条给出的复现命令），
全绿且变异测试能变红，即可提交复审。
