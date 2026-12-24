# Implementer round r42 — fix-pack-memory-noop-stale-baseline

- at: 2026-12-20 (UTC+8)
- wave: backlog-1797728454402-l0uptx
- branch: drive/fix-pack-memory-noop-stale-baseline
- baseline / HEAD: 859e2acd07fb57cc9412733614c0dd8867232e95 (= origin branch head)
- outcome: **no feature edit needed — tasks 1.1–1.6 already `[x]` and implemented at HEAD
  (`scripts/test-pack-memory-noop.mjs` 381 lines, blob `e2b36f27`, worktree == HEAD). BLOCKED on
  ② verification-chain-must-reach-the-judge: the implementation exists only on the lane branch;
  gitee main (4303a9ca1) still carries the 235-line pre-change file (blob `084a07ed`) and the
  pre-change tasks.md; the public snapshot (4de724f344) still carries the same 235-line blob, and
  no CI run covers any sha containing the implementation.**

## Fresh acceptance (this round)

```
openspec context --json
→ root.path=/Users/chengsishi/finddata/paas-tide-drive-fix-pack-memory-noop-stale-baseline-wt

git rev-parse HEAD → 859e2acd07fb57cc9412733614c0dd8867232e95
git rev-parse HEAD:scripts/test-pack-memory-noop.mjs → e2b36f27dabed09c1921bd3dcc7445a568220b5d
wc -l scripts/test-pack-memory-noop.mjs → 381
git status --porcelain -- scripts/test-pack-memory-noop.mjs → (empty; worktree == HEAD)
grep -c '^- \[x\]' openspec/.../tasks.md → 6 ; grep -c '^- \[ \]' → 0

node --test scripts/test-pack-memory-noop.mjs
→ ℹ tests 5 / pass 1 / fail 0 / skipped 4, rc=0
  ✔ memory findings never fire on manifests that declare no memory
  ﹣ 4 differential tests skip: "the introducing commit is this export's root (no parent) — nothing to compare against"

node scripts/unit-shard.mjs --list-runnable | grep -n pack-memory-noop
→ 1032:scripts/test-pack-memory-noop.mjs   (in the CI unit lane)

openspec validate fix-pack-memory-noop-stale-baseline --strict
→ Change 'fix-pack-memory-noop-stale-baseline' is valid (skip_specs INFO), rc=0
```

## Red-green negative control (this round, `$TMPDIR` export-root scratch tree; removed, TMP_CLEANED=yes)

```
git archive HEAD -- lib scripts/test-pack-memory-noop.mjs scripts/lib packages package.json | tar -x -C "$TMP"
cd "$TMP" && git init -q && git add -A && git commit -qm "export root snapshot"   # DEPTH=1
[A] 未注入: node --test scripts/test-pack-memory-noop.mjs → tests 5 / pass 1 / fail 0 / skipped 4, RC_A=0
[B] 注入 errors.push({ error: "injected memory leak", path: "memory.schema.domain", code: "schema_domain_invalid" })
    inside validatePackManifest (lib/pack-manifest.js:2219-2220)
    → ✖ memory findings never fire on manifests that declare no memory
      actual 列出 12 条非 memory manifest → schema_domain_invalid (test-pack-memory-noop.mjs:309)
      tests 5 / pass 0 / fail 1 / skipped 4, RC_B=1
[C] git checkout -- lib/pack-manifest.js → tests 5 / pass 1 / fail 0 / skipped 4, RC_C=0
```

## BLOCKED — ② verification-chain-must-reach-the-judge (fresh facts, this round)

```
git ls-remote origin refs/heads/main refs/heads/drive/fix-pack-memory-noop-stale-baseline
→ 4303a9ca1ef33b94cd5ac2758fed5a643ce8fd38  refs/heads/main
→ 859e2acd07fb57cc9412733614c0dd8867232e95  refs/heads/drive/fix-pack-memory-noop-stale-baseline
git ls-remote github refs/heads/main
→ 4de724f344dca3ddc774ae0b48ba32d5ed2c1a6d  refs/heads/main

git show origin/main:scripts/test-pack-memory-noop.mjs | wc -l → 235
git rev-parse origin/main:scripts/test-pack-memory-noop.mjs → 084a07ed9e7b2191efc361cfdc95b38b6f2b790f

gh run list --repo FindDataTechnology/platform --commit 859e2acd07fb57cc9412733614c0dd8867232e95 --limit 5
  --json headSha,conclusion,status,databaseId → []
gh run list --repo FindDataTechnology/platform --branch drive/fix-pack-memory-noop-stale-baseline
  --limit 5 --json headSha,conclusion,status → []
```

### Why repeated rounds cannot self-unblock (unchanged)

1. Per-round delivery commits on gitee main carry only notes; main's
   `scripts/test-pack-memory-noop.mjs` stays 235 lines (blob `084a07ed`) and main's tasks.md stays
   pre-change.
2. `lib/delivery-land.js:105-123` (`planLanding`) computes the cumulative lane delta and intersects
   it with `mainFiles` → `action:"conflict"` on every re-delivery of the same card.
3. `scripts/probe-delivered-files-in-main.mjs:26-28` / `scripts/tide-rescue-lane-files.mjs:61-62,79,112`
   check existence only, so both stay green while main carries the stale blob.
4. Implementer is barred from modifying main (hard constraint ④) and from widening scope beyond the
   change's named files (⑤); the landing-pipeline files are a separate subproject/change.

### Needed from steward / main window (unblock conditions)

1. Land lane content of `scripts/test-pack-memory-noop.mjs` (381 lines / blob `e2b36f27`, from lane
   HEAD `859e2acd0`) and `openspec/changes/fix-pack-memory-noop-stale-baseline/{proposal.md,tasks.md}`
   onto gitee main (full-file rescue, not cherry-pick).
2. Let the public snapshot pick up main; obtain a green GitHub Actions run whose unit-shard log
   covers `scripts/test-pack-memory-noop.mjs` (non-empty run id, conclusion=success).
3. Re-run `node scripts/tide-regate.mjs bl-fix-pack-memory-noop-stale-baseline --role verifier` and re-review.

## Files changed this round

- openspec/changes/fix-pack-memory-noop-stale-baseline/notes/implementer.r42.md (this note only)