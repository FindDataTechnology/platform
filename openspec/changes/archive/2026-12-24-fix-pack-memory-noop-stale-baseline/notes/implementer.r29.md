# Implementer round r29 — fix-pack-memory-noop-stale-baseline

- at: 2026-12-20 (UTC+8)
- branch: drive/fix-pack-memory-noop-stale-baseline
- baseline / HEAD: 31ff0f793d2a743adc1fbeb78aa23917c406605a (= origin lane head)
- outcome: **no feature edit possible — tasks 1.1–1.6 already `[x]`; BLOCKED on ② verification-chain-must-reach-the-judge (stage 4: public main/CI never ran the 381-line implementation).**

## Fresh acceptance (this round)

```
git diff HEAD --stat -- scripts/test-pack-memory-noop.mjs lib/pack-manifest.js lib/pack-memory.js scripts/unit-shard.mjs
→ (empty; worktree == HEAD)

git show HEAD:scripts/test-pack-memory-noop.mjs | wc -l → 381
git show HEAD:scripts/test-pack-memory-noop.mjs | grep -c 'ACCEPTED_DRIFT\|MEMORY_WIRED_CODES' → 8

/opt/homebrew/bin/node --test scripts/test-pack-memory-noop.mjs   (node v26.13.0; CI uses node 25)
→ tests 5 / pass 1 / fail 0 / skipped 4, rc=0
  ✔ memory findings never fire on manifests that declare no memory
  ﹣ 4 differential tests skip: "the introducing commit is this export's root (no parent)"
    (this worktree is shallow: `git rev-parse --is-shallow-repository` → true)
  NOTE: sandbox PATH default node is v20.20.2 and dies on the `.ts` import
  (packages/core/src/lib/surfaces.ts, ERR_UNKNOWN_FILE_EXTENSION); that is an
  interpreter mismatch, not a product failure — CI's ci.yml pins node-version: 25.

openspec validate fix-pack-memory-noop-stale-baseline --strict
→ Change 'fix-pack-memory-noop-stale-baseline' is valid (skip_specs INFO), rc=0

node scripts/unit-shard.mjs --list-runnable | grep pack-memory-noop
→ 1032:scripts/test-pack-memory-noop.mjs   (CI reader wiring present)
```

## BLOCKED — ② verification-chain-must-reach-the-judge (fresh facts, 2026-12-20)

```
git fetch origin main
git show origin/main:scripts/test-pack-memory-noop.mjs | wc -l → 235
git show origin/main:scripts/test-pack-memory-noop.mjs | grep -c 'ACCEPTED_DRIFT\|MEMORY_WIRED_CODES' → 0
git merge-base --is-ancestor HEAD origin/main → rc=1
git ls-remote origin refs/heads/main refs/heads/drive/fix-pack-memory-noop-stale-baseline
→ 1f03d12555ebdb1cca52eb460e2b3ec8df475b9f  refs/heads/main
→ 31ff0f793d2a743adc1fbeb78aa23917c406605a  refs/heads/drive/fix-pack-memory-noop-stale-baseline
```

origin/main advanced (ffa9fef8e → 1f03d1255, add-agent-harness-layer merge) but
still carries the pre-change 235-line blob; the 381-line implementation exists only
on the lane branch. This is outside implementer authority (never merge/land main;
no whitelisted implementer edit can make the public-repo CI shard read the file).

## Needed from steward / main window

1. Land `scripts/test-pack-memory-noop.mjs` (381 lines, blob from HEAD 31ff0f793)
   onto main; verify `git show origin/main:scripts/test-pack-memory-noop.mjs | wc -l` = 381.
2. Let the public snapshot pick up main, get a green GitHub Actions unit-shard run
   covering scripts/test-pack-memory-noop.mjs, then re-run
   `node scripts/tide-regate.mjs bl-fix-pack-memory-noop-stale-baseline --role verifier`.

## Files changed this round

- openspec/changes/fix-pack-memory-noop-stale-baseline/notes/implementer.r29.md (this note only)