#!/usr/bin/env node
// Standalone gate for the platform capability registry used by domain patterns.
// Usage: node scripts/check-platform-capabilities.mjs [--json] [--repo <dir>]
// Exit codes: 0 clean, 1 invalid registry.

import path from "node:path";
import { validatePlatformCapabilities } from "../lib/platform-capabilities.js";

const argv = process.argv.slice(2);
let repo = process.cwd();
let asJson = false;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--json") asJson = true;
  else if (a === "--repo") repo = argv[++i];
  else {
    console.error(`未知参数：${a}`);
    process.exit(2);
  }
}
if (!repo) {
  console.error("--repo 需要一个目录");
  process.exit(2);
}
const root = path.resolve(repo);
const res = validatePlatformCapabilities({ root });
if (asJson) {
  console.log(JSON.stringify({ ...res, root }, null, 2));
} else {
  for (const e of res.errors) console.log(`ERROR ${e.code}${e.file ? ` (${e.file})` : ""}: ${e.message}`);
  console.log(`capabilities=${res.counts.capabilities} implementations=${res.counts.implementations} exports=${res.counts.exports}`);
}
process.exit(res.ok ? 0 : 1);
