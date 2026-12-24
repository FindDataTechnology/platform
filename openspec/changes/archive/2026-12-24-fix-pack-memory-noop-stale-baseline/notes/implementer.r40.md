# Implementer round r40 — fix-pack-memory-noop-stale-baseline

- at: 2026-12-20T08:38+08:00 (2026-12-20T00:38Z)
- wave: backlog-1797726943335-9pnzv3
- branch: drive/fix-pack-memory-noop-stale-baseline
- HEAD: 455d504505b03f21bb8f5dc57629c3089ff3e97b (= prompt baseline = lane head)
- outcome: **no feature edit needed/possible — tasks 1.1–1.6 all `[x]`, worktree == HEAD for every
  change file (`scripts/test-pack-memory-noop.mjs` 381 lines, blob e2b36f27); BLOCKED on ②
  verification-chain-must-reach-the-judge: the implementation exists only on the lane branch; gitee
  main and public main still carry the 235-line pre-change file and pre-change tasks.md, and no CI
  run covers any sha containing the implementation.**

## Fresh acceptance (this round)

```
git status --porcelain -- scripts/test-pack-memory-noop.mjs lib/pack-manifest.js lib/pack-memory.js \
  scripts/unit-shard.mjs openspec/changes/fix-pack-memory-noop-stale-baseline/{tasks.md,proposal.md}
→ (empty; worktree == HEAD)

git rev-parse HEAD → 455d504505b03f21bb8f5dc57629c3089ff3e97b
git rev-parse HEAD:scripts/test-pack-memory-noop.mjs → e2b36f27dabed09c1921bd3dcc7445a568220b5d
git hash-object scripts/test-pack-memory-noop.mjs    → e2b36f27dabed09c1921bd3dcc7445a568220b5d
wc -l scripts/test-pack-memory-noop.mjs → 381
grep -c '^- \[x\]' tasks.md → 6 ; grep -c '^- \[ \]' tasks.md → 0

node --test scripts/test-pack-memory-noop.mjs
→ ℹ tests 5 / pass 1 / fail 0 / skipped 4, rc=0
  ✔ memory findings never fire on manifests that declare no memory
  ﹣ 4 differential tests skip: "the introducing commit is this export's root (no parent) — nothing to compare against"
    (worktree is shallow: git rev-parse --is-shallow-repository → true; git rev-list --count HEAD → 477)

derived MEMORY_WIRED_CODES (same regex as :108-114):
  lib/pack-memory.js literal unique codes: 26 | manifest memory fail msgs: 1 (deriveCode → agent_memory_guidance_must) → total 27

node scripts/unit-shard.mjs --list-runnable | grep -n pack-memory-noop
→ 1032:scripts/test-pack-memory-noop.mjs   (in the CI unit lane)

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
→ d48cf1ec67a39d45aa0d9adfab3125dcf0ad2723  refs/heads/main
→ 455d504505b03f21bb8f5dc57629c3089ff3e97b  refs/heads/drive/fix-pack-memory-noop-stale-baseline
  (lane branch IS pushed and equals local HEAD)

git merge-base HEAD origin/main → 6c6813b0520e2f3f1743b6b0a40033b092c38642
git merge-base --is-ancestor HEAD origin/main → rc=1
for c in d63970f41 4df33f736 392a8a980 6390810fb: → NOT in main (4/4 lane code commits absent)

git show origin/main:scripts/test-pack-memory-noop.mjs | wc -l → 235
git rev-parse origin/main:scripts/test-pack-memory-noop.mjs → 084a07ed9e7b2191efc361cfdc95b38b6f2b790f
git show origin/main:openspec/changes/fix-pack-memory-noop-stale-baseline/tasks.md | grep -c '^- \[x\]' → 0
git rev-parse origin/main:openspec/changes/fix-pack-memory-noop-stale-baseline/tasks.md → 95576f885bbe9f59fadcace506afad21f31b6841
git rev-parse HEAD:openspec/changes/fix-pack-memory-noop-stale-baseline/tasks.md → 2d6bd6b924d34b16e090c8b27d3e8a3d05648a4e

gh api repos/FindDataTechnology/platform/commits/main --jq '{sha,date,msg}'
  → {"sha":"c855ebefd5b2c5e8d3d78043b99090d95c6a6cd1","date":"2026-12-20T00:19:28Z",
     "msg":"snapshot: paas gitee/main d06fa62e4 [lineage-unreadable: lineage probe output unparseable]"}
gh api repos/FindDataTechnology/platform/contents/scripts/test-pack-memory-noop.mjs --jq '{sha,size}'
  → {"sha":"084a07ed9e7b2191efc361cfdc95b38b6f2b790f","size":10214}   (pre-change 235-line blob)
gh run list --repo FindDataTechnology/platform --commit 455d50450... --limit 5 → []
gh run list --repo FindDataTechnology/platform --branch drive/fix-pack-memory-noop-stale-baseline → []
gh run list --repo FindDataTechnology/platform --limit 3
  → latest runs on c855ebefd (snapshot of the pre-change 235-line file): 50558639998 in_progress,
    50558639995/50558639989 success — none covers the 381-line implementation.
```

