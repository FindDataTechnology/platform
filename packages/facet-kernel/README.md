# @finddatatechnology/facet-kernel

The open-core execution substrate kernel: five host-agnostic routing interfaces.
壹座 (single-node rich form), 萬星 (multi-machine service form) and any third-party
AI harness are hosts that **consume** this package; the kernel never depends on a host.

## Five routes

| Route | What it gives a host | What the host supplies |
|---|---|---|
| `harness` | adapter contract + registry (`ADAPTER_CAPABILITIES`, `assertAdapter`, `createHarnessRegistry`) | the adapters (dsh, ACP, …) |
| `capability` | pack format + manifest validation (`resolvePackId`, `validatePackManifest`) | where a pack installs |
| `memory` | user-root client seam (`createMemoryRoute`) or direct HTTP to a memory server (`createHttpMemoryRoute`) | the client, or `{baseUrl, token}` |
| `economic` | provider interface (`createEconomicRoute`) — host injects its own provider; the kernel's credential chain is reference-only | the provider |
| `work` | task + cadence engine (`createWorkEngine`, `createWorkStore`, `parseCadence`, `dispatch`, `evaluateEvidence`) — single-machine tasks, leases, evidence, local ledger | executors (`tool` or `harness`) and, when embedding, the tick call |

## Install and use

```js
import { createKernel, kernelSummary } from "@finddatatechnology/facet-kernel";

const kernel = createKernel({
  adapters: { dsh: (opts) => makeDshAdapter(opts) },
  memoryClient,          // optional; route degrades open without it
  economicProvider,      // optional; without it the economic route is degraded
  workStore,             // optional; memory backend (ephemeral) when omitted
});

kernel.harness.create("dsh", { key, spawnSpec });
kernel.work.declare({
  schema: "run-card/1",
  id: "daily-report",
  input: { prompt: "produce the daily report" },
  requires: { capabilities: [] },
  acceptance: [{ id: "ran", kind: "command-succeeds" }],
  budget: {},
  deadline: { seconds_max: 600 },
  allowed_harnesses: [],
  cadence: { cron: "0 9 * * *", tz: "Asia/Shanghai" },
});
await kernel.work.tick(Date.now());   // the host owns the clock; import owns none
kernelSummary();                       // { ok, routes, missing, degraded }
```

The work engine is a pure state machine: **import starts no timer**. A host
embedding it calls `tick(now)` from its own loop; a bare machine uses the
driver:

```bash
npx @finddatatechnology/facet-kernel up --root ~/.facet --space default
# FACET_WORK_TOOL_ENDPOINT / FACET_WORK_TOOL_NAME wire a tool executor
```

One scheduling space has at most one tick source (CAS tick lease). A second
driver gets a structured `BUSY` naming the current holder. Unknown / absent
capabilities degrade **open** (unknown ≠ present), and an unknown evidence
verdict is never reported as pass.

## Open-core boundary

This package is the kernel: protocol, local runtime entry, pack format, memory
format, adapter contract, and the **single-machine** work engine. Paid services
(hosted execution, multi-machine serving, corpus/curated data, the managed
model×subscription router, market matching) sit **above** it and are not part of it.

## Self-check

```bash
node scripts/self-check.mjs   # five routes resolve; closed states; zero timers
```

Tests live in the host repo: `test/facet-work-*.test.mjs` (store contract on
both backends, cadence rejection surface, tick replay, no-executor path,
evidence three-state, ledger single-book, import purity).
