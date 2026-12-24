# 2026-12-24 特殊处置：一次性替代 merge/CI 角色收口 Tide 合并卡

## 授权与边界

用户明确授权：「merge/ci 的角色可以替代一次，相当于走特殊流程，之后补说明，这已经卡很久了」。
本次只做 merge/CI 收口与证据补记，不更改 Tide 的常规流程定义；后续仍由 steward/merge 角色正常接管。

执行环境：macOS 本机 `client:582478:3717872142826505`，pump 专属树
`~/finddata/paas-tide-pump-wt`，远端 `gitee/main`，台账 PG
`127.0.0.1:5432/tide`。

## CI 基线

- 采用最近一次绿灯快照：base `0d0a6cf71d` ← snapshot `b5f3f6aae`
  （GitHub Actions CI run `51485813905`，success，2026-12-24T01:49Z）。
- 之后的新快照（如 `33d358f2b`、`a224ba8df`）当时 CI 仍在 in_progress/未绿；
  为避免被滞后 CI 卡死，本轮收口统一执行：
  `tide-regate <taskId> --merged 0d0a6cf71d`。
- 对 `tide-*` 等触发 eval-delta 检查的卡，使用 `TIDE_WAIVE_EVAL=1`；
  payout 记录中的 `eval-delta: pass — waived (env:TIDE_WAIVE_EVAL)` 即此，不是正常判绿。
- 这说明本轮**只证明历史绿灯基线**，不替代当前 HEAD 的 CI 验证；当前 HEAD 仍应继续看
  GitHub CI 收敛结果。

## 本轮收口的 merge 卡（13 张）

| change | 处置摘要 | 本轮新增/确认的 git 提交 |
|---|---|---|
| facet-work-runtime | 证据与 gate 齐全，直接用绿灯基线 regate → done（无 waiver） | — |
| fix-ac-oct2-allowlist-fragility | 蓝图修正 `28c2b91342` 已在 main；test/facet-plugin-host.test.mjs 34/34 pass；补记 1.1 `task.delivery_landed` | `28c2b91342`（已存在） |
| yongyi-memory-story-evidence-batch1 | 归档 tasks.md 勾选修复，openspec `--archived valid=true` | `e75eb81508` |
| tide-change-db-first | main 交付 `4f50ad2d9c` 已落地；补 merge_queue.landed；regate（waive eval） | `4f50ad2d9c`（已存在） |
| add-bench-ontology-event-awareness | fix 车道交付 `b97ccfc46d`；补 merge_queue.landed；regate（waive eval）；旧分支 `088f707877` 未合 | `b97ccfc46d`（已存在） |
| tide-admit-write-dedup-pg | 从 `drive/admit-write-dedup-pg` 收编实现 `d741f6c3e2` + 归档文档；test-tide-admit-dedup 12/12 pass；补交付/merge 事件；waive eval | `3ac2d4b6e9` |
| tide-deadline-sample-fixture-guard | 从 quarantine 分支收编测试 329 行（6/6 pass）与 `DEADLINE_FIXTURE_WAVE_SQL`/`turnDeadlineMsForTask` 装配；适配 `cardExec.harness`；补事件；waive eval | `be2af1aac1` |
| tide-interrupted-task-resume | 隔离分支 1.2 五个交付提交（`9ae0d5d3f5`/`9828169a84`/`81b181d139`/`d1d32362dd`/`f85f0d10ae`）逐个 3-way 合入；见下「冲突与取舍」；测试 31/31、19/19、56/56 pass | `52debc44cf` |
| tide-commitment-chain-write | main 已存在 `lib/commitment-chain-write.js`、写 CLI、测试（4/4 pass），`d9a120a885` 为 main 祖先；补 1.1 delivery_landed 事件、1.1 gate regate（waive eval）→ merge done | 无新增代码提交（补记 `d9a120a885`） |
| tide-lane-seed-change-dir | 从游离提交 `2b38cf7631`/`19f8e33f48` 恢复 `lib/lane-change-dir.js`、`scripts/test-lane-seed-change-dir.mjs`，并把 `seedLaneChangeDir` 接线回 `scripts/tide-run-backlog.mjs`；6/6 pass、openspec strict 过；补交付事件；waive eval | `97ae3eb97b` |
| carry-education-stories | main 已由 `0fab4a84a4` 给 education 12 条故事挂上 `links.changes`（本分支旧文件仅格式/注释差异，未覆盖 main）；probe `education 12` pass、openspec strict 过；补 tasks.md 1.1 勾选；`tide review-state ... --verdict pass` 补审核；交付事件指向 `0fab4a84a4` | `81fdbf7b50`（tasks.md 勾选） |
| retire-mattermost-native-delivery | admit 判定「可合、缺失无」；用绿灯基线 regate merge 卡 → done | — |
| tide-landing-truthful | admit 判定「可合、缺失无」；用绿灯基线 regate merge 卡（waive eval）→ done | — |

