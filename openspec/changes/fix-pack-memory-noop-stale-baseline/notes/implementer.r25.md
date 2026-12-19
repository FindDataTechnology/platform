# Implementer round r25 — fix-pack-memory-noop-stale-baseline

- at: 2026-12-20 (UTC+8)
- wave: backlog-1797710928364-3rwb9y
- branch: drive/fix-pack-memory-noop-stale-baseline
- HEAD: d63970f41d70ce03b0fc4baa411f4fe4a7354027 (= origin lane head)
- outcome: **implementation already complete (tasks 1.1–1.6 `[x]`, local tests + strict openspec green). BLOCKED on ② verification-chain-must-reach-the-judge — main-side rescue needed; no implementer edit can land the file.**

## Local acceptance (run this round, no edits needed)

```
node --test scripts/test-pack-memory-noop.mjs
→ tests 5 / pass 1 / fail 0 / skipped 4, rc=0
  (4 differential tests skip: shallow worktree, introducing commit is export root)
openspec validate fix-pack-memory-noop-stale-baseline --strict
→ Change 'fix-pack-memory-noop-stale-baseline' is valid (skip_specs INFO), rc=0
node scripts/unit-shard.mjs --list | grep test-pack-memory-noop
→ scripts/test-pack-memory-noop.mjs  (in the scripts lane; CI unit picks it up once landed)
```

Worktree is clean for `scripts/test-pack-memory-noop.mjs`, `tasks.md`, `proposal.md`
(`git diff HEAD -- <those>` empty). tasks.md has all 6 tasks `[x]`.

## BLOCKED — ② verification-chain-must-reach-the-judge (stage 4 unreached)

Fresh facts (2026-12-20 ~04:12):

```
git ls-remote origin refs/heads/main → 0e0d333a7ce74929feda5f31ec222018e65fd3f3 (04:09:52,
  other card); latest delivery for THIS card on origin/main = 671cb32ba (03:58:44)
git show origin/main:scripts/test-pack-memory-noop.mjs | wc -l → 235 (lane worktree 381)
git show origin/main:scripts/test-pack-memory-noop.mjs | grep -c
  'ACCEPTED_DRIFT\|MEMORY_WIRED_CODES\|matchAll' → 0
git log origin/main -- scripts/test-pack-memory-noop.mjs → only 9286ca4b2 (2026-12-16 09:30:
  another card's delivery); none of this card's 4 file-touching commits landed:
  6390810fb, 392a8a980, 4df33f736, d63970f41
git show --name-only 671cb32ba | grep -c '^scripts/' → 0  (main delivery = 7 notes-only files)
gh api repos/FindDataTechnology/platform/contents/scripts/test-pack-memory-noop.mjs
  → {"sha":"084a07ed9e7b2191efc361cfdc95b38b6f2b790f","size":10214} (235 lines, pre-change)
gh api repos/FindDataTechnology/platform/commits/main → 4c08c53082bb86b5bdf67075931a71ebace92b40
gh api actions/runs?head_sha=d63970f41… → 0 ; actions/runs?branch=drive/fix-pack-memory-noop-stale-baseline → 0
```

Root cause (why repeated rounds cannot self-unblock):

- All 10 delivery commits on origin/main for this card are notes-only; the script was committed on
  the lane branch in 6390810fb / 392a8a980 / 4df33f736 (and again in d63970f41), never on main.
- The later delivery commits that carry the script are incremental patches relative to the lane's
  381-line version, so they cannot cherry-pick onto main's 235-line blob — and
  `lib/delivery-land.js:120-126` also refuses (`conflicts = mainFiles ∩ deliverySet`) whenever
  main already got a prior delivery of the same card (notes overlap).
- `scripts/probe-delivered-files-in-main.mjs:28` only checks `git cat-file -e gitee/main:<file>`,
  so it stays green while main carries the stale 235-line blob — no probe catches this drift.
- Any further implementer edit only adds an incremental lane patch; the collector commits against
  lane HEAD, so it cannot rewrite main's base. Implementer is barred from commit / merge main.

## Needed from main window / steward (not implementer authority)

1. Rescue lane's **full file content** onto main (not cherry-pick):
   `git -C <main worktree> checkout origin/drive/fix-pack-memory-noop-stale-baseline -- scripts/test-pack-memory-noop.mjs`
   plus `tasks.md`/`proposal.md` (or `node scripts/tide-rescue-lane-files.mjs`), commit + push gitee main.
   Verify `git show gitee/main:scripts/test-pack-memory-noop.mjs | wc -l` = 381 and markers > 0.
2. Let the public snapshot pick it up; get a green GitHub Actions run whose unit shard covers
   `scripts/test-pack-memory-noop.mjs` (ci-tiered-plan: scripts/ edit ⇒ tier=code, unit_mode=all).
3. Re-run `node scripts/tide-regate.mjs bl-fix-pack-memory-noop-stale-baseline --role verifier`.

## Files changed this round

- openspec/changes/fix-pack-memory-noop-stale-baseline/notes/implementer.r25.md (this note only)