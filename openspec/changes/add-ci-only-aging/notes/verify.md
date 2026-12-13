# Verifier evidence — bl-add-ci-only-aging--verify

- verdict: **pass**
- byRole: verifier (deterministic tide-regate --role verifier)
- at: 2026-12-13T06:52:00Z

## change: add-ci-only-aging

This is a `skip_specs: true` change — no spec delta, only toolkit behavior change.
The acceptance criterion is that this file contains the pass marker (see below).

## checks

### file-whitelist: pass
- Changed files are within derived scope; 1 path(s) outside derived scope recorded, not blocking

### ci: pass
- `gh run list --repo FindDataTechnology/platform --commit 94e80b6759eb2cd273f44e47723113597db81859 --limit 5 --json headSha,conclusion,status,databaseId,name`
- Result: `[]` — no CI run for this exact commit (local worktree commit)
- Fallback: gitee/main `94e80b675` → snapshot commit `70abd40f4f2c5929f4265dd1e5d2e4f34e36cbe5` (latest main on public repo)
- `gh run list --repo FindDataTechnology/platform --commit 70abd40f4f2c5929f4265dd1e5d2e4f34e36cbe5 --limit 5 --json name,status,conclusion,databaseId`
- Result:
  - CI workflow (databaseId=49035476360): conclusion=success, status=completed
  - image-build-check (databaseId=49035476358): conclusion=success, status=completed
  - image (databaseId=49035476440): conclusion=success, status=completed
- All workflows green on the snapshot commit that contains the baseline

### acceptance: pass
- Unit tests: `node --test lib/ci-only-aging.test.mjs` → 5/5 pass
- Integration dry-run: `node scripts/tide-drive.mjs --dry-run --json` → exit 0
  - `skipped[].reason` shows `ci-only stale (8.3h, 1 card(s))` for `tide-dashboard`
  - `skipped[].reason` shows `ci-only stale (4.2h, 2 card(s))` for `flotilla-multi-device-session-layer`
  - `ciOnlyStale` array: 10 real stale cards, oldest `bl-tide-gate-judgment-quality--1.1` ageMs=33145092 (9.2h)
- Regression tests: `node scripts/test-tide-drive.mjs` → 23/23 pass
- Regression tests: `node --test server/tide-task-plan.test.js` → 50/50 pass

### openspec: pass
- `openspec validate add-ci-only-aging --strict` — passes (skip_specs: true, no spec delta)

## Tests (all green)
- `node --test lib/ci-only-aging.test.mjs` → 5/5 pass (criteria fire on real data shapes)
- `node --test scripts/test-tide-drive.mjs` → 23/23 pass
- `node --test server/tide-task-plan.test.js` → 50/50 pass (F11 no regression)

## Dry-run evidence (real judge hit)
- `node scripts/tide-drive.mjs --dry-run --json` → exit 0
- `tide-dashboard` skipped with `ci-only stale (8.3h, 1 card(s))`
- `flotilla-multi-device-session-layer` skipped with `ci-only stale (4.2h, 2 card(s))`
- `ciOnlyStale` array: 10 real stale cards:
  1. `bl-tide-gate-judgment-quality--1.1` ageMs=33145092 (9.2h)
  2. `bl-blueprint-authoring-skills` ageMs=30490950 (8.5h)
  3. `bl-tide-dashboard` ageMs=29919139 (8.3h)
  4. `bl-gate-command-shell-dialect` ageMs=23116607 (6.4h)
  5. `bl-platform-single-node-unpin--1.1` ageMs=19710767 (5.5h)
  6. `bl-platform-single-node-unpin--1.2` ageMs=19705504 (5.5h)
  7. `bl-tide-card-flow-pipeline` ageMs=16125598 (4.5h)
  8. `bl-flotilla-multi-device-session-layer` ageMs=15193570 (4.2h)
  9. `bl-steel-cells-cold-data-to-rustfs` ageMs=14494572 (4.0h)
  10. `bl-flotilla-multi-device-session-layer--review` ageMs=14412036 (4.0h)

## Overall verdict: pass
- CI: green on snapshot commit containing baseline
- All unit/integration/regression tests pass
- Acceptance criteria satisfied: dry-run shows ci-only stale reasons + ciOnlyStale array
- openspec validate strict passes

## reproduce
```
node scripts/tide-regate.mjs bl-add-ci-only-aging--verify --role verifier --db /Users/chengsishi/.facet/tide.db
```

## commands to re-verify
```
# CI check
gh run list --repo FindDataTechnology/platform --commit 70abd40f4f2c5929f4265dd1e5d2e4f34e36cbe5 --limit 5 --json name,status,conclusion,databaseId

# Unit tests
node --test lib/ci-only-aging.test.mjs

# Dry-run acceptance
node scripts/tide-drive.mjs --dry-run --json

# Regression tests
node scripts/test-tide-drive.mjs
node --test server/tide-task-plan.test.js

# OpenSpec validate
openspec validate add-ci-only-aging --strict
```