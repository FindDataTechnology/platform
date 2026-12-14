# BLOCKED(no-admit) — bl-tide-role-verdict-filing--merge

- card: `bl-tide-role-verdict-filing--merge` (kind=review, role=tide-steward)
- round: 2026-12-12T07:26:44+0800
- worktree: `/Users/chengsishi/finddata/paas-tide-f21-wt`
- branch: `tide/f21` · HEAD `d779b16a7695a4430b2730e5cd3080b030bd64b3`
- outcome: **merge round not opened**. Gate refused; missing list contains two entries that
  are not this card's own review row, so the card's sole exception does not apply.

## 1. Gate output (real, verbatim)

```
$ node scripts/tide.mjs admit --change tide-role-verdict-filing --json
[paths] PLATFORM_DATA_DIR and the store override are both unset; 'data' pins to /Users/chengsishi/finddata/paas-tide-f21-wt/data (repo root, not cwd). Set PLATFORM_DATA_DIR to place writable state deliberately.
{
  "ok": false,
  "changeId": "tide-role-verdict-filing",
  "missing": [
    "bl-tide-role-verdict-filing--1.1:gate",
    "bl-tide-role-verdict-filing--merge:review",
    "verify"
  ],
  "evidence": {
    "implement": [
      {
        "taskId": "bl-tide-role-verdict-filing--1.1",
        "status": "ready",
        "gate": "unknown",
        "ciOnlyUnknown": true
      }
    ],
    "review": [
      {
        "taskId": "bl-tide-role-verdict-filing--merge",
        "verdict": null,
        "reasons": []
      }
    ],
    "verify": []
  },
  "envGatedPending": [],
  "verifySource": "missing",
  "nextActions": []
}
EXIT=1
```

Missing breakdown:

| entry | owner | status |
|---|---|---|
| `bl-tide-role-verdict-filing--1.1:gate` | tide-verifier | gate `unknown` — `missing: ["ci"]`, `ciOnlyUnknown: true` |
| `verify` | tide-verifier | no `wave_reviews` row with reviewer in the verify lane; `verifySource: "missing"` |
| `bl-tide-role-verdict-filing--merge:review` | tide-steward (this card) | expected — this row is this round's output, not a blocker |

Only the third entry is mine. The first two are upstream, so the merge gate is honestly closed.

## 2. Ledger state (real query output)

```
$ sqlite3 /Users/chengsishi/.facet/tide.db \
  "select task_id, kind, status, evidence_ref from task_ledger where change_id='tide-role-verdict-filing';"

bl-tide-role-verdict-filing--1.1    implement  ready    {"verdict":"unknown","checks":[
  {"id":"file-whitelist","status":"pass",...},
  {"id":"ci","status":"unknown","reason":"no CI run for commit d779b16a7 yet (nor for its pushed base e52ab4e92)"},
  {"id":"acceptance","status":"pass",...},
  {"id":"openspec","status":"pass",...}],
  "missing":["ci"],"settledAt":"2026-12-11T23:25:31.697Z"}
bl-tide-role-verdict-filing--merge  review     running  (null)
```

```
$ sqlite3 /Users/chengsishi/.facet/tide.db \
  "select count(*) from wave_reviews where change_id='tide-role-verdict-filing';"
0
```

Zero `wave_reviews` rows for the whole change. This is the exact defect the change's own
`proposal.md` is written to fix ("审核/验证岗结论不落台账行，admit 永拒") — here it bites the
change itself.

Verifier note on disk (`notes/verify-1797031543004.md`) says verdict **unknown**, reason
`no CI run for commit d779b16a7 yet`. A notes file carries zero weight for admit.

## 3. Second blocker: 1.1 has no commit to merge

`tasks.yaml` 1.1 names exactly two files. Both exist only as **uncommitted working-tree
modifications** on `tide/f21`:

