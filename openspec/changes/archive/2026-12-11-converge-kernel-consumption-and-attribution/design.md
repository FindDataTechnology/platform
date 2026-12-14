# Design

## Decisions

**D1 provider, not rewrite.** The kernel's `createEconomicRoute({provider})` already defines the seam: `provider.resolve(request) -> {model, provider, credential}` and `provider.meter(usage, scope)`. 壹座's `lib/credential-resolve.js` is exactly a resolver; wrapping it as the provider (an adapter object in a small module `lib/kernel-economic-provider.js`) satisfies "host consumes the kernel route" without changing the credential cascade people depend on. `source-of-truth.json` economic entry: `impl: packages/facet-kernel/src/economic.js`, `consumers: [lib/kernel-economic-provider.js]`, `form: local-source`. A consumer-file convention is what the checker parses (static imports), so the adapter must import `packages/facet-kernel/src/economic.js`.

**D2 CI wiring is the actual fix.** `check-kernel-consumption.mjs` reads `source-of-truth.json` and greps consumers for real import specifiers — correct judge. It is absent from `ci.yml`; wire at the same step as `check-substrate-kernel.mjs` (release gate). `test/check-kernel-consumption.test.mjs` (7/7 fixture tests) proves the script; only the CI run proves the tree.

**D3 attribution ledger: re-derive, then classify the named subset.** `derive_pure_modules.py` recomputes the 88-module list from `paas` source; since 2026-11-06 the tree moved 2000+ commits, so first re-derive (expect adds/removes), then classify: `lib/rhythm.js` → kernel (facet-work-route 9.1), plus credential/config/settings family entries that this change's economic work touches. The checker `check_execution_module_attribution.py` must stay green (it red-flags unlabeled modules).

**D4 hygiene chain readership.** Parity with the existing pattern: hygiene item ㉒ runs the attribution checker daily; verify it has a real scanning reader (the memory `wire-blind-hygiene-gates` failure mode), else wire it.

## Risks

- **credential-resolve has DB imports** (`../db.js`, `credential-crypto`) — it is NOT a zero-import pure module; the ledger tier for it stays `host` (it touches host DB). Only the kernel-side provider *interface* is consumed. Don't reclassify it to kernel.
- **`meter()`**: today's meter lives elsewhere; if no metering call exists at the route boundary, the provider's `meter` can be a null delegate with a one-line comment; don't invent metering.
