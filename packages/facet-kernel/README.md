# @finddatatechnology/facet-kernel

The open-core execution substrate kernel: four host-agnostic routing interfaces.
壹座 (single-node rich form), 萬星 (multi-machine service form) and any third-party
AI harness are hosts that **consume** this package; the kernel never depends on a host.

## Routes

| Route | What it gives a host | What the host supplies |
|---|---|---|
| `harness` | adapter contract + registry (`ADAPTER_CAPABILITIES`, `assertAdapter`, `createHarnessRegistry`) | the adapters (dsh, ACP, …) |
| `capability` | pack format + manifest validation (`resolvePackId`, `validatePackManifest`) | where a pack installs |
| `memory` | user-root client seam (`createMemoryRoute`) or direct HTTP to a memory server (`createHttpMemoryRoute`) | the client, or `{baseUrl, token}` |
| `economic` | provider interface (`createEconomicRoute`) — host injects its own provider; kernel's internal credential chain is reference-only | the provider |
| `session` | turn loop + adapter lifecycle + provider resolution (`createSession`) + the built-in dsh profile/adapter | adapters (or `dshClientFactory`), a spawn transport |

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
node scripts/self-check.mjs   # asserts the five routes resolve; not a test runner
```

## Session runtime and the built-in dsh harness

`session.js` is the turn loop: one adapter lifecycle (`start → turn* → stop`),
a provider resolved through the economic route, and an `info()` surface
(`{name, capabilities, provider:{kind, api, model}}` — never the secret). The
adapter contract is `turn(sessionId, text, options)`; the session calls it that
way, so it drives the host's real adapters unchanged.

```js
import { createSession, createHarnessRegistry } from "@finddatatechnology/facet-kernel";

const session = createSession({
  harness: createHarnessRegistry({ adapters: { dsh: createDshAdapterFactory({ clientFactory }) } }),
  key: "dsh",
  spawnSpec: { profile, cwd, provider: "deepseek-official", model: "deepseek-flash" },
  provider: { api: "deepseek", baseUrl, apiKey, model: "deepseek-flash" }, // BYOK — first tier, never falls back
});
await session.turn("say hi");
await session.stop();
```

`provider.api` selects the wire: `anthropic` → `ANTHROPIC_BASE_URL`/`ANTHROPIC_AUTH_TOKEN`,
`openai` → `OPENAI_BASE_URL`/`OPENAI_API_KEY`, `deepseek` → `DEEPSEEK_BASE_URL`/`DEEPSEEK_API_KEY`. The
credential is projected onto the spawn env; an explicit `spawnSpec.provider` wins over the
credential's default so a profile can name its route.

### dsh: kernel ships the profile, host ships the transport

`dsh-profile/` is a minimal runnable profile — three scaffold files around the standalone
`@deepseek-ai/dsh-sdk-minimal` bundle. `materializeDshProfile({home, name, modulesDir})` writes it
into a host's `$DSH_HOME/profiles/<name>` and links the dsh module tree. The adapter
(`createDshAdapterFactory`) needs only a host `clientFactory` of shape
`({args, cwd, env}) => client` (client: `start/initialize/subscribe/prompt/pid/stop`).
See `dsh-profile/README.md` for exactly which fields were kept and which 壹座-private
dependencies were dropped.

### Verification

```bash
node --test packages/facet-kernel/src/session.test.js          # unit (CI lane)
node --test packages/facet-kernel/src/dsh-contract.test.js    # dsh vs the shared turn contract
node --test test/facet-kernel-acp-contract.test.mjs           # ACP vs the SAME contract (skips w/o agent)
node scripts/verify-facet-kernel-offline.mjs                  # 5.1: BYOK + offline + one turn (acp & dsh)
```

The contract both harnesses are held to lives in `src/turn-contract.js` — one assertion set,
no harness branch.
