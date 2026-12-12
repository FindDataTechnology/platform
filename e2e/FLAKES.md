# Known-flaky e2e tests

Tests that fail intermittently and pass on retry — recorded so a red solo run is
not chased as a product bug. CI runs `retries: 2`, which masks these; this ledger
is where the flake is owned.

- 2026-12-07 fixed: `command-palette-objects.spec.js` (Ctrl-Enter case — visibility
  wait added after `fill`, so it no longer presses before the filtered item renders).
- 2026-12-12 known-flaky: `task-lifecycle.spec.js` — same commit, different outcomes =
  flake by definition. Evidence: snapshot 33 aggregator job 150398027101 artifact
  shows `status: flaky`, attempts `[timedOut×1, passed×1]` — first attempt hit the
  test's own 180s ceiling (it waits up to 120s for a real server to drive a cron job
  to `failed`), retry passed. Snapshot 30 showed the identical shape. The aggregator
  cannot see retries, so without this ledger every snapshot reds on it.