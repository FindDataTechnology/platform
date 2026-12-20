# Implementer round r38 — fix-pack-memory-noop-stale-baseline

- at: 2026-12-20T08:2x+08:00 (2026-12-20T00:2xZ)
- wave: backlog-1797725272006-2fh88d
- branch: drive/fix-pack-memory-noop-stale-baseline
- HEAD: 1a631f4c0ceaea457fd717b5fa3b7efa9a75bca8 (= lane head = prompt baseline)
- outcome: **no feature edit needed/possible — tasks 1.1–1.6 all `[x]`, worktree == HEAD for every
  change file; BLOCKED on ② verification-chain-must-reach-the-judge: the 381-line implementation
  (blob e2b36f27) is still only on the lane branch; gitee main and public main carry the 235-line
  pre-change file and no CI run covers any sha containing it.**

## Fresh acceptance (this round)

```
git status --porcelain -- scripts/test-pack-memory-noop.mjs lib/pack-manifest.js lib/pack-memory.js \
  scripts/unit-shard.mjs openspec/changes/fix-pack-memory-noop-stale-baseline/{tasks.md,proposal.md}
→ (empty; worktree == HEAD)

git rev-parse HEAD → 1a631f4c0ceaea457fd717b5fa3b7efa9a75bca8
git rev-parse HEAD:scripts/test-pack-memory-noop.mjs → e2b36f27dabed09c1921bd3dcc7445a568220b5d
git hash-object scripts/test-pack-memory-noop.mjs    → e2b36f27dabed09c1921bd3dcc7445a568220b5d
wc -l scripts/test-pack-memory-noop.mjs → 381
grep -c '^- \[x\]' tasks.md → 6 ; grep -c '^- \[ \]' tasks.md → 0

node --test scripts/test-pack-memory-noop.mjs
→ ℹ tests 5 / pass 1 / fail 0 / skipped 4, rc=0
  ✔ memory findings never fire on manifests that declare no memory
  ﹣ 4 differential tests skip: "the introducing commit is this export's root (no parent) — nothing to compare against"
    (worktree is shallow: git rev-parse --is-shallow-repository → true; git rev-list --count HEAD → 474)

derived MEMORY_WIRED_CODES (same regex as :108-114):
  lib/pack-memory.js literal unique codes: 26 | manifest memory fail msgs: 1 (agent_memory_guidance_must) → total 27

node scripts/unit-shard.mjs --list-runnable | grep -n pack-memory-noop
→ 1032:scripts/test-pack-memory-noop.mjs   (in the CI unit lane)

grep -n memory refs in lib/pack-manifest.js: 2568/2569 (a.memory / a.memory_scope outer guard),
3238 (manifest.memory) — unchanged.
ACCEPTED_DRIFT at scripts/test-pack-memory-noop.mjs:136-173, filter :256; history-free criterion :267-310.

openspec context --json → root.path=/Users/chengsishi/finddata/paas-tide-drive-fix-pack-memory-noop-stale-baseline-wt
openspec validate fix-pack-memory-noop-stale-baseline --strict
→ Change 'fix-pack-memory-noop-stale-baseline' is valid, rc=0 (skip_specs INFO)
```

## Red-green negative control (this round, `$TMPDIR` export-root scratch tree; removed, TMP_CLEANED=yes)

```
git archive HEAD -- lib packages package.json scripts/test-pack-memory-noop.mjs scripts/lib | tar -x -C "$TMP"
cd "$TMP" && git init -q && git add -A && git commit -qm "export root snapshot"   # depth=1
[A] 未注入: node --test scripts/test-pack-memory-noop.mjs → tests 5 / pass 1 / fail 0 / skipped 4, RC_A=0
[B] 注入 errors.push({ error: "injected memory leak", path: "memory.schema.domain", code: "schema_domain_invalid" })
    于 validatePackManifest 入口（lib/pack-manifest.js:2219-2221）
    → ✖ memory findings never fire on manifests that declare no memory (test-pack-memory-noop.mjs:309)
      AssertionError: actual 列出 12 条非 memory manifest → schema_domain_invalid
      tests 5 / pass 0 / fail 1 / skipped 4, RC_B=1
[C] git checkout -- lib/pack-manifest.js → tests 5 / pass 1 / fail 0 / skipped 4, RC_C=0
```

## BLOCKED — ② verification-chain-must-reach-the-judge (fresh facts, this round)

