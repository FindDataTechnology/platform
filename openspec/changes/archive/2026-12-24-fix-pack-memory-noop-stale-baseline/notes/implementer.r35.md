# Implementer round r35 — fix-pack-memory-noop-stale-baseline

- at: 2026-12-20T07:45Z (2026-12-20 07:45 UTC+8)
- branch: drive/fix-pack-memory-noop-stale-baseline
- HEAD: 2214ac19fd9ff9a1cb69d6b56a2a7ab472d42ba4 (= origin lane head, `git ls-remote` fresh)
- outcome: **no feature edit possible — tasks 1.1–1.6 already `[x]`, worktree == HEAD for
  every change file; BLOCKED on ② verification-chain-must-reach-the-judge (the 381-line
  implementation is still only on the lane branch; gitee/public main carry the 235-line
  pre-change file and no CI run covers any sha containing it).**

## Fresh acceptance (this round)

```
git status --porcelain -- scripts/test-pack-memory-noop.mjs lib/pack-manifest.js lib/pack-memory.js scripts/unit-shard.mjs openspec/changes/fix-pack-memory-noop-stale-baseline/{tasks.md,proposal.md}
→ (empty; worktree == HEAD)

git rev-parse HEAD → 2214ac19fd9ff9a1cb69d6b56a2a7ab472d42ba4
wc -l scripts/test-pack-memory-noop.mjs → 381
git rev-parse HEAD:scripts/test-pack-memory-noop.mjs → e2b36f27dabed09c1921bd3dcc7445a568220b5d
git hash-object scripts/test-pack-memory-noop.mjs → e2b36f27dabed09c1921bd3dcc7445a568220b5d
grep -c '^- \[x\]' tasks.md → 6 ; grep -c '^- \[ \]' tasks.md → 0

node --test scripts/test-pack-memory-noop.mjs
→ tests 5 / pass 1 / fail 0 / skipped 4, rc=0
  ✔ memory findings never fire on manifests that declare no memory
  ﹣ 4 differential tests skip: "the introducing commit is this export's root (no parent) — nothing to compare against"

node scripts/unit-shard.mjs --list-runnable | grep -n pack-memory-noop
→ 1032:scripts/test-pack-memory-noop.mjs   (CI reader wiring present)

openspec context --json → root.path=/Users/chengsishi/finddata/paas-tide-drive-fix-pack-memory-noop-stale-baseline-wt
openspec validate fix-pack-memory-noop-stale-baseline --strict
→ Change 'fix-pack-memory-noop-stale-baseline' is valid (skip_specs INFO), rc=0
```

## Red-green negative control (this round, `$TMPDIR` export-root scratch tree; removed, CLEANED=yes)

```
git archive HEAD -- lib packages package.json scripts/test-pack-memory-noop.mjs scripts/lib | tar -x -C "$TMP"
cd "$TMP" && git init -q && git add -A && git commit -qm "export root snapshot"   # depth=1
[A] 未注入: node --test scripts/test-pack-memory-noop.mjs → tests 5 / pass 1 / fail 0 / skipped 4, RC_A=0
[B] validatePackManifest 开头注入 errors.push({ error: "injected memory leak", path: "memory.schema.domain", code: "schema_domain_invalid" })
    → ✖ memory findings never fire on manifests that declare no memory
      AssertionError: memory wiring fired on manifests without memory:
      tests 5 / pass 0 / fail 1 / skipped 4, RC_B=1
[C] git checkout -- lib/pack-manifest.js → tests 5 / pass 1 / fail 0 / skipped 4, RC_C=0
```

## BLOCKED — ② verification-chain-must-reach-the-judge (fresh facts, 2026-12-20T07:45Z)