```
$ git status --porcelain -- scripts/tide-regate.mjs scripts/tide-run-backlog.mjs
 M scripts/tide-regate.mjs
 M scripts/tide-run-backlog.mjs

$ git diff --numstat -- scripts/tide-regate.mjs scripts/tide-run-backlog.mjs
77	2	scripts/tide-regate.mjs
20	7	scripts/tide-run-backlog.mjs
```

The implementation content is present in the tree and matches the spec's intent:

- `scripts/tide-run-backlog.mjs:1146` — verifier FINAL STEP (`tide-regate.mjs <taskId> --role verifier`)
- `scripts/tide-run-backlog.mjs:1178` — reviewer FINAL STEP (`tide review-state <taskId> --verdict ...`)
- `scripts/tide-regate.mjs:117` — `recordReview(...)` call; imports at `scripts/tide-regate.mjs:47`

But **no commit on any branch carries it**. HEAD is still the founding docs commit
`d779b16a7 docs(openspec): tide-role-verdict-filing 立项`, which is also 1.1's `base_sha`.
A `git merge --no-ff <worker-branch>` has nothing to bring in — the only branch is `tide/f21`
itself, which is already HEAD. Merging would be a no-op at best.

This also explains why CI is `unknown`: there is no commit with the 1.1 diff to run CI against.
Committing the dirty tree is a write the implementer owns, not the steward — a steward never
authors commits to make its own gate pass.

Additional worktree hygiene note (not caused by this round): `.facet-acp-sessions.json` is also
modified, plus other in-flight edits. Not touched, not staged, not cleaned — per rule, another
session's edits are a STOP.

## 4. What was NOT done (deliberately)

- no `git merge` — gate refused, and there is no worker commit to merge
- no `openspec validate` / `openspec archive` — archiving an unlanded change would be a lie
- no `git push` — nothing new to push; HEAD is unchanged
- no `tide review-state ... --verdict pass` — this card must stay un-passed
- no `git add`, no `git reset --hard`, no edits to either feature file

## 5. Release conditions (in order)

1. **tide-implementer** commits the 1.1 diff on a real worker branch off `d779b16a7`
   (`scripts/tide-regate.mjs`, `scripts/tide-run-backlog.mjs` only), then pushes it so CI runs.
2. CI goes green for that commit → 1.1's gate leaves `unknown` (`missing: ["ci"]` clears).
3. **tide-verifier** files the verify row via the deterministic path, no longer `unknown`:
   `node scripts/tide-regate.mjs bl-tide-role-verdict-filing--1.1 --role verifier`
   → `wave_reviews` gains a `reviewer=tide-verifier` row for that taskId.
4. Re-run `node scripts/tide.mjs admit --change tide-role-verdict-filing`; expect the missing
   list to shrink to exactly `["bl-tide-role-verdict-filing--merge:review"]`.
5. Then this merge card can open: merge the worker branch `--no-ff` into `tide/f21`,
   back up `openspec/changes/tide-role-verdict-filing/specs/` (note: `skip_specs: true`, so no
   specs dir exists — record that fact at archive time), `openspec validate --strict`,
   `openspec archive`, push, re-run admit, and only then file `--verdict pass`.

## 6. Reproduce

```
cd /Users/chengsishi/finddata/paas-tide-f21-wt
node scripts/tide.mjs admit --change tide-role-verdict-filing --json        # EXIT=1, 3 missing
git status --porcelain -- scripts/tide-regate.mjs scripts/tide-run-backlog.mjs
git log --oneline -1                                                        # d779b16a7 (unchanged)
sqlite3 /Users/chengsishi/.facet/tide.db "select count(*) from wave_reviews where change_id='tide-role-verdict-filing';"   # 0
```

Environment note: this shell's inherited `PATH` is missing `/usr/bin` and `/bin`
(`ls`, `tail`, `git` all unresolvable) and the sandbox `node` (v20.20.2) segfaults on
`scripts/tide.mjs` (exit 139). Commands above were run with
`PATH=/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin:$PATH` and node v26.13.0.
That is an environment defect worth fixing separately; it does not change the gate verdict.
