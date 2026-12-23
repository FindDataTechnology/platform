verdict: fail

# Verify: facet-work-runtime (wave backlog-1798011359802-fbygmo)

- Branch: `drive/facet-work-runtime` @ `232071f54f`, baseline `a324d67c42`
- Verdict: **fail (block)** — review is blocked (a live defect on the cancel/pause path) and the head sha has no CI object.
- Same session, both faces: reviewer face filed `wave_reviews` round 1 (`verdict=block`); verifier face re-ran the gate below.

## Commands and real output

```
$ node --test test/facet-work-session-executor.test.mjs facet/cli/work-commands.test.mjs test/facet-work-engine.test.mjs
ℹ tests 44  ℹ pass 44  ℹ fail 0   # rc=0, 7888ms

$ openspec validate facet-work-runtime --strict
Change 'facet-work-runtime' is valid        # rc=0

$ node scripts/check-product-blueprint.mjs --strict product-blueprints/facet-core.yaml
product-blueprints/facet-core.yaml: OK — 17 story(ies), version 35   # rc=0
```

Acceptance #5 (`e2e-fake-acp-verification`, the exact shell from tasks.yaml), output trimmed to the judged fields:

```
$ bash -c 't=$(mktemp -d); spec=$(node -e "...fake-acp-agent.mjs --mode=normal"); ... declare -> run-now -> ledger ...'
--- run-now ---
{"ok":true,"backend":"sqlite","taskId":"verify-dogfood","state":"committed","verdict":"pass","executor":"harness","skipped":false, ... "lastRunState":"committed","leaseExpiresAt":null ...}
--- ledger ---
{"ok":true,"task":"verify-dogfood","count":1,"ledger":[{"outcome":"pass","executor":"harness","output":"fake acp ok","task":"verify-dogfood"}]}
--- rc=0 ---
```

## Gate (verifier role)

```
$ node scripts/tide-regate.mjs bl-facet-work-runtime--review-verify --role verifier --db /Users/chengsishi/.facet/tide.db
ci branch point: recorded base 1f9de5433 drifted past the lane fork (not an ancestor of a324d67c4); judging the true branch point ed5c5f2e8
bl-facet-work-runtime--review-verify [running] → verdict block (missing: acceptance)
  file-whitelist: pass — 1 path(s) outside derived scope — recorded, not blocking
  ci: pass
  acceptance: fail — 2 acceptance item(s) not pass: review-verdict-pass, verify-verdict-pass
  openspec: pass
  lint: pass
  blocked transition skipped: not_ready
REGATE_RC=1
```

`rc=1` is the verifier's honest block: `review-verdict-pass` / `verify-verdict-pass` are `fail` because `notes/review.md` and this file say `verdict: fail`, and the `ci: pass` line is a **branch-point** pass over `a324d67c42`, not over `232071f54f`.

## CI truth

```
$ gh api repos/FindDataTechnology/platform/commits/232071f54ff953ffc3237ade0b036fc0b30d5ca5/check-runs
{"message":"No commit found for SHA: 232071f54ff953ffc3237ade0b036fc0b30d5ca5", ... "status":"422"}
$ git ls-remote github refs/heads/drive/facet-work-runtime     # (no output)
$ git merge-base --is-ancestor 232071f54f github/main          # rc=1
```

No CI ever judged these commits. The branch must be pushed to a repo whose Actions run (public snapshot or pool branch) before a `ci: pass` can be claimed.

## Blocking defects

- must-fix 1: a task queued in a tick's due snapshot is not re-checked when the tick reaches it, so `cancel`/`pause` from another process is overridden — the cancelled task commits, `show` returns `pending` with `lastRunState=committed` and `nextAt` re-armed, and the ledger records `outcome=pass` with `output="fake acp ok"` (reproduced through the real CLI with the fake ACP child; kernel-only and no-executor variants reproduce too). See `notes/review.md` #1 with file:line.
- must-fix 2: CI does not judge the reviewed sha (above).

## Unblock conditions

1. Fix must-fix #1 (re-read the persisted row in `executeDue` before the paused gate and before `leased`/`working`; guard `settleNotExecuted` too) and add the sibling-mid-tick negative control.
2. Push `232071f54f` (and its fix commit) to a repo whose CI judges the exact sha; attach the run.
3. Then rerun `node scripts/tide-regate.mjs bl-facet-work-runtime--review-verify --role verifier` and this round's `tide review-state`.
