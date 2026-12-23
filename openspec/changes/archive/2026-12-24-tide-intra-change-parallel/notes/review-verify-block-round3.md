# Review + Verify (combined judge) — bl-tide-intra-change-parallel--review-verify

- **verdict: block (打回)**
- change: `tide-intra-change-parallel` · wave: `backlog-1798008124989-mw0ido`
- branch: `drive/intra-change-parallel` · baseline `efe4ba688adc92685efed4f4b008adf4c9aaa22f` · HEAD `8198befa4e0f636ffcd42080ae52bfb40599846a`
- reviewer: 审核岗 (chengsishi) · at 2026-12-23 local
- ocr CLI: `ocr-unavailable`（`command -v ocr` 空）→ 按 ocr-code-review-delegate 降级纪律逐文件自查

## 验收命令（复跑原文）

```
$ npx openspec validate tide-intra-change-parallel --strict
Change 'tide-intra-change-parallel' is valid          # rc=0

$ node --test scripts/test-tide-intra-change-parallel.mjs
ℹ tests 16 | ℹ pass 16 | ℹ fail 0 | duration_ms 5750   # rc=0

$ node scripts/tide-regate.mjs bl-tide-intra-change-parallel--review-verify --role verifier --db ~/.facet/tide.db --dry-run --json
verdict= pass  missing= []   # rc=0
  file-whitelist pass | 1 path(s) outside derived scope — recorded, not blocking
  ci pass · acceptance pass · openspec pass · lint pass
# stderr: ci branch point: recorded base 1f9de5433 drifted past the lane fork; judging the true branch point 9d2cc134a
```

注意：gate `ci=pass` 来自 `relation=branch_point` 的 main 快照 `ccb1208da`（不含交付提交）；
`gh run list --commit 8198befa4e…` 为空（交付 commit 自身没有 CI run）。本地绿 ≠ CI 绿，机械 gate 全绿
也不等于 spec Scenario 在真实调度路径可达。

## 四维结论

### ① spec 一致性 —— MUST FIX（打回）
Requirement「同 change 白名单不相交的卡可并行占多槽」要求「旧行为（change 有 running 卡即整 change 跳过）MUST 被移除」，
该旧行为仍在三处：
- `scripts/tide-drive.mjs:3082-3090`：`runningChanges` 取自 `task_ledger.status IN ('running','claimed')` → `inFlight(changeId)` → `heldBack`；
  随后 `sliceRound`（`scripts/tide-drive.mjs:3172`）→ plan 发布（`:3204`）。
- `scripts/tide-slot-worker.mjs:181-186`：`inFlight(changeId)` = `pgrep -f "tide-run-backlog.mjs --changes <changeId>"`；
  `claimableEntry`（`scripts/lib/pull-plan.mjs:61-70`）在 lane 存活期间跳过该 change；调用点 `scripts/tide-slot-worker.mjs:521`。
- `scripts/tide-run-backlog.mjs:6186` `for (const task of toDispatch)` + `:6393` `await dispatchTask(...)`：单条 lane 串行派卡。

→ Scenario「不相交卡并行（正例）」THEN「两卡同时被不同槽领取，同 change 并发 > 1」在真实调度链不可达；
`intra_change_concurrency` 恒 ≈1.00。测试只直调 `claimTask`/`planIntraChangeAdmission`
（`scripts/test-tide-intra-change-parallel.mjs:115-142`、`:276-308`）；
`scripts/test-tide-drive.mjs:107-113` 仍断言 `runningChanges.has(changeId)` 旧守卫。
**解除条件**：把选卡侧 change 级 in-flight 守卫改为按卡判断（或同 change 多 lane / 同 lane 并发派卡），并在真实选卡面复测。

### ② 代码质量（ponytail）
- must-fix：同上（A1 正例不可达，属于「判据在真实负载下恒 0」）。
- should-fix `server/tide-task-plan.js:843-872`（`specOf` 不读 `t.policy`）+ `scripts/tide-run-backlog.mjs:4887-4910`
  （建卡不写 `card.source.tide.intraChangePolicy`）→ change 级 `policy:` override 是死线；
  读面 `lib/wave-ledger.js:1299`、`scripts/tide-run-backlog.mjs:6056` 只认该字段。当前只有 `.tide/policy.json` `profiles.<changeId>` 有效。
- should-fix `lib/delivery-land.js:431`：`ref_race_exhausted` 返回 `action:"failed"` + `event`，但没调 `safeRecord`（唯一漏记的失败路径）。
- should-fix `openspec/changes/tide-intra-change-parallel/tasks.md:3`：1.1 仍未勾选（已在基线 `f179752ba3` 交付），且无「验证：命令 + 输出要点」。
- nice-to-have `proposal.md:20`「尚未接入调度」踩上牌 `_Avoid_`「接入」。

