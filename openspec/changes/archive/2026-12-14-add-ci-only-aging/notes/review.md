# Review — add-ci-only-aging（wave backlog-1797114326833-sdiffj）

verdict: pass

## 逐条对拍（skip_specs: true，契约 = tasks.md + design.md）

| 条目 | 契约 | 实现 | 复核命令与输出 |
|---|---|---|---|
| 1.1 纯判据库 + 单测 | tasks.md 1.1：5 例绿、常量硬编码 4h/1000ms | `lib/ci-only-aging.js` 实现 `isBirthGate`/`classifyCiOnly`/`agedCiOnly` + `lib/ci-only-aging.test.mjs` 5 例 | `node --test lib/ci-only-aging.test.mjs` → ℹ pass 5 / fail 0（含 4h 边界：正好 4h 不 stale、4h+1ms stale，判据非恒真） |
| 1.2 tide-drive 集成 | tasks.md 1.2：`latestGateOf` 补读 `task_events.at`、ci-only 独立 skip 理由、JSON `ciOnlyStale` 数组 | `scripts/tide-drive.mjs:145-165` latestGateOf 增读 at（SQL 加 `at` 列，lastIndexOf 解析）、`scripts/tide-drive.mjs:182-195` sessionOpenedAts、`scripts/tide-drive.mjs:397-430` 收集+分类、`scripts/tide-drive.mjs:277-291` 独立 skip 理由、`scripts/tide-drive.mjs:526-532` JSON 输出 | `node scripts/tide-drive.mjs --dry-run --json` → skipped 含 `{'changeId': 'tide-dashboard', 'reason': 'ci-only stale (7.9h, 1 card(s))'}`，ciOnlyStale 7 条（最老 bl-tide-gate-judgment-quality--1.1 31.5M ms） |
| 回归 | tasks.md 1.2：drive 23/23、task-plan 50/50 | 不变量 | `node scripts/test-tide-drive.mjs` → ℹ pass 23 / fail 0；`node --test server/tide-task-plan.test.js` → ℹ pass 50 / fail 0 |

## 四条硬约束

- 只改点名文件：改动仅 `lib/ci-only-aging.js`（新）、`lib/ci-only-aging.test.mjs`（新）、`scripts/tide-drive.mjs`、`openspec/changes/add-ci-only-aging/` 全部在白名单内。`.facet-acp-sessions.json` 为会话态文件、会话开始前已处于 M，非本 change 改动（verify notes 亦记录「1 path(s) outside derived scope — recorded, not blocking」）。
- 测试已跑：三项全绿（真实输出见上表）。
- 未合并 main：HEAD 仍在 drive/add-ci-only-ag 工作分支，无 merge。
- 未 commit：工作树保持脏态，交付即未提交。

## 判据在真实数据上触发 + 负向对照（constraint: criterion-must-fire-on-real-data）

- 真数据触发：dry-run 真台账实测 `tide-dashboard` 7.9h、`bl-tide-gate-judgment-quality--1.1` 8.7h 等 7 条 stale 卡进入输出（notes/aging-audit.md 审计时刻 10 条 stale，最老 11.46h，本轮读数因台账漂移为 7 条，与审计文档口径一致）。
- 负向对照（真实数据）：出生门 `bl-tide-gate-judgment-quality--3.1`（gate 1797082638952，MIN(opened_at) 1797082638971，delta +19ms < 1000ms）复跑 SQL 确认被排除为 birth-gate excluded，不误报 stale。
- 边界：4h 恰等不算 stale、4h+1ms 才算（测试 1.4）。

## 质量（ponytail 口径）

无 must-fix。实现最小：`latestGateOf` 用 `lastIndexOf("|")` 分离 detail 与 at 列，detail JSON 内含 "|" 时依然取到最后一个分隔符，正确；`sessionOpenedAts` 用 MIN(opened_at) 建 Map，纯读；planRound skip 理由格式 `ci-only stale (Xh, N card(s))` 与调度岗翻账需求一致。无死代码、无多余抽象、常量与巡检结论（4h 首档线）对齐。