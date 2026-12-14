# tide-run-backlog drives a real ACP turn but the turn never settles (doubao)

## Why

`scripts/tide-run-backlog.mjs` (added 2026-12-09) wires a change backlog into the
tide ledger and runs `dispatchOffered`. Its unit path is sound, but a **live run
against doubao (`doubao acp serve`) hung**: the driver process sat at 0% CPU
awaiting a turn that never returned, and the worker worktree saw zero file
changes. `scripts/verify-tide-real-runner.mjs` proves the same loop only against
**claude** (`claude-agent-acp`); it was never exercised against doubao. This is
the 2026-12-09 dogfood D2 gap resurfacing one layer down: the manual `/tmp`
launcher + Monitor worked around it, but the productised driver inherits the
unsolved live-turn lifecycle.

## What Changes

- Make `AcpTaskRunner` + `AcpHarnessAdapter` + `localAcpSpawnSpec(doubao)` settle a
  live turn (prompt → session/update stream → stopReason) instead of hanging.
  Likely the adapter's initialize/session/prompt handshake or the stream-close:
  `localAcpSpawnSpec` gives argv/env, but the adapter must own the session
  lifecycle the raw `doubao acp serve` expects (`-C cwd -y --model …`).
- Add a real-machine acceptance (`scripts/verify-tide-backlog-doubao.mjs`) that
  drives ONE trivial change-shaped task through `dispatchTask` with the doubao
  runner and asserts it reaches a gated settle — the same proof
  verify-tide-real-runner gives for claude.
- Timeout the turn so a non-settling worker becomes `blocked`, never a silent hang.

## Impact

- Affected: `agent-runner/harness/acp.js`, `agent-runner/acp-task-runner.js`,
  `server/acp-local-harnesses.js`, `scripts/tide-run-backlog.mjs`.
- Until this lands, backlog dispatch uses per-change parallel workers (proven)
  rather than the in-driver loop.
