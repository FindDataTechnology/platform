#!/usr/bin/env node
// Gate for the domain-pattern layer: patterns + map + blueprint pattern pins.
//
// Usage:
//   node scripts/check-domain-patterns.mjs [--json]
//   node scripts/check-domain-patterns.mjs --strict [--json]
//
// Exit codes: 0 clean (warnings allowed unless --strict), 1 violations or
// --strict with unpinned domains.

import { validateDomainPatterns } from "../lib/domain-pattern.js";

const args = process.argv.slice(2);
const asJson = args.includes("--json");
const strict = args.includes("--strict");

const res = validateDomainPatterns({ root: process.cwd() });
const strictFail = strict && res.unpinned.length > 0;

if (asJson) {
  console.log(JSON.stringify({ ...res, patterns: undefined, strict, strictFail }, null, 2));
} else {
  for (const e of res.errors) console.log(`ERROR ${e.code}${e.file ? ` (${e.file})` : ""}: ${e.message}`);
  for (const w of res.warnings) console.log(`WARN  ${w.code}${w.file ? ` (${w.file})` : ""}: ${w.message}`);
  console.log(`patterns=${res.counts.patterns} domains=${res.counts.domains} pinned=${res.counts.pinned} unpinned=${res.counts.unpinned} behind=${res.counts.behind} exempt=${res.counts.exempt}`);
  if (strictFail) console.log(`STRICT: ${res.unpinned.length} 个领域尚未在蓝图声明 pattern`);
}

process.exit(!res.ok || strictFail ? 1 : 0);
