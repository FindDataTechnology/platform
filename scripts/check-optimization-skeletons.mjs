#!/usr/bin/env node
// ── check-optimization-skeletons: acceptance command for tide-optimization-carrier
//
// Each named change must exist with all four skeleton files and pass
// `openspec validate <id> --strict`. One command for all carrier cards so the
// plan does not grow a bespoke script per batch.
//
// Usage: node scripts/check-optimization-skeletons.mjs <change> [<change>...]
// Exit: 0 = all valid; 1 = at least one missing/invalid (named on stderr).

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const ids = process.argv.slice(2).filter(Boolean);
if (!ids.length) {
  console.error("usage: check-optimization-skeletons.mjs <change> [<change>...]");
  process.exit(2);
}

const FOUR = ["proposal.md", "design.md", "tasks.md", "tasks.yaml"];
let bad = 0;
for (const id of ids) {
  const dir = path.join(REPO, "openspec", "changes", id);
  const missing = FOUR.filter((f) => !existsSync(path.join(dir, f)));
  if (missing.length) {
    console.error(`✗ ${id}: missing ${missing.join(", ")}`);
    bad += 1;
    continue;
  }
  try {
    execFileSync("npx", ["openspec", "validate", id, "--strict"], { cwd: REPO, stdio: "pipe", timeout: 120_000 });
    console.log(`✓ ${id}`);
  } catch (e) {
    console.error(`✗ ${id}: openspec validate --strict failed`);
    const out = `${e.stdout ?? ""}${e.stderr ?? ""}`.trim();
    if (out) console.error(out.split("\n").slice(-5).join("\n"));
    bad += 1;
  }
}
process.exit(bad ? 1 : 0);
