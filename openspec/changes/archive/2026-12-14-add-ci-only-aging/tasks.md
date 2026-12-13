# 任务：add-ci-only-aging

- [x] 1.1 纯老化判据库 `lib/ci-only-aging.js` + 单测 — **verify**: `node --test lib/ci-only-aging.test.mjs` 5/5 绿（`isBirthGate` 覆盖巡检三例 6/8/10ms→excluded；`classifyCiOnly` 7.6h/6.6h→stale、0.5h→waiting、4h 边界不 stale/4h+1ms stale；`agedCiOnly` 排除 birth gate、降序、不 mutate 入参）；`DEFAULT_STALE_AFTER_MS=4h` `BIRTH_GATE_TOLERANCE_MS=1000` 硬编码常量
- [x] 1.2 tide-drive 集成：收集 ci-only 行、分类、独立 skip 理由 — **verify**: `node scripts/tide-drive.mjs --dry-run --json` 输出 `skipped[].reason` 出现 `ci-only stale (Xh, N card(s))`（实测 `tide-dashboard -> ci-only stale (7.4h, 1 card(s))`；`ciOnlyStale` 下 6 张真实 stale 卡，最久 `bl-tide-gate-judgment-quality--1.1` 8.32h）；历史 7.6h/6.6h 样本见巡检与 notes/aging-audit.md（`bl-platform-single-node-unpin--1.1` 4.59h 仍在 stale 档）；`node scripts/test-tide-drive.mjs` 23/23 绿；`node --test server/tide-task-plan.test.js` 50/50 绿（F11 无回归）

## 注意

- `skip_specs: true`（`.openspec.yaml` 已设置）：planner/tooling 行为变更，无 spec delta。参考先例 `tide-needs-gate-env-gated`。
- birth gate 判定基于 `sessionOpenedAts()` 读 `session_budget.opened_at` 最小值，与 `latestGateOf` 返回的 `task_events.at`（gate 写入时刻）对比，容差 1s 覆盖巡检 6/8/10ms 三例。
- planner 保持 pure/read-only：仅在 JSON 输出 `skipped[].reason` 与 `ciOnlyStale` 数组，不写任何 ledger 状态。

## Workflow follow-up

- Review: 确认干跑输出中 ci-only stale 理由格式与调度岗翻账需求一致
- Verify: 后续 change 接入 block/人工升级动作时复用 `agedCiOnly` 判定