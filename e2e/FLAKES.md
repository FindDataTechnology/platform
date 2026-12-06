# Known-flaky e2e tests

Tests that fail intermittently and pass on retry — recorded so a red solo run is
not chased as a product bug. CI runs `retries: 2`, which masks these; this ledger
is where the flake is owned.

- `command-palette-objects.spec.js` — `window.__opened` stays empty on the first
  run (observed 2026-12-06, passed on retry). Opening state lands asynchronously
  after the palette mounts; the poll window is too tight. Root cause unconfirmed;
  a fix should widen the wait or assert on the DOM rather than the window global.