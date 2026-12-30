#!/usr/bin/env node
/**
 * Contract drift guard.
 *
 * The real `.ds-tooling/ds` checkout is not present in every worktree, so the
 * contract is vendored under `packages/ds/contract`. This script proves the
 * vendored files still match `packages/ds/contract/digest.json`; when an
 * upstream `.ds-tooling/ds/contract` exists it also compares the upstream
 * digest so silent drift fails immediately.
 *
 *   node scripts/check-ds-contract-drift.mjs [--update] [--json]
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dsDir = path.join(repoRoot, "packages/ds");
const contractDir = path.join(dsDir, "contract");
const digestFile = path.join(contractDir, "digest.json");
const FILES = ["surfaces.json", "conventions.json"];

const sha256 = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

function computeDigest(dir) {
  return Object.fromEntries(FILES.map((name) => [name, sha256(path.join(dir, name))]));
}

const argv = process.argv.slice(2);
const json = argv.includes("--json");
const update = argv.includes("--update");
const current = computeDigest(contractDir);
const errors = [];

if (update) {
  fs.writeFileSync(digestFile, `${JSON.stringify({ algorithm: "sha256", files: current }, null, 2)}\n`);
}
const stored = fs.existsSync(digestFile) ? JSON.parse(fs.readFileSync(digestFile, "utf8")).files : null;
if (!stored) errors.push("packages/ds/contract/digest.json is missing (run with --update)");
else {
  for (const name of FILES) {
    if (stored[name] !== current[name]) errors.push(`vendored ${name} drifted from digest.json`);
  }
}

const upstream = path.join(repoRoot, ".ds-tooling/ds/contract");
let upstreamState = "not-present";
if (FILES.every((name) => fs.existsSync(path.join(upstream, name)))) {
  const upstreamDigest = computeDigest(upstream);
  for (const name of FILES) {
    if (upstreamDigest[name] !== current[name]) errors.push(`vendored ${name} drifted from .ds-tooling/ds/contract/${name}`);
  }
  upstreamState = errors.length ? "drifted" : "aligned";
}

if (json) {
  console.log(JSON.stringify({ ok: errors.length === 0, upstream: upstreamState, digest: current, errors }, null, 2));
} else if (errors.length) {
  console.log(`✗ ds contract drift: ${errors.length} issue(s)\n${errors.map((error) => `  - ${error}`).join("\n")}`);
} else {
  console.log(`✓ ds contract drift ok (upstream=${upstreamState})`);
}
process.exit(errors.length ? 1 : 0);
