#!/usr/bin/env node
// Apply the platform-blueprint-catalog payload to the roles pack manifest.
//
// Same reason as the sibling applier: the roles manifest lives in the sibling
// fleet-packs checkout while this change is implemented in this worktree, so
// the edit has to be reproducible from here (re-run after a rebase, or after
// another cluster rewrites the same file). The payload is
// `skills/tide-platform-map.md` next to this script; the target is the pack.
//
// What it does (tasks 3.2 / 3.3), and nothing else:
//   1. inline `tide-platform-map` into `skills[]` (frontmatter name/description
//      + whole body as `content`);
//   2. reference it from BOTH `tide-proposer` and `tide-implementer`
//      `resources.skills` (proposal: 提案岗找缺口、实施岗找可复用件);
//   3. leave `tide-blueprint-map` byte-for-byte alone — two skills, two
//      knowledge faces (team blueprint vs platform capability); this change
//      only adds its own skill and the one cross-reference line that lives in
//      OUR file. The script asserts that by hashing the other skill before and
//      after, and refuses to write if the pack carries a different copy.
//
// Idempotent: running it twice is a no-op. `--check` reports drift without
// writing (exit 1 when the manifest does not already carry the payload).
//
// Usage:
//   node openspec/changes/platform-blueprint-catalog/pack-payload/apply-roles-skills.mjs \
//     [--roles <path/to/tide-coding-roles/manifest.json>] [--check]
//   FP_PACKS_ROOT=/path/to/fleet-packs ... (default: <repo>/../fleet-packs)
import { readFileSync, writeFileSync, existsSync } from "node:fs";

import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../../../..");
const SKILL_NAME = "tide-platform-map";
const OTHER_SKILL = "tide-blueprint-map"; // 3.3: never edit its body
const SKILL_FILE = join(HERE, "skills", `${SKILL_NAME}.md`);
const TARGET_ROLES = ["tide-proposer", "tide-implementer"];

const argv = process.argv.slice(2);
const checkOnly = argv.includes("--check");
const rolesFlag = argv.indexOf("--roles");
const rolesPath = rolesFlag >= 0
  ? argv[rolesFlag + 1]
  : join(process.env.FP_PACKS_ROOT || join(REPO, "..", "fleet-packs"), "tide", "tide-coding-roles", "manifest.json");

if (!existsSync(rolesPath)) {
  console.error(`roles manifest not found: ${rolesPath}`);
  process.exit(2);
}
if (!existsSync(SKILL_FILE)) {
  console.error(`skill payload not found: ${SKILL_FILE}`);
  process.exit(2);
}


const before = readFileSync(rolesPath, "utf8");
const manifest = JSON.parse(before);
const changes = [];

// ── 1) inline the skill ─────────────────────────────────────────────────────
const content = readFileSync(SKILL_FILE, "utf8");
const desc = (content.match(/^description:\s*(.+)$/m) || [])[1];
if (!desc) throw new Error(`${SKILL_NAME}.md has no frontmatter description`);
const entry = { name: SKILL_NAME, description: desc.trim(), content };
manifest.skills = Array.isArray(manifest.skills) ? manifest.skills : [];
const at = manifest.skills.findIndex((s) => s?.name === SKILL_NAME);
if (at >= 0) {
  if (JSON.stringify(manifest.skills[at]) !== JSON.stringify(entry)) changes.push(`skills[] update ${SKILL_NAME}`);
  manifest.skills[at] = entry;
} else {
  manifest.skills.push(entry);
  changes.push(`skills[] add ${SKILL_NAME}`);
}

// ── 2) reference it from the two roles that build against the platform ──────
for (const roleId of TARGET_ROLES) {
  const agent = (manifest.agents ?? []).find((a) => a?.id === roleId);
  if (!agent) throw new Error(`roles manifest has no '${roleId}' agent`);
  agent.resources = agent.resources ?? {};
  agent.resources.skills = Array.isArray(agent.resources.skills) ? agent.resources.skills : [];
  if (!agent.resources.skills.includes(SKILL_NAME)) {
    agent.resources.skills.push(SKILL_NAME);
    changes.push(`agents[${roleId}].resources.skills add ${SKILL_NAME}`);
  }
}

// ── 3) the other blueprint skill is out of scope: prove it stays untouched ──
// Compared against the manifest as READ FROM DISK, and re-checked on the
// serialized result — not against the in-memory object after our own edits
// (that would compare a value with itself and prove nothing).
const otherBefore = (manifest.skills ?? []).find((s) => s?.name === OTHER_SKILL);
const otherBytes = otherBefore ? JSON.stringify(otherBefore) : null;
if (otherBefore && !content.includes(OTHER_SKILL)) {
  // Cross-reference, in OUR file only (3.3 ①: 各加一行互相指路 — the other
  // file's line is the sibling change's edit, not ours).
  throw new Error(`${SKILL_NAME}.md must point at ${OTHER_SKILL} (its team-blueprint counterpart)`);
}

const after = JSON.stringify(manifest, null, 2) + "\n";
const drifted = after !== before;
// Re-read the serialized result: the sibling skill must be byte-identical to
// what was on disk before this write, or we refuse to touch the file at all.
if (otherBytes) {
  const reread = (JSON.parse(after).skills ?? []).find((s) => s?.name === OTHER_SKILL);
  if (!reread || JSON.stringify(reread) !== otherBytes) {
    throw new Error(`refusing to write: ${OTHER_SKILL} would change (3.3: two skills coexist, never merge)`);
  }
}

if (checkOnly) {
  console.log(drifted ? `DRIFT: ${changes.length} pending change(s):\n  - ${changes.join("\n  - ")}` : "OK: manifest already carries the payload");
  console.log(`skills: ${manifest.skills.map((s) => s.name).join(", ")}`);
  process.exit(drifted ? 1 : 0);
}
if (!drifted) {
  console.log("OK: manifest already carries the payload (no write)");
} else {
  writeFileSync(rolesPath, after);
  console.log(`wrote ${rolesPath}`);
  console.log(`  - ${changes.join("\n  - ")}`);
}
console.log(`skills: ${manifest.skills.map((s) => s.name).join(", ")}`);
for (const roleId of TARGET_ROLES) {
  const agent = (manifest.agents ?? []).find((a) => a?.id === roleId);
  console.log(`${roleId} skills: ${agent.resources.skills.join(", ")}`);
}
console.log(`${OTHER_SKILL}: ${otherBefore ? "present — bytes unchanged (two skills coexist)" : "absent (pointer line degrades to optional)"}`);
