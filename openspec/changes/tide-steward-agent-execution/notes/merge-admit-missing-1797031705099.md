# Steward merge round — BLOCKED(no-admit)

- card: `bl-tide-steward-agent-execution--merge` (kind=review, role=tide-steward)
- at: 2026-12-12T07:28:25+08:00
- verdict filed: **none** — card stays un-passed (a refused gate never gets a pass row)
- branch: `tide/sae` · worktree: `/Users/chengsishi/finddata/paas-tide-sae-wt`
- baseline / HEAD: `d779b16a7695a4430b2730e5cd3080b030bd64b3`

## Gate output (real, exit 1)

`node scripts/tide.mjs admit --change tide-steward-agent-execution --json` → **exit 1**

```json
{
  "ok": false,
  "changeId": "tide-steward-agent-execution",
  "missing": [
    "bl-tide-steward-agent-execution--1.1:gate",
    "bl-tide-steward-agent-execution--merge:review",
    "verify"
  ],
  "evidence": {
    "implement": [
      { "taskId": "bl-tide-steward-agent-execution--1.1", "status": "ready", "gate": "unknown", "ciOnlyUnknown": true }
    ],
    "review": [ { "taskId": "bl-tide-steward-agent-execution--merge", "verdict": null, "reasons": [] } ],
    "verify": []
  },
  "envGatedPending": [],
  "verifySource": "missing",
  "nextActions": []
}
```

Same JSON with `--db /Users/chengsishi/.facet/tide.db`. The store warning line
(`PLATFORM_DATA_DIR … 'data' pins to <repo>/data`) is informational; `data/*.db` does not exist,
so the ledger read is `~/.facet/tide.db` either way.

## Why this is not the single-row exception

The card's only allowed exception is a missing list whose **sole** entry is
`bl-tide-steward-agent-execution--merge:review`. The list has three entries.
`1.1:gate` and `verify` are upstream evidence the steward must not self-supply.

## Missing, and what each needs

1. `bl-tide-steward-agent-execution--1.1:gate` — gate is `unknown`, `ciOnlyUnknown: true`.
   Verifier's own note `notes/verify-1797031632396.md` records `verdict: unknown`,
   "no CI run for commit d779b16a7". `unknown` is not a pass.
   → release: a real CI run for the merged commit, then a verifier `pass`.
2. `verify` — `verifySource: "missing"`, zero verify rows.
   → release: verifier evidence row on the change.
3. `bl-tide-steward-agent-execution--merge:review` — this card. Filed only after a landing.

## Two further blockers found before any git write

- **Nothing to merge:** `git rev-list --count d779b16a..tide/sae` = **0**. `tide/sae` is the
  baseline itself, so `git merge --no-ff tide/sae` is a self-merge no-op. The 1.1 work is not
  on any branch.
- **Worktree is dirty from another session:** `git status --porcelain` shows
  `M scripts/tide-run-backlog.mjs` (+489/−40), `M …/tasks.md`, `M .facet-acp-sessions.json`,
  `?? …/notes/`. Per the card, in-flight edits are a STOP, not a cleanup — not committed,
  not stashed, not reset by this round.

## What was NOT done (deliberately)

- no `git merge`, no `git add`, no `git reset`, no `git push`
- no `openspec archive` (backup + archive only after a landed merge)
- no pass verdict on this card

## Note on `openspec validate`

`openspec validate tide-steward-agent-execution --strict` → **exit 0**, "Change … is valid"
(`skip_specs` set in `.openspec.yaml`, zero deltas accepted). 1.1 acceptance
(`file-contains "steward"` in `scripts/tide-run-backlog.mjs`) currently finds 146 matches —
but only in the **uncommitted** worktree, so it is not mergeable evidence yet.

## Environment note (reproducibility)

The bundled node (`v20.20.2`, doubao sandbox runtime) **segfaults** loading any N-API addon:
crash report `node-2026-12-12-043026.ips`, faulting frame
`napi_module_register_by_symbol` inside `node::binding::DLOpen`. Reproduce:
`node -e "require('better-sqlite3')(':memory:')"` → SIGSEGV (exit 139).
All tide commands above were run with `/opt/homebrew/bin/node` (v26.13.0), which loads
better-sqlite3 fine. Also, the shell PATH here lacks `/bin` and `/usr/bin`.

## Release conditions (all four, in order)

1. 1.1's work committed onto `tide/sae` (commit it — do not merge a dirty tree).
2. Real CI run for that commit; verifier replaces `unknown` with `pass`.
3. A `verify` evidence row lands in the ledger.
4. `node scripts/tide.mjs admit --change tide-steward-agent-execution` exits **0** —
   then the merge round may open.
