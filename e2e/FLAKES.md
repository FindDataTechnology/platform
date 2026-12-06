# Known-flaky e2e tests

Tests that fail intermittently and pass on retry — recorded so a red solo run is
not chased as a product bug. CI runs `retries: 2`, which masks these; this ledger
is where the flake is owned.

- 2026-12-07 fixed: `command-palette-objects.spec.js` (Ctrl-Enter case — visibility
  wait added after `fill`, so it no longer presses before the filtered item renders).