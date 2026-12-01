# Changelog

## 0.1.1
- Add `createHttpMemoryRoute({baseUrl, token})`: talk to a fd-memory HTTP surface directly (fetch, zero deps), verified write 201 + read-back against a live server.
- Export it from the package root and the `./memory` subpath.

## 0.1.0
- First public release: four host-agnostic routes (harness / capability / memory / economic), buildless ESM, zero runtime dependencies.
