# Changelog

## 0.2.0
- Add the fifth route `work` (`./work` subpath): Run Card task envelope, closed
  `agent-run-ledger` state set, declarable cadence (5-field cron + explicit IANA
  tz / absolute instant / every N 1–200), injected `tick(now)`, task + tick
  leases, pure `dispatch`, three-state evidence evaluation and a single local
  ledger seam. The engine starts no timer.
- Add `work-store` (`./work-store`): narrow store with `node:sqlite` and JSONL
  fallback backends (plus an ephemeral memory backend for probes/tests).
- Add the local runtime entry `bin/facet-kernel.mjs` (`facet-kernel up`): the
  only OS timer; `SIGTERM` stops it cleanly; tool executor wired from env.
- `SUBSTRATE_ROUTES`, `kernelCapabilities()`, `kernelSummary()` and
  `createKernel()` now include the work route.

## 0.1.2
- Publish the harness/capability/memory/economic surface unchanged; consumption
  audit reads the route table.

## 0.1.1
- Add `createHttpMemoryRoute({baseUrl, token})`: talk to a fd-memory HTTP surface directly (fetch, zero deps), verified write 201 + read-back against a live server.
- Export it from the package root and the `./memory` subpath.

## 0.1.0
- First public release: four host-agnostic routes (harness / capability / memory / economic), buildless ESM, zero runtime dependencies.
