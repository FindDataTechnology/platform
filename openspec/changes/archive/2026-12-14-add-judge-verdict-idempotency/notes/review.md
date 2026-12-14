# Review evidence — bl-add-judge-verdict-idempotency--2.1

- verdict: **pass**
- byRole: tide-reviewer
- change: add-judge-verdict-idempotency
- card: 2.1 (kind=review, acceptance=deliverable-reviewed)
- baseline: 8d2db1c2f60d65e56feadc839e5fb8405839a899

## Spec consistency (判据对拍)

All 6 scenarios from `specs/tide-role-stages/spec.md` implemented and tested:

| Scenario | Implementation | Test |
|----------|----------------|------|
| 连续两次同判词升级 | `verdictStreak` + `treeChangedSince` + `planRound` escalate + `writeEscalation` | ✓ `tail 3× block → streak=3` |
| 树在首次 block 后有变更 → 不升级，走 rework | `treeChangedSince` returns true → planRound falls through to rework | ✓ `treeChangedSince: true` → no escalate |
| verdict 交替出现 → streak 打断 | `verdictStreak` while loop stops on different verdict | ✓ `block,pass,block → streak=1` |
| 尾部 verdict 为 pass → streak 为 0 | `verdictStreak` returns empty for pass | ✓ `pass → empty` |
| 同一 streak 计数不重复写入 escalated | `shouldWriteEscalation` suppresses when `detail.streak >= current` | ✓ `latest.streak>=current → false` |
| streak 增长时写入新 escalated | `shouldWriteEscalation` returns true when `detail.streak < current` | ✓ `streak 2→3 → true` |

## Real-data criterion firing (真实数据触发)

Verified on live `~/.facet/tide.db`:
- **19 escalations fire** (streak≥2, tree unchanged, judge pending) — e.g. `bl-acp-harness-execute-rollout--verify` streak 13, `bl-tide-needs-gate-env-gated--3.1` streak 16
- **1 negative control** — `bl-add-human-tide-board--4.1` streak 5 held because tree changed (commit after first block)
- Dry-run prints human-readable line: `[escalate] change=<cid> task=<tid> verdict=block streak=<n> — tree unchanged since first block`
- Isolated DB write test: 10 `task.escalated` events persisted, zero on dry-run, idempotent on consecutive rounds

## Regression test

- `node --test scripts/test-tide-verdict-idempotency.mjs`: **15/15 pass**
- `node --test scripts/test-tide-drive.mjs`: **23/23 pass**

## Workspace constraints

- HEAD at baseline 8d2db1c2f, no commits, no merge to main
- `.facet-acp-sessions.json` modified (harness churn: 6 new `facet-acp-mxk*` session IDs auto-registered by ACP worker pool) — not feature code
- Test file `scripts/test-tide-verdict-idempotency.mjs` created (named deliverable)

## Observations (should-fix / nit)

1. **Escalation `continue` suppresses all lanes for the change**, including non-judge, non-rework implement work (e.g. `gate-command-shell-dialect` has ready implement card + queued review with streak 2; pool lane suppressed). Spec says "不派判官、不重跑实施" — the `continue` does more (freezes all progress). Acceptable per intent (freeze stuck change) but worth a follow-up if implement work should continue independently.

2. **No scheduled reader for `task.escalated` events** — design scopes automated recovery to future change; human entry via `tide events <taskId>`.

3. `reviewsOf` called per-change (N sqlite3 invocations/round) — adds ~0.5-1s/round, acceptable for 4-min cadence.

## Verdict

**PASS** — spec fully covered, real-data criterion fires with negative control, all tests pass, no blocking defects.