#!/usr/bin/env node
// ── Substrate kernel seam probe (openspec: facet-substrate-kernel task 2.2) ───
//
// Verifies the kernel seam resolves every route without importing a host. Exits
// 0 when all four routes resolve, 1 when any is missing. This is a plain module
// load + filesystem check, not a test runner, so it stays cheap on a small box.
//
//   node scripts/probe-substrate-kernel.mjs

import { kernelCapabilities } from "../lib/substrate-kernel.js";

const routes = kernelCapabilities();
const missing = Object.entries(routes).filter(([, v]) => !v.ok).map(([k, v]) => ({ route: k, present: v.present }));

console.log(JSON.stringify({ ok: missing.length === 0, routes, missing }, null, 2));
process.exit(missing.length === 0 ? 0 : 1);
