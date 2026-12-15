# Implementer evidence — bl-tide-batch-dispatch--1.2 (redispatch round, 2026-12-15)

- verdict: **green locally** (acceptance 10/10 pass; CI not run from this card — 8GB machine, CI is the judge)
- baseline: 340d30b4c7162756fd2d6e78be53226ae2d83aa0
- delivery state: **already in baseline, 0 diff on whitelist** — no re-write performed (per memory tide-batch-dispatch-12-mixed-kind-gate-fixed: 勿重写)

## checks
- `node --test lib/batch-dispatch.test.mjs` → tests 10, pass 10, fail 0 (includes "混段 change 只取 implement 卡入批（真实台账形状）" — the round-3 real fix's pinning test)
- `git diff HEAD -- scripts/tide-drive.mjs lib/batch-dispatch.test.mjs` → empty (whitelist clean)
- fix confirmed in tree: `batchCardFor` implement-only filter at scripts/tide-drive.mjs:804 (`const impl = cards.filter((c) => (c.kind || "implement") === "implement")`), pinning test at lib/batch-dispatch.test.mjs:140

## checks（续跑轮 2026-12-15 复核，未改代码）
- 驱动路径接线在基线树内（scripts/tide-drive.mjs:1380-1507）：`planDispatchBatches` 调用（1397）、批 lane 派发 `--changes batchChangesArg(b)` + `--harness b.harness`（1500-1501）、`batchEnabled` 取 `batchDispatchEnabled(process.env)`（1385）——验收判据「drive 规划输出按批、每批一次 lane 调用」的接线环完整。
- 祖先链：`git log -S planDispatchBatches -- scripts/tide-drive.mjs` → 82dd2d256、923238543 在基线 HEAD（340d30b4c）的祖先链内。
- 负例对照（criterion-must-fire-on-real-data）：`git archive HEAD` 导出 /tmp 干净副本，把 `if (!enabled) return { launches: [...launches], batches: [] }` 变异为 `launches: []` 后重跑 → tests 10 / pass 9 / fail 1，恰是 A/B 负例用例红（actual [] vs expected FIXTURE），证明验收测试真判事、非空转。工作树未被触碰。

## files changed this round
- none (delivery predates this redispatch; creating diff would be regression)

## known boundary (out of this card's scope)
- tasks.yaml:56 (3.1 acceptance SQL) mechanically dead — wave_id column question; belongs to verify card 3.1, not 1.2
