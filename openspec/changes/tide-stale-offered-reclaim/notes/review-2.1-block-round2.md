# Review evidence — bl-tide-stale-offered-reclaim--2.1 (round 2)

- verdict: **BLOCK**
- role: tide-reviewer
- branch: drive/stale-offered- @ f1f4aa7bc52408ac0fa8cceb78298adf25f26fb4 (baseline == HEAD)
- round-1 block note: notes/review-2.1-block.md @ fb39ab172

## 判读：第 1 轮 3 条理由零解除

`git diff fb39ab172..HEAD -- lib/wave-ledger.js scripts/tide-inspect.mjs lib/stale-offered-reclaim.test.js` → **空**。merge f1f4aa7bc 带进来的 origin/integrate/tide 未触碰本 change 三个实现文件。

## Verdict reasons（round 1 全部沿用 + 本轮新证据）

1. **[must-fix] 回收后卡仍挂在已关闭波次，永不进入 offer 链（spec Scenario「按 needs 重新进入 offer 链」未满足）**
   - `lib/wave-ledger.js:653-670` 只改 status='queued'，保留已关闭 wave_id；`scripts/tide-run-backlog.mjs:762-764` 的 offerQueuedCards 只扫 `listTaskLedger(waveId)`，调用点 `:3921` 只传新 dispatch wave；本仓自己的先例注释 `lib/wave-ledger.js:2458-2461`（requeue 必须重开 closed 波次，否则「nothing will ever offer it」）本变更未遵守。
   - 本轮复跑（HEAD）：`closeWave` 后 `raw ledger row: {"task_id":"rr-1","wave_id":"wave-2026-12-13-01","status":"queued"}`，`getWaveLedger(w1).status=closed`，新 wave `listTaskLedger(newWave)=[]`。死行实锤。
   - 违反 `specs/tide-offered-reclaim/spec.md:19-21` 与 `proposal.md:24`（needs 满足则立即可 offer）。

2. **[must-fix] inspect --apply 竞态写假事件、假 healed（负例在写入侧失守）**
   - `scripts/tide-inspect.mjs:232-238`：UPDATE 只判 `status='offered'`，无 `NOT EXISTS (SELECT 1 FROM task_claims ... status='active')` 同事务守卫；INSERT 事件与 `healed += 1` 无条件执行。
   - 本轮复跑（HEAD，PATH 包 sqlite3 在 reclaim 调用与事件写入之间注入 worker 抢 claim）：`healed=1`、`task_ledger: race-heal|leased`、`task_claims: active`、`task_events 中 stale_offered_reclaimed 计数=1`。卡没被回收，台账却记成功。
   - 违反 `specs/tide-offered-reclaim/spec.md:15-17`（负例 Scenario）。
   - 修法（同 round 1）：apply 侧 UPDATE 加 NOT EXISTS 守卫，仅 `changes>0` 才 INSERT 事件并计数。

3. **[should-fix] 「存量」测试没走到 `tide inspect --apply` 真判定点**
   - `lib/stale-offered-reclaim.test.js:108-120` 用 execFileSync(sqlite3) 手抄 apply 的 SQL 再断言；生产 SQL 写错或竞态（见理由 2）测试仍全绿——本轮竞态复跑时该测试 4/4 通过。
   - 修法：临时 TIDE_DB 起 `node scripts/tide-inspect.mjs --apply --json`，直接断言 task_ledger/task_events。

## 本轮通过的检查（留证据，不作 block 理由）

- `npx openspec validate tide-stale-offered-reclaim --strict` → `Change 'tide-stale-offered-reclaim' is valid`，RC=0（本卡 acceptance 判据过，但 strict 只验 delta 形状，不验行为）。
- `node --test lib/stale-offered-reclaim.test.js` → 4/4 pass；`node --test lib/wave-ledger.test.js` → 全 pass（尾部 cancelled=0, RC=0）。
- 工作区四约束：交付文件均在基线内（base==HEAD 模式，第 3 次出现）；工作树仅 `.facet-acp-sessions.json`（会话簿记）与 notes/ 未跟踪文件，无越界改动；未合 main；本回合未 commit。
- CI：drive 分支无远端 head，交付 SHA 无公开 CI run —— no-run 如实报，归 3.1 验证岗结论。

## 留痕说明

fd-memory MCP 连接失败（AUTH_HEADER_REJECTED / HTTP 401），`memory_write_page` 无法调用；本页为本地替代留痕，权威表态走 `tide review-state ... --verdict fail`。
