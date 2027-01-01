/**
 * `ds contract` — compare the current surface contract against the released baseline.
 *
 * Classification:
 *   major  a released surface lost components / changed maxRung, or a surface was removed
 *   minor  a new surface was added (fields optional for existing surfaces unchanged)
 *   patch  no surface-level change
 */

import fs from "node:fs";
import path from "node:path";
import { DS_ROOT, loadContract, validateContract } from "./lint-ast.mjs";

export function classifyContractChange(baseline, current) {
  const prev = baseline?.surfaces ?? {};
  const next = current?.surfaces ?? {};
  const added = Object.keys(next).filter((name) => !(name in prev));
  const removed = Object.keys(prev).filter((name) => !(name in next));
  const breaks = [];
  for (const name of Object.keys(prev)) {
    const before = prev[name];
    const after = next[name];
    if (!after) continue;
    const allowedBefore = new Set(before.allowed ?? []);
    const allowedAfter = new Set(after.allowed ?? []);
    for (const comp of allowedBefore) if (!allowedAfter.has(comp)) breaks.push(`${name}: allowed component "${comp}" removed`);
    if (before.maxRung !== after.maxRung) breaks.push(`${name}: maxRung ${before.maxRung} -> ${after.maxRung}`);
  }
  if (removed.length || breaks.length) {
    return { level: "major", added, removed, breaks, reason: removed.length ? `surfaces removed: ${removed.join(", ")}` : breaks.join("; ") };
  }
  if (added.length) return { level: "minor", added, removed, breaks, reason: `surfaces added: ${added.join(", ")}` };
  return { level: "patch", added, removed, breaks, reason: "no surface-level change" };
}

export function runContract(argv = [], { dsRoot = DS_ROOT } = {}) {
  const json = argv.includes("--json");
  const current = loadContract(dsRoot);
  const baselineFile = path.join(dsRoot, "contract/baseline.json");
  const baseline = fs.existsSync(baselineFile) ? JSON.parse(fs.readFileSync(baselineFile, "utf8")) : { surfaces: {} };
  const contractErrors = validateContract(current);
  const change = classifyContractChange(baseline, current);
  const ok = contractErrors.length === 0 && change.level !== "major";
  if (json) {
    return { exitCode: ok ? 0 : 1, output: JSON.stringify({ ok, change, errors: contractErrors }, null, 2) };
  }
  if (contractErrors.length) {
    return { exitCode: 1, output: contractErrors.map((error) => `✗ ${error.code} ${error.message}`).join("\n") };
  }
  return {
    exitCode: ok ? 0 : 1,
    output: `✓ ds contract: ${change.level} (${change.reason}); surfaces=${Object.keys(current.surfaces).join(", ")}`,
  };
}
