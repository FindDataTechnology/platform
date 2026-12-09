# Tasks

## 1. Diagnose the hang
- [ ] 1.1 On a throwaway worktree, run `tide-run-backlog --changes <tiny> --harness doubao` under a 2-min cap; capture where it stalls (initialize? session/new? first session/update? stream close?) — evidence to notes.
- [ ] 1.2 Compare against the claude path in verify-tide-real-runner (which settles) and list the concrete divergence (argv, env, handshake, or stream handling).

## 2. Fix the live turn lifecycle
- [ ] 2.1 Make the doubao adapter settle a turn (or make the driver use the launcher path that already works), with a per-turn timeout so a non-settling turn → blocked.
- [ ] 2.2 Add `scripts/verify-tide-backlog-doubao.mjs`: one trivial task → dispatchTask → gated settle, real-machine, asserting done.

## 3. Prove + roll forward
- [ ] 3.1 Re-run `tide-run-backlog` on ONE real backlog change end-to-end; it must reach done or a named blocked (not a hang).
- [ ] 3.2 openspec validate --strict green; archive after 3.1.
