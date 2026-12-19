# Implementer round r20 — fix-pack-memory-noop-stale-baseline

- at: 2026-12-20
- wave: backlog-1797707764656-w87xj5
- branch: drive/fix-pack-memory-noop-stale-baseline
- HEAD: b099e73d53ccd1c8a378c1004b3348e82f8bd39a (equals origin lane branch; equals card baseline)
- outcome: no product change needed this round; tasks 1.1–1.5 all `[x]`; acceptance re-run green + fresh red-green mutation proof.

## Re-verified this round (no edits to product code)

- `node --test scripts/test-pack-memory-noop.mjs`
  → tests 5 / pass 5 / fail 0 / skipped 0 (rc=0)
  (✔ every pre-existing manifest validates identically before and after the wiring;
   ✔ memory findings never fire on manifests that declare no memory;
   ✔ the battery actually exercises errors; ✔ declaring memory ADDS findings and removes none;
   ✔ an invalid legacy memory_scope is now refused, and that is deliberate)
- `openspec validate fix-pack-memory-noop-stale-baseline --strict`
  → `Change 'fix-pack-memory-noop-stale-baseline' is valid` (rc=0; skip_specs: true)
- Derived `MEMORY_WIRED_CODES` from `lib/pack-memory.js` (same regex as
  `scripts/test-pack-memory-noop.mjs:101`) → **26** distinct codes
  (`["identity_invalid", …, "write_target_own"]`), matches tasks.md 1.4 count.
- Fresh red-green proof (criterion-must-fire-on-real-data):
  injected `errors.push({ code: "memory_key_unknown", … })` before the final
  `return errors;` of `validatePackManifest` in `lib/pack-manifest.js`
  → mutated run **1 pass / 4 fail**, rc=1 (the CI-only criterion
  `memory findings never fire on manifests that declare no memory` goes red);
  restored from byte-identical backup (sha256 equal, `git diff --quiet` rc=0)
  → **5 pass / 0 fail**, rc=0.
- `git status --porcelain -- scripts/test-pack-memory-noop.mjs lib/pack-memory.js lib/pack-manifest.js`
  → empty (clean vs HEAD).

## Blocked arm — verification-chain-must-reach-the-judge (stage 4: public CI)

Latest verifier note `notes/verify-1797707771101.md` (2026-12-19T19:16:11Z):

- file-whitelist: pass; acceptance: pass; openspec: pass; lint: pass
- **ci: unknown — `pushed base 3676ae1ea cannot stand for judged b099e73d5: pushed base is not an ancestor of judged` (parallel rewrite)**

Facts measured this round:

- `git ls-remote origin refs/heads/main refs/heads/drive/fix-pack-memory-noop-stale-baseline`
  → lane `b099e73d5…`, main `3676ae1ea…`
- `git show origin/main:scripts/test-pack-memory-noop.mjs | wc -l` → **235** (vs 356 at HEAD),
  `grep -c ACCEPTED_DRIFT` on main's copy → **0**;
  `git show origin/main:openspec/changes/fix-pack-memory-noop-stale-baseline/tasks.md` shows
  `- [ ] 1.1 / - [ ] 1.2` → main still carries the pre-change file and unticked tasks.
- `git merge-base --is-ancestor origin/main HEAD` rc=1; `HEAD origin/main` rc=1 (diverged lineages).
- Only main snapshots are judged by public CI; no snapshot names b099e73d5 or an ancestor carrying
  the change.

What would unblock (steward/主理人 action — implementer 永不合并 main):
1. steward merges `drive/fix-pack-memory-noop-stale-baseline` (b099e73d5) into main carrying the
   356-line `scripts/test-pack-memory-noop.mjs` and ticked `tasks.md`.
2. a public snapshot whose base contains the merge is published and its `CI` run is green,
   then re-run `node scripts/tide-regate.mjs bl-fix-pack-memory-noop-stale-baseline --role verifier`.

External-fact wait, not a code defect; no code edit this round.

## Files changed this round

- `openspec/changes/fix-pack-memory-noop-stale-baseline/notes/implementer.r20.md` (this note; whitelisted)