```
git ls-remote origin refs/heads/main refs/heads/drive/fix-pack-memory-noop-stale-baseline
→ 9df58fc43e77051b591123ae37ecaef596c9b322  refs/heads/main
→ 1a631f4c0ceaea457fd717b5fa3b7efa9a75bca8  refs/heads/drive/fix-pack-memory-noop-stale-baseline

git log --oneline -20 origin/main
→ latest 交付 commits for this card (9df58fc43, 9515f6b61, 73701688c, fb58fa2cb, 3ce74111c, 25972c98f)
  each adds ONLY notes/*.md (5 files) — no code.
git merge-base --is-ancestor d63970f41 origin/main → rc=1 (also 4df33f736 / 392a8a980 / 6390810fb: NOT in main;
  lane commits that touched scripts/test-pack-memory-noop.mjs are absent from main)
git merge-base HEAD origin/main → 6c6813b0520e2f3f1743b6b0a40033b092c38642
git merge-base --is-ancestor HEAD origin/main → rc=1

git show origin/main:scripts/test-pack-memory-noop.mjs | wc -l → 235
git rev-parse origin/main:scripts/test-pack-memory-noop.mjs → 084a07ed9e7b2191efc361cfdc95b38b6f2b790f
git show origin/main:openspec/changes/fix-pack-memory-noop-stale-baseline/tasks.md | grep -c '^- \[x\]' → 0

gh run list --repo FindDataTechnology/platform --commit 1a631f4c0... --limit 5 --json ... → []
gh api repos/FindDataTechnology/platform/contents/scripts/test-pack-memory-noop.mjs --jq '{sha,size}'
  → {"sha":"084a07ed9e7b2191efc361cfdc95b38b6f2b790f","size":10214}   (pre-change 235-line blob)
gh api repos/FindDataTechnology/platform/commits/main --jq '{sha,date,msg}'
  → {"sha":"c49d3ba85915b1f65307ac0bbb1d76664349b1fe","date":null,
     "msg":"snapshot: paas gitee/main 9515f6b61 [lineage-unreadable: lineage probe output unparseable]"}
```

### Why repeated rounds cannot self-unblock (unchanged)

1. Collector's per-round delivery commit carries only that round's worktree delta (notes files);
   the implementation edits on the lane branch (`d63970f41` r24, `4df33f736`, `392a8a980`,
   `6390810fb`) have never been on main — main's `scripts/test-pack-memory-noop.mjs` stays 235
   lines (blob `084a07ed`).
2. `lib/delivery-land.js:105-123` (`planLanding`) computes `deliveryFiles` via
   `git diff --name-only main...deliverySha` (cumulative lane delta since merge-base) and intersects
   it with `mainFiles` (`mergeBase..main`; contains this card's earlier notes/tasks.md) →
   `action:"conflict"` for every subsequent delivery of the same card.
3. `scripts/probe-delivered-files-in-main.mjs:26-28` and `scripts/tide-rescue-lane-files.mjs:61-62,79,112`
   only check existence (`git cat-file -e gitee/main:<file>`) / skip when `existsSync(dest)`, so both
   stay green while main carries the stale 235-line blob; stale content is invisible to the rescue path.
4. Implementer is barred from committing/merging main (hard constraint ④) and from widening scope
   beyond the change's named file (⑤). No implementer edit within `scripts/test-pack-memory-noop.mjs`
   can rewrite main's base.

## Needed from steward / main window (unblock conditions)

1. Land the full lane content of `scripts/test-pack-memory-noop.mjs` (381 lines / blob `e2b36f27`,
   from lane HEAD `1a631f4c0`) and `openspec/changes/fix-pack-memory-noop-stale-baseline/{proposal.md,tasks.md}`
   onto gitee main (full-file rescue, not cherry-pick: e.g.
   `git checkout drive/fix-pack-memory-noop-stale-baseline -- scripts/test-pack-memory-noop.mjs openspec/changes/fix-pack-memory-noop-stale-baseline/{proposal.md,tasks.md}`,
   or fix `planLanding` + `tide-rescue-lane-files` content comparison); verify
   `git show origin/main:scripts/test-pack-memory-noop.mjs | wc -l` = 381 and blob = `e2b36f27`.
2. Let the public snapshot pick up main; obtain a green GitHub Actions run whose unit-shard log
   covers `scripts/test-pack-memory-noop.mjs` (`gh run list` non-empty, conclusion=success).
3. Re-run `node scripts/tide-regate.mjs bl-fix-pack-memory-noop-stale-baseline --role verifier` and re-review.

## Files changed this round

- openspec/changes/fix-pack-memory-noop-stale-baseline/notes/implementer.r38.md (this note only)