### ③ 七条硬约束
- `pattern-change-needs-blueprint-story`：过。`product-blueprints/tide.yaml` 有 `us-tide-intra-change-parallel`（Given/When/Then 三条），
  proposal frontmatter `lane: deep` + `stories: [us-tide-intra-change-parallel]`；`tide blueprint audit --json` 不含此 change。
- `criterion-must-fire-on-real-data`：**不过** —— A1 判据在真实调度链恒不触发（见 ①），无真实数据负向/正向对照。
- 其余五条（verification-chain、closed-loop、crawl-through-platform、subproject-task、surveillance-subscribes）不适用于本 change。

### ④ 词汇
- diff 新增行扫描只命中「集成」（集成分支 integration branch 语境），非 `CONTEXT.md Language` 的 `_Avoid_`。
- 唯一命中：`proposal.md:20` 的「接入」（nice-to-have）。

## 越界改动
基线..HEAD 改动 5 文件（`lib/delivery-land.js`、`lib/wave-ledger.js`、`openspec/changes/tide-intra-change-parallel/tasks.md`、
`scripts/test-tide-intra-change-parallel.mjs`、`scripts/tide-run-backlog.mjs`）均在 `tasks.yaml` 声明面内，无越界。
工作树唯一的脚手架脏文件 `.facet-acp-sessions.json` 是 collector scratch，file-whitelist 判 recorded, not blocking。

## 台账落痕（PostgreSQL 活库 tide）
- `wave_reviews` id 4722：chengsishi / block / round 1 / task `bl-tide-intra-change-parallel--review-verify`
- `wave_reviews` id 4723：tide-verifier / pass / round 2（tide-regate 机械 gate）
- `wave_reviews` id 4725：chengsishi / block / round 3（本轮 reaffirm，最新轮次 → change reviewVerdict=block）
- `task_events` id 868423：`task.gate` byRole=verifier verdict=pass（file-whitelist/ci/acceptance/openspec/lint 全 pass）

复跑：
```
TIDE_PG_HOST=127.0.0.1 TIDE_PG_USER=chengsishi TIDE_PG_DATABASE=tide TIDE_PG_PORT=5432 \
  tide review-state bl-tide-intra-change-parallel--review-verify --verdict fail --reasons "$(cat /tmp/rv-reasons.txt)" --db ~/.facet/tide.db
TIDE_PG_HOST=127.0.0.1 TIDE_PG_USER=chengsishi TIDE_PG_DATABASE=tide TIDE_PG_PORT=5432 \
  node scripts/tide-regate.mjs bl-tide-intra-change-parallel--review-verify --role verifier --db ~/.facet/tide.db
```

## 续跑补记（round 4，2026-12-23 16:33–16:34 CST）

- 上一轮 timeout 前已落：`wave_reviews` id 4725（chengsishi / block / round 3）与 `task_events` id 868423（`task.gate` byRole=verifier verdict=pass）；本轮复核后重申打回，追加 `wave_reviews` id 4727（chengsishi / block / round 4），按 taskId 最新轮次仍是 block。
- 本轮复跑验收原文：
  - `npx openspec validate tide-intra-change-parallel --strict` → `Change 'tide-intra-change-parallel' is valid`（rc=0）
  - `node --test scripts/test-tide-intra-change-parallel.mjs` → `tests 16 | pass 16 | fail 0 | duration_ms 7412`（rc=0）
  - `TIDE_PG_HOST=127.0.0.1 TIDE_PG_PORT=5432 TIDE_PG_USER=chengsishi TIDE_PG_DATABASE=tide node scripts/tide-regate.mjs bl-tide-intra-change-parallel--review-verify --role verifier --db /Users/chengsishi/.facet/tide.db --dry-run --json` → `verdict=pass`（rc=0，file-whitelist/ci/acceptance/openspec/lint 全 pass；ci 来自 relation=branch_point 快照 ccb1208da / base 9d2cc134a，交付提交 8198befa4e 自身无 CI run）。
- 本轮未再非 dry-run 跑 tide-regate：任务卡当前 `ready` 且 gate=pass，非 dry-run 会 `completeTask` 把卡落 `done` 并追加一条 verifier pass review，覆盖最新 block 判词；verifier 级 `task.gate`（byRole=verifier）证据已在 id 868423，本轮以 dry-run 复核原文为准。
- 打回判据未变：旧「同 change 有 running 卡即整 change 跳过」行为仍在 `scripts/tide-drive.mjs:3082-3090`、`scripts/tide-slot-worker.mjs:181-186`（经 `scripts/lib/pull-plan.mjs:61-70`）、`scripts/tide-run-backlog.mjs:6186/:6393`；`scripts/test-tide-drive.mjs:107-113` 仍断言旧守卫。A1 正例在真实调度路径不可达 → block。