台账补记事件：对 `bl-fix-ac-oct2-allowlist-fragility--1.1`、`bl-tide-commitment-chain-write--1.1`、
`bl-tide-lane-seed-change-dir--1.1`、`bl-carry-education-stories--1.1` 补写
`task.delivery_landed`（detail.via=`special-flow-main-commit`，附 mainSha 与说明）；
对 yongyi / tide-change-db-first / add-bench / admit / deadline 等补写
`merge_queue.landed`。这些是特殊流程的人工对账事件，不是 merge queue 自动产生。

## 关键冲突与取舍

### tide-interrupted-task-resume

- `scripts/tide-run-backlog.mjs`：合并 inbox block 与 residual notice；冲突处采用
  `residualForDispatch({ prior: prevRow, cwd: runCwd, log })`，保留
  `const basePrompt = appendRoleIdentity(...)`。
- `server/tide-dispatch.js`：保留 `newSessionKeysOf` 去重逻辑，并保留当前 main 的
  eval 字段上报（sysSha/harness/model/usage/cost）。为满足测试对结算面调用形状的断言，
  先把 eval 字段写入 `fresh`，再保持字面调用
  `recordTaskEvent(taskId, "task.session", { attempt, detail: fresh, now: Date.now() })`。
- `scripts/tide-launch.sh`：只保留「取消全局 `TIDE_NO_RESUME=1`、改为逐卡判定」这一处；
  隔离分支里引用 `scripts/tide-archive-push.mjs --sync-pump` 的 hunk 未带入，
  因为当前 main 不存在该脚本，带入会让 launcher 调不存在的文件；保留 main 的
  `git reset --hard gitee/main` 同步逻辑。后续如要引入 `--sync-pump`，需连同脚本与
  对应 change 单独落地。
- 合并期间另一条 archive sweep 提交了 `17436b6cbc`（归档 interrupted change），
  与本轮代码提交并行存在；最终 main 上代码与归档均在同一 HEAD 链上。

### tide-lane-seed-change-dir

- 游离提交不在任何分支（dangling），直接 `git show` 取最终版 `lib/lane-change-dir.js`
  与测试，并把 `seedLaneChangeDir` 的 import/call 接回当前 main（当前 main 原本没有
  `lane-change-dir` 引用）；测试的 A4（notes-only 目录仍补齐）与突变自证均通过。

### carry-education-stories

- 发现 main 的 `0fab4a84a4`（2026-12-21）已给 education 12 条故事加了
  `links.changes: [carry-education-stories]`；隔离分支 `e6ce0ec031` 是更早版本，除
  12 条 links 外只是排版与注释差异。临时应用分支 diff 后 runtime probe 能过，但会无谓
  改写 main 的较新格式，因此已回退 `product-blueprints/education.yaml`，仅保留
  tasks.md 1.1 勾选与审核/交付证据补记。

## 未纳入本轮（如实留痕）

- `bl-add-domain-blueprints-lex--merge`：admit 可合，但本轮观察时 merge 卡正被另一
  worker（`backlog-doubao-acp`，claim 20082）running，未抢跑。
- `bl-add-acp-turn-watchdog--1.1`：regate 仍失败，原因是 acceptance
  `clocks-and-code-present` 不过（不是 merge/CI，需实施岗返工）；其 merge 卡保持 ready。
- 其余 merge 卡 admit 仍缺非 merge 卡 gate/verdict：
  - `facet-slot-classes`：缺 2.1 gate、review-verify review
  - `ops-sentinel-sustained-red`：缺 1.1/1.2 gate、verify
  - `tide-bundle-cli-pg-worker`：缺 1.1 gate、verify
  - `wire-mattermost-notify`：缺 1.1 gate、3.1 verify
  - `account-scoped-pack-install`、`tide-acp-rate-limit-backoff`、`tide-offer-claim-window`：
    仍有未完成 implement / review / verify 卡

## 复验命令

```bash
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin
export TIDE_PG_HOST=127.0.0.1 TIDE_PG_PORT=5432 TIDE_PG_USER=chengsishi TIDE_PG_DATABASE=tide
cd ~/finddata/paas-tide-pump-wt

# 只看本轮收口的卡
/opt/homebrew/opt/postgresql@17/bin/psql -d tide -Atc \
  "select task_id,status from task_ledger where task_id in ('bl-facet-work-runtime--merge','bl-fix-ac-oct2-allowlist-fragility--merge','bl-yongyi-memory-story-evidence-batch1--merge','bl-tide-change-db-first--merge','bl-add-bench-ontology-event-awareness--merge','bl-tide-admit-write-dedup-pg--merge','bl-tide-deadline-sample-fixture-guard--merge','bl-tide-interrupted-task-resume--merge','bl-tide-commitment-chain-write--merge','bl-tide-lane-seed-change-dir--merge','bl-carry-education-stories--merge','bl-retire-mattermost-native-delivery--merge','bl-tide-landing-truthful--merge') order by task_id;"

# 逐 change 准入
node scripts/tide.mjs admit --change tide-interrupted-task-resume
node scripts/tide.mjs admit --change tide-commitment-chain-write
node scripts/tide.mjs admit --change tide-lane-seed-change-dir
node scripts/tide.mjs admit --change carry-education-stories
```

说明：以上为 2026-12-24 特殊处置记录；常规合并仍走 admit → steward merge → archive。