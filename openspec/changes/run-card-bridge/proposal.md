# Proposal

## Why

`task-flow` already has the right discipline — criteria fixed before dispatch, done only through a verdict, no fallback when a carrier cannot be resolved. But a card cannot leave the paas task engine: its criteria and history have no portable form. A portable `run-card/1` envelope now exists in the workspace (`@finddatatechnology/run-card`). Without a bridge, the two grow apart and the same evidence gets two verdicts.

## What Changes

- Add a **Run Card bridge** at the task-flow boundary: export a task-flow card to `run-card/1` and import it back without creating a second task record.
- Extend the **card criterion vocabulary** with the two portable kinds `file-contains` and `exit-code`, and make `command-succeeds`'s `target` optional for a portable card (the harness invocation is the command; there may be no named shell command).
- Add a **completion readout** on the flow board: duration, quality, cost, each `unknown` when it cannot be computed — never `0`.
- Keep `task-flow` as the one interpreter: the bridge transports, it does not judge.

## Capabilities

### New Capabilities

- `run-card-bridge`: export/import between a task-flow card and `run-card/1`; lossless; no second task truth; no executor address in the envelope.

### Modified Capabilities

- `task-flow`: the card criterion kind vocabulary gains `file-contains` and `exit-code`; `command-succeeds` target becomes optional for portable cards.
- `task-flow-board`: the board read model exposes duration / quality / cost, with explicit `unknown`.

## Impact

- `server/task-flow.js` (`CARD_ASSERTION_KINDS`, `normalizeCardAcceptance`), new `server/run-card-bridge.js`.
- `web/src/lib/flow-board.ts` read model.
- `scripts/test-run-card-bridge.mjs`, `scripts/test-task-flow-acceptance.mjs`, `web/src/lib/flow-board.test.mjs`.
- No new service; no change to the four board verbs or the five columns.
- v1 does not read the unified ledger: cost is `unknown` with a reason until the ledger read surface is wired.
