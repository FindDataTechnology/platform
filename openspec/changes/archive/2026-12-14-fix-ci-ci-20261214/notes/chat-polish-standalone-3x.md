# chat-polish.spec.js standalone 3× Run Record

**Commit**: 115d84431eb0fb185c9f2ca5586737d9fecd9f52 (base of this worktree)
**Test**: `8.4 in-session title rename updates the sidebar row`
**Date**: 2026-12-14
**Change**: fix-ci-ci-20261214 / card 1.1

## CI evidence (run 49221540133)

From `gh run view 49221540133 -R FindDataTechnology/platform --log-failed`:

```
✓ shard union matches the lane enumeration (160 files)
e2e reds this run: 8 (budget 10)
  · [shards/e2e-shard-1.json] chat-polish.spec.js — 8.4 in-session title rename updates the sidebar row
✗ red in spec file(s) with no flake history: chat-polish.spec.js
known-flaky ledger: 6 ran clean, 7 went red, 0 not exercised by this report
```

The 8 reds were inside the budget. The gate failed on ONE rule only: chat-polish
had no flake history. In the SAME round 7 of 13 listed flaky files went red
(`session-open`, `session-navigation-streaming`, `task-lifecycle`, `packs`,
`copilot-dock`, `composer-controls`, `auth-catalog`) — the shared lane was
starved, the same shape the sibling change recorded for `resources-page.spec.js`.
The spec file has no diff against the snapshot era (`git log --oneline` shows
its last touch at `dce79fb93`, before this round).

## Standalone runs (3×, clean)

Command (no build — `web/dist` already present; skip the facet-shell SPA build):

```
FACET_SHELL_SKIP_BUILD=1 npx playwright test e2e/chat-polish.spec.js \
  -g "8.4 in-session title rename updates the sidebar row" \
  --project=fast --reporter=line
```

Between each run, orphan stubs from the previous `webServer` teardown were
killed (`registry-stub` :4599, `facet-stub` :4601, `ciyuan-stub` :3197,
`dead-llm` :3187, `fake-mcp` :3199) so no `EADDRINUSE` contaminated a run.
Earlier attempts that did fail with `waitForFunction` timeouts were traced to
those orphan stubs holding ports, not to the test.

| Run | Result | Duration | rc |
| --- | --- | --- | --- |
| 1 | 1 passed | 18.1s | 0 |
| 2 | 1 passed | 12.5s | 0 |
| 3 | 1 passed | 12.8s | 0 |

## Assessment

Per repository discipline (same rule as `fix-ci-ci-20261213` notes for
`resources-page.spec.js`): 3× green → add to flake ledger with evidence; any
red → treat as a real regression. All three standalone runs were green, so
`chat-polish.spec.js` is added to `KNOWN_FLAKY` in
`scripts/check-e2e-budget.mjs` with this record as its evidence comment.

The red is attributed to lane starvation / render timing, not a product
regression. Remove the ledger entry after a few clean rounds; if it reddens
again, read the failing log before re-adding it.
