# @finddatatechnology/facet-kernel

The open-core execution substrate kernel: four host-agnostic routing interfaces.
壹座 (single-node rich form), 萬星 (multi-machine service form) and any third-party
AI harness are hosts that **consume** this package; the kernel never depends on a host.

## Four routes

| Route | What it gives a host | What the host supplies |
|---|---|---|
| `harness` | adapter contract + registry (`ADAPTER_CAPABILITIES`, `assertAdapter`, `createHarnessRegistry`) | the adapters (dsh, ACP, …) |
| `capability` | pack format + manifest validation (`resolvePackId`, `validatePackManifest`) | where a pack installs |
| `memory` | user-root client seam (`createMemoryRoute`) or direct HTTP to a memory server (`createHttpMemoryRoute`) | the client, or `{baseUrl, token}` |
| `economic` | provider interface (`createEconomicRoute`) — host injects its own provider; kernel's internal credential chain is reference-only | the provider |

## Install and use

```js
import { createKernel, kernelSummary } from "@finddatatechnology/facet-kernel";

const kernel = createKernel({
  adapters: { dsh: (opts) => makeDshAdapter(opts) },
  memoryClient,          // optional; route degrades open without it
  economicProvider,      // optional; without it the economic route is degraded
});

kernel.harness.create("dsh", { key, spawnSpec });
kernelSummary();         // { ok, routes, missing, degraded }
```

## Install and use

```js
import { createKernel, kernelSummary } from "@finddatatechnology/facet-kernel";

const kernel = createKernel({
  adapters: { dsh: (opts) => makeDshAdapter(opts) },
  memoryClient,          // optional; route degrades open without it
  economicProvider,      // optional; falls back to the credential chain
});

kernel.harness.create("dsh", { key, spawnSpec });
kernelSummary();         // { ok, routes, missing }
```

Import is side-effect free and needs no network; the package has zero runtime
dependencies. Every route degrades **open** when its host-supplied piece is absent
(missing capability = unknown, not a hard failure).

## Open-core boundary

This package is the kernel: protocol, local runtime entry, pack format, memory
format, adapter contract. Paid services (hosted execution, multi-machine serving,
corpus/curated data, the managed model×subscription router, market matching) sit
**above** it and are not part of it.

## Self-check

```bash
node scripts/self-check.mjs   # asserts the four routes resolve; not a test runner
```