### Why repeated rounds cannot self-unblock (unchanged)

1. Collector's per-round delivery commit carries only that round's worktree delta (notes files);
   the implementation edits on the lane branch (d63970f41 r24, 4df33f736, 392a8a980, 6390810fb)
   have never been on main — main's `scripts/test-pack-memory-noop.mjs` stays 235 lines
   (blob `084a07ed`) and main's tasks.md stays all `[ ]` (blob `95576f88`).
2. `lib/delivery-land.js:105-123` (`planLanding`) computes `deliveryFiles` via
   `git diff --name-only main...deliverySha` (cumulative lane delta since merge-base) and intersects
   it with `mainFiles` (`mergeBase..main`; contains this card's earlier notes/tasks.md) →
   `action:"conflict"` for every subsequent delivery of the same card.
3. `scripts/probe-delivered-files-in-main.mjs:26-28` and `scripts/tide-rescue-lane-files.mjs:61-62,79,112`
   only check existence (`git cat-file -e gitee/main:<file>`) / skip when `existsSync(dest)`, so both
   stay green while main carries the stale 235-line blob and stale tasks.md; stale content is
   invisible to the rescue path.
4. Implementer is barred from committing/merging main (hard constraint ④) and from widening scope
   beyond the change's named file (⑤). No implementer edit within `scripts/test-pack-memory-noop.mjs`
   can rewrite main's base.

## Needed from steward / main window (unblock conditions)

1. Land the full lane content of `scripts/test-pack-memory-noop.mjs` (381 lines / blob `e2b36f27`)
   and `openspec/changes/fix-pack-memory-noop-stale-baseline/{proposal.md,tasks.md}`
   (tasks.md blob `2d6bd6b9`, 6 `[x]`) onto gitee main (full-file rescue, not cherry-pick: e.g.
   `git checkout drive/fix-pack-memory-noop-stale-baseline -- scripts/test-pack-memory-noop.mjs openspec/changes/fix-pack-memory-noop-stale-baseline/{proposal.md,tasks.md}`,
   or fix `planLanding` + `tide-rescue-lane-files` content comparison); verify
   `git show origin/main:scripts/test-pack-memory-noop.mjs | wc -l` = 381 and blob = `e2b36f27`.
2. Let the public snapshot pick up main; obtain a green GitHub Actions run whose unit-shard log
   covers `scripts/test-pack-memory-noop.mjs` (`gh run list` non-empty, conclusion=success).
3. Re-run `node scripts/tide-regate.mjs bl-fix-pack-memory-noop-stale-baseline --role verifier` and re-review.

## Files changed this round

- openspec/changes/fix-pack-memory-noop-stale-baseline/notes/implementer.r40.md (this note only)