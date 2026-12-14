# lib/rhythm.js: undecided → kernel (scratch verification, 2026-12-10)

Task 9.1 asks for this reclassification in `fd-infra-deploy/tools/execution-module-attribution.json`.
That repo is **not** writable from this lane (it sits on branch `lane-hi-reader-probes` with four
unresolved `UU` files), so the patch was produced and verified in a scratch copy under
`/tmp/attr-check/` and is recorded here verbatim.

## Why `kernel`

`lib/rhythm.js` is pure cadence mathematics with zero imports: `parseEveryMinutes`, `parseDaily`,
`zonedParts`, `nextDailyDue`, `nextDue`. It never names a host concept (no session, no cell, no job
handle) — it answers "when is the next trigger", which is exactly what the kernel work route owns.
Real importers (checked in this worktree, `git grep`):

| consumer | uses |
|---|---|
| `agent-runner/scheduler.js` | `nextDue`, `zonedParts`, `parseEveryMinutes` |
| `agent-runner/rollover.js` | `zonedParts` |
| `lib/pack-manifest.js` | `parseEveryMinutes`, `parseDaily`, `RHYTHM_KEYS` |
| `scripts/test-agent-residency.mjs` | dynamic import |

## Patch (entry as it should read)

```json
{
  "module": "lib/rhythm.js",
  "tier": "kernel",
  "reason": "纯节奏数学（cron/every/at 的下一次触发与错窗判定），不引用宿主私有概念；内核 work 路由复用同一语义，宿主只保留执行槽",
  "consumers": ["agent-runner/scheduler.js", "agent-runner/rollover.js", "lib/pack-manifest.js"],
  "precondition": null
}
```

## Verification

```
$ cd /tmp/attr-check && PAAS_REPO=/Users/chengsishi/finddata/paas-tide-consume2-wt \
    python3 check_execution_module_attribution.py --ref HEAD
FAIL
  - MISSING_IN_ATTRIBUTION: lib/subagent-metering.js (pure module not registered)
  - MISSING_IN_ATTRIBUTION: lib/zero-output-warn.js (pure module not registered)
exit=1
```

Baseline (unpatched attribution, same command) fails with the **same two lines** — so the rhythm
reclassification removes no error and the gate cannot go green from this side alone:

- `lib/subagent-metering.js` and `lib/zero-output-warn.js` exist as pure modules in the paas tree
  but have no attribution entry, and the entry has to be added **in fd-infra-deploy**, which this
  lane may not write.
- `fd-infra-deploy` has unresolved merge conflicts (`UU all-services/prod/capability-attribution-reader.yaml`,
  `chain-probes-gate.yaml`, `fleet-bridge-run-snapshot-reader.yaml`, `fleet-workspace-reader.yaml`),
  so even a correct patch cannot land there until its owner clears them.

Conclusion: 9.1 stays BLOCKED. Unblock = (a) fd-infra-deploy conflicts resolved by its owner,
(b) the two missing registrations added there, then re-run the checker with this patch.