```
git ls-remote origin refs/heads/main refs/heads/drive/fix-pack-memory-noop-stale-baseline
→ 73701688c422df496c6e3ccbf15d4ea7707d95e0  refs/heads/main
→ 2214ac19fd9ff9a1cb69d6b56a2a7ab472d42ba4  refs/heads/drive/fix-pack-memory-noop-stale-baseline

git fetch origin main → FETCH_HEAD = 73701688c422df496c6e3ccbf15d4ea7707d95e0 (2026-12-20 07:33:23 +0800)
git show FETCH_HEAD:scripts/test-pack-memory-noop.mjs | wc -l → 235
git rev-parse FETCH_HEAD:scripts/test-pack-memory-noop.mjs → 084a07ed9e7b2191efc361cfdc95b38b6f2b790f
git rev-parse HEAD:scripts/test-pack-memory-noop.mjs → e2b36f27dabed09c1921bd3dcc7445a568220b5d
git show origin/main:openspec/changes/fix-pack-memory-noop-stale-baseline/tasks.md | grep -c '^- \[x\]' → 0

gh run list --repo FindDataTechnology/platform --commit 2214ac19fd9ff9a1cb69d6b56a2a7ab472d42ba4 --limit 5 --json headSha,conclusion,status,databaseId → []
gh run list --repo FindDataTechnology/platform --branch drive/fix-pack-memory-noop-stale-baseline --limit 5 --json headSha,conclusion,status,databaseId → []
gh api repos/FindDataTechnology/platform/contents/scripts/test-pack-memory-noop.mjs --jq '{sha:.sha,size:.size}'
→ {"sha":"084a07ed9e7b2191efc361cfdc95b38b6f2b790f","size":10214}   (pre-change blob, 235 lines)
gh api repos/FindDataTechnology/platform/commits/main --jq '{sha:.sha,date:.commit.committer.date,msg:.commit.message}'
→ {"date":"2026-12-19T23:00:32Z","msg":"snapshot: paas gitee/main 5282cf602 [lineage-unreadable: lineage probe output unparseable]","sha":"5061a24c8e025cbfeb9553a1d3e27744a00bb2ad"}
gh api repos/FindDataTechnology/platform/branches --jq '.[].name'
→ ci/harness-verify, ci-chat-fixes, facet-cli-v0.3.0, main
```

### Why the loop never reaches the judge (new measurement this round)

The per-round mainline 交付 commits do NOT carry the lane branch's implementation
history — they replay only that round's worktree delta. Evidence:

```
lane r24 commit d63970f41 (2026-12-20 04:06:02 +0800) DID touch scripts/test-pack-memory-noop.mjs (+45/-…)
main 交付 commit 9460f379b (2026-12-20 04:14:58 +0800) contains ONLY notes/*.md (5 files, 129 insertions)
git show 9460f379b:scripts/test-pack-memory-noop.mjs | wc -l → 235   (still pre-change)
git merge-base --is-ancestor d63970f41 origin/main → NOT in main
```

So every round's implementation edit was committed to the lane branch
(drive/fix-pack-memory-noop-stale-baseline) and never applied to main; later rounds only
add note files, which is all main receives. Neither the implementer nor this round may
merge main (steward-only), and pushing the private-history lane branch to the public
snapshot repo would publish unscrubbed private history (snapshots come from the steward
pipeline only).

## Needed from steward / main window

1. Land `scripts/test-pack-memory-noop.mjs` (381 lines / blob `e2b36f27`, from lane
   HEAD `2214ac19f`) and `openspec/changes/fix-pack-memory-noop-stale-baseline/{proposal.md,tasks.md}`
   onto main; verify `git show origin/main:scripts/test-pack-memory-noop.mjs | wc -l` = 381.
   (Root cause to fix in the harvest path: lane commits are not being carried to main —
   only the current round's worktree delta is.)
2. Let the public snapshot pick up main; get a green GitHub Actions unit-shard run
   covering `scripts/test-pack-memory-noop.mjs` (`gh run list` non-empty,
   conclusion=success), then re-run
   `node scripts/tide-regate.mjs bl-fix-pack-memory-noop-stale-baseline --role verifier`.

## Files changed this round

- openspec/changes/fix-pack-memory-noop-stale-baseline/notes/implementer.r35.md (this note only)