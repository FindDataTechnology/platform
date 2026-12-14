# Review evidence — bl-tide-stale-offered-reclaim--2.1

- verdict: **BLOCK**
- role: tide-reviewer
- branch: drive/stale-offered- @ fb39ab172583ed9f3c53335cce3fc170fd0f99be
- base: a156cf39eb5880a790b5a575a424f80c1f8bbfd6

## Verdict reasons

1. **[must-fix] 回收后的卡仍挂在已关闭波次，不进入 offer 链（spec Scenario 未满足）**
   - `lib/wave-ledger.js:663-669` 只把 task_ledger.status 改成 queued，保留已关闭的 wave_id；`scripts/tide-inspect.mjs:235` 同样只改 status。
   - 真正 offer 链是 `scripts/tide-run-backlog.mjs:762-764` 的 `offerQueuedCards`，它只扫 `listTaskLedger(waveId)`；调用点 `:3921` 用的是本次 run 新建/附着的 wave，永远不会看到旧关闭波次上的卡。
   - 现有代码自己写明规则：`lib/wave-ledger.js:2458-2461` requeue 必须把 closed 波次重新 open，否则「nothing will ever offer it」。本变更没有做这件事。
   - 复跑：`node --input-type=module`（创建 wave/task → offerTask → closeWave → 建新 wave → listTaskLedger）实测输出：
     `after close: status= queued wave= wave-2026-12-13-01 waveStatus= closed`
     `new dispatch wave= wave-2026-12-13-02 queued visible there= 0`
     `queued visible in old closed wave= 1`
   - 违反 `openspec/changes/tide-stale-offered-reclaim/specs/tide-offered-reclaim/spec.md:19-21`（按 needs 重新进入 offer 链）与 `proposal.md:24`（needs 满足则立即可 offer）。卡只是从 offered 改名成 queued，仍然悬空。
   - 修法：回收时把卡迁到 open 波次，或按 requeue 既有语义重开该波次并写对应事件；随后由既有 offerQueuedCards 处理 needs 门。

2. **[must-fix] inspect --apply 的竞态会写假事件、假 healed，活跃 claim 负例在写入侧失守**
   - `scripts/tide-inspect.mjs:179-184` 计划阶段排除了 active claim，但 `:232-238` 的 apply UPDATE 只判 `status='offered'`；INSERT 事件和 `healed += 1` 无条件执行。
   - 复跑：构造 closed wave + offered 卡（fixture），用 PATH 包一层 sqlite3，在含 `task.stale_offered_reclaimed` 的那次调用前注入「worker 抢到 claim：status→leased + task_claims active」，再跑
     `PATH="$D/bin:$PATH" TIDE_DB="$DB" node scripts/tide-inspect.mjs --apply --json`
     输出 `healed: 1`，最终行 `race-heal leased`、claim `active`，但 task_events 里出现 `task.stale_offered_reclaimed` 事件。即：卡根本没被回收，台账却称回收成功。
   - 违反 spec 的负例 `specs/tide-offered-reclaim/spec.md:15-17`。
   - 修法：把 UPDATE 收紧为 `... AND status='offered' AND NOT EXISTS (SELECT 1 FROM task_claims WHERE task_id=... AND status='active')`（同事务内），只有 `changes > 0` 才 INSERT 事件并计数；closeWave 路径已在事务内，无此问题。

3. **[should-fix] 「存量」测试没有走到 `tide inspect --apply` 这个真正判定点**
   - `lib/stale-offered-reclaim.test.js:88-107` 只 import `planInspection`；`:108-120` 用 execFileSync(sqlite3) 手抄了 apply 的 UPDATE/INSERT 再断言。生产 apply 的 SQL 写错、条件缺失或 swallow 异常，测试仍然全绿。
   - 证据：上述竞态复跑时，`node --test lib/stale-offered-reclaim.test.js` 仍是 4/4 通过。
   - 修法：测试里以临时 TIDE_DB 启动 `scripts/tide-inspect.mjs --apply --json`，直接断言 task_ledger/task_events，而不是复制 SQL。

## 通过的检查（不作 block 理由，仅留证据）

- `npx openspec validate tide-stale-offered-reclaim --strict` → `Change 'tide-stale-offered-reclaim' is valid`，RC=0。
- `node --test lib/stale-offered-reclaim.test.js` → 4/4 pass，RC=0。
- `node --test lib/wave-ledger.test.js` → 30/30 pass，RC=0。
- 交付 commit 仅含 lib/wave-ledger.js、scripts/tide-inspect.mjs、lib/stale-offered-reclaim.test.js、tasks.md（勾选 1.1）；工作树其余 `.facet-acp-sessions.json` 与 notes/ 不属于本次交付。
- HEAD fb39ab172 只在本地分支，未合 main（main=fadca1377），无远端分支包含；GitHub API 对该 SHA 返回 422，CI no-run。

## 留痕说明

fd-memory MCP 连接失败（AUTH_HEADER_REJECTED / HTTP 401），`memory_write_page` 无法调用；本页为 fd-memory 页的本地替代留痕，权威台账走 `tide review-state ... --verdict fail`。
