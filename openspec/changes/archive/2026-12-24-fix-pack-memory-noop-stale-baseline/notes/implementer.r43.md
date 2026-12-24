# Implementer round r43 — fix-pack-memory-noop-stale-baseline

- at: 2026-12-20 (UTC+8)
- wave: backlog-1797730761207-17eoa5
- branch: drive/fix-pack-memory-noop-stale-baseline (worktree)
- baseline / HEAD: 1ba44dbb59bda7d2a45762d470bb809b5732cf5b (= origin branch head; local == remote)
- outcome: **no feature edit needed — tasks 1.1–1.6 already `[x]` and implemented at HEAD
  (`scripts/test-pack-memory-noop.mjs` 381 lines, blob `e2b36f27`, worktree == HEAD). Still
  BLOCKED on ② verification-chain-must-reach-the-judge: gitee main `82a1dd38c` carries the
  235-line pre-change blob `084a07ed`, github main `e2f416055` likewise (235 lines), and no CI
  run exists for any sha containing the implementation.**

## Fresh acceptance (this round, real worktree)

```
openspec context --json
→ root.path=/Users/chengsishi/finddata/paas-tide-drive-fix-pack-memory-noop-stale-baseline-wt

git rev-parse HEAD → 1ba44dbb59bda7d2a45762d470bb809b5732cf5b
git rev-parse HEAD:scripts/test-pack-memory-noop.mjs → e2b36f27dabed09c1921bd3dcc7445a568220b5d
wc -l scripts/test-pack-memory-noop.mjs → 381
git status --porcelain -- <whitelisted impl files> → (empty; worktree == HEAD)
grep -c '^- \[x\]' openspec/.../tasks.md → 6 ; grep -c '^- \[ \]' → 0

node --test scripts/test-pack-memory-noop.mjs
→ ℹ tests 5 / pass 1 / fail 0 / skipped 4, rc=0
  ✔ memory findings never fire on manifests that declare no memory
  ﹣ 4 differential tests skip: "the introducing commit is this export's root (no parent) — nothing to compare against"

node --test scripts/test-tide-session-reap.mjs
→ ℹ tests 7 / pass 7 / fail 0 / skipped 0, rc=0

node scripts/unit-shard.mjs --list-runnable | grep -n 'pack-memory-noop\|tide-session-reap'
→ 1032:scripts/test-pack-memory-noop.mjs
→ 1342:scripts/test-tide-session-reap.mjs   (both inside the CI unit lane)

openspec validate fix-pack-memory-noop-stale-baseline --strict
→ Change 'fix-pack-memory-noop-stale-baseline' is valid (skip_specs INFO), rc=0
```

## Key implementation anchors (HEAD)

- scripts/test-pack-memory-noop.mjs:108 — `MEMORY_WIRED_CODES` derived from lib/pack-memory.js
  (26 codes) + `agent_memory_guidance_must` (derived from lib/pack-manifest.js) = 27.
- scripts/test-pack-memory-noop.mjs:136-156 — `driftKey` full (label,before,after) key +
  `ACCEPTED_DRIFT` 2-entry whitelist; loop filters at :256.
- scripts/test-pack-memory-noop.mjs:267 — "memory findings never fire on manifests that declare
  no memory"; vacuous-guard at :291 and :296.

## BLOCKED — ② verification-chain-must-reach-the-judge (fresh facts, this round)

```
git ls-remote origin refs/heads/main refs/heads/drive/fix-pack-memory-noop-stale-baseline
→ 82a1dd38c444d27289b72b632b0c9237eb6e8541  refs/heads/main
→ 1ba44dbb59bda7d2a45762d470bb809b5732cf5b  refs/heads/drive/fix-pack-memory-noop-stale-baseline
git ls-remote github refs/heads/main
→ e2f416055a17eaa2842f2f47afe8d8dc516327c3  refs/heads/main

git show origin/main:scripts/test-pack-memory-noop.mjs | wc -l → 235
git rev-parse origin/main:scripts/test-pack-memory-noop.mjs → 084a07ed9e7b2191efc361cfdc95b38b6f2b790f
git show origin/main:openspec/.../tasks.md | grep -c '^- \[x\]' → 0
git show github/main:scripts/test-pack-memory-noop.mjs | wc -l → 235

gh run list --repo FindDataTechnology/platform --commit 1ba44dbb59bda7d2a45762d470bb809b5732cf5b --limit 5 --json headSha,conclusion,status,databaseId → []
gh run list --repo FindDataTechnology/platform --branch drive/fix-pack-memory-noop-stale-baseline --limit 5 --json headSha,conclusion,status,databaseId → []
```

### Why repeated rounds cannot self-unblock (unchanged from r42)

1. Per-round delivery commits on gitee main carry only notes; main's
   `scripts/test-pack-memory-noop.mjs` stays 235 lines (blob `084a07ed`) and main's tasks.md stays
   pre-change (0 checked).
2. `lib/delivery-land.js:105-123` (`planLanding`) computes the cumulative lane delta and intersects
   it with `mainFiles` → `action:"conflict"` on every re-delivery of the same card.
3. `scripts/probe-delivered-files-in-main.mjs:26-28` / `scripts/tide-rescue-lane-files.mjs:61-62,79,112`
   check existence only, so both stay green while main carries the stale blob.
4. Implementer is barred from modifying main (hard constraint ④) and from widening scope beyond the
   change's named files (⑤); the landing-pipeline files are a separate subproject/change.

### Needed from steward / main window (unblock conditions)

1. Land lane content of `scripts/test-pack-memory-noop.mjs` (381 lines / blob `e2b36f27`, from lane
   HEAD `1ba44dbb5`) and `openspec/changes/fix-pack-memory-noop-stale-baseline/{proposal.md,tasks.md}`
   (and the branch's `scripts/tide-session-reap.mjs` + `scripts/test-tide-session-reap.mjs` +
   `scripts/unit-shard.mjs` if not already on main) onto gitee main (full-file rescue, not
   cherry-pick).
2. Let the public snapshot pick up main; obtain a green GitHub Actions run whose unit-shard log
   covers `scripts/test-pack-memory-noop.mjs` (non-empty run id, conclusion=success).
3. Re-run `node scripts/tide-regate.mjs bl-fix-pack-memory-noop-stale-baseline --role verifier` and re-review.

## Files changed this round

- openspec/changes/fix-pack-memory-noop-stale-baseline/notes/implementer.r43.md (this note only)