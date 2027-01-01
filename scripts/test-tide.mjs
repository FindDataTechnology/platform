#!/usr/bin/env node
// CI lane shim for scripts/tide.test.mjs.
//
// The `scripts/` unit lane only picks up `test-*.mjs` (scripts/unit-shard.mjs
// UNIT_DIRS), so a file named `tide.test.mjs` — the path openspec:tide-human-surface
// names, and the one humans run directly — would never execute in CI. This file
// exists only to make the same suite reachable from the lane; assertions live in
// tide.test.mjs.
//
//   node --test scripts/tide.test.mjs   # 直接跑
//   node --test scripts/test-tide.mjs   # 与 CI 同一条路
import "./tide.test.mjs";
