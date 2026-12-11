#!/usr/bin/env node
// Apply the equip-tide-proposer-recon payload to the roles pack manifest.
//
// Why a script instead of hand-edited JSON: the roles manifest lives in the
// sibling fleet-packs repo while this change is implemented in the paas
// worktree, so the edit has to be reproducible from this side (re-run after a
// rebase, or after another cluster rewrites the same file). The payload is the
// three `skills/*.md` files next to this script; the manifest is the target.
//
// Idempotent: running it twice is a no-op. `--check` reports drift without
// writing (exit 1 when the manifest does not already carry the payload).
//
// Usage:
//   node openspec/changes/equip-tide-proposer-recon/pack-payload/apply-roles-skills.mjs \
//     [--roles <path/to/tide-coding-roles/manifest.json>] [--check]
//   FP_PACKS_ROOT=/path/to/fleet-packs ... (default: <repo>/../fleet-packs)
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../../../..");
const SKILL_DIR = join(HERE, "skills");
const RECON = ["tide-recon-web", "tide-recon-github", "tide-blueprint-map"];
const MEMORY_SKILL = "tide-openspec-workflow";
const FETCH_SERVER = "eco-mcp-fetch";
const FETCH_TOOLS = ["fetch"];
const PROPOSER = "tide-proposer";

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

const before = readFileSync(rolesPath, "utf8");
const manifest = JSON.parse(before);
const changes = [];

// ── 1) inline the three skills ──────────────────────────────────────────────
manifest.skills = Array.isArray(manifest.skills) ? manifest.skills : [];
for (const name of RECON) {
  const content = readFileSync(join(SKILL_DIR, `${name}.md`), "utf8");
  const desc = (content.match(/^description:\s*(.+)$/m) || [])[1];
  if (!desc) throw new Error(`${name}.md has no frontmatter description`);
  const entry = { name, description: desc.trim(), content };
  const at = manifest.skills.findIndex((s) => s?.name === name);
  if (at >= 0) {
    if (JSON.stringify(manifest.skills[at]) !== JSON.stringify(entry)) changes.push(`skills[] update ${name}`);
    manifest.skills[at] = entry;
  } else {
    manifest.skills.push(entry);
    changes.push(`skills[] add ${name}`);
  }
}

// ── 2) declare the one new MCP server ───────────────────────────────────────
manifest.mcpServers = Array.isArray(manifest.mcpServers) ? manifest.mcpServers : [];
if (!manifest.mcpServers.some((m) => m?.registryName === FETCH_SERVER)) {
  manifest.mcpServers.push({ registryName: FETCH_SERVER, allowTools: [...FETCH_TOOLS] });
  changes.push(`mcpServers[] add ${FETCH_SERVER}`);
}

// ── 3) proposer resources: three skills + one tool leaf ─────────────────────
const proposer = (manifest.agents ?? []).find((a) => a?.id === PROPOSER);
if (!proposer) throw new Error(`roles manifest has no '${PROPOSER}' agent`);
proposer.resources = proposer.resources ?? {};
proposer.resources.skills = Array.isArray(proposer.resources.skills) ? proposer.resources.skills : [];
if (!proposer.resources.skills.includes(MEMORY_SKILL)) proposer.resources.skills.unshift(MEMORY_SKILL);
for (const name of RECON) {
  if (!proposer.resources.skills.includes(name)) {
    proposer.resources.skills.push(name);
    changes.push(`agents[${PROPOSER}].resources.skills add ${name}`);
  }
}
proposer.resources.mcpTools = proposer.resources.mcpTools ?? {};
if (JSON.stringify(proposer.resources.mcpTools[FETCH_SERVER]) !== JSON.stringify(FETCH_TOOLS)) {
  proposer.resources.mcpTools[FETCH_SERVER] = [...FETCH_TOOLS];
  changes.push(`agents[${PROPOSER}].resources.mcpTools add ${FETCH_SERVER}`);
}
// `resources.mcpServers` is the per-agent *materialization* list: a server that
// only appears in mcpTools never reaches the agent (effectiveMcpTools filters
// on this list). The change names mcpTools only; without this line the
// declaration is dead weight — pinned by the real-pack test.
if (Array.isArray(proposer.resources.mcpServers) && !proposer.resources.mcpServers.includes(FETCH_SERVER)) {
  proposer.resources.mcpServers.push(FETCH_SERVER);
  changes.push(`agents[${PROPOSER}].resources.mcpServers add ${FETCH_SERVER}`);
}

// ── 4) every other role stays exactly as it was ─────────────────────────────
for (const agent of manifest.agents ?? []) {
  if (agent?.id === PROPOSER) continue;
  if (agent?.resources?.mcpTools?.[FETCH_SERVER]) {
    throw new Error(`refusing to write: '${agent.id}' also binds ${FETCH_SERVER} (fetch is the proposer's alone)`);
  }
  if ((agent?.resources?.mcpServers ?? []).includes(FETCH_SERVER)) {
    throw new Error(`refusing to write: '${agent.id}' also materializes ${FETCH_SERVER}`);
  }
  if ((agent?.resources?.skills ?? []).some((s) => RECON.includes(s))) {
    throw new Error(`refusing to write: '${agent.id}' also references a recon skill`);
  }
}

const after = JSON.stringify(manifest, null, 2) + "\n";
const drifted = after !== before;

if (checkOnly) {
  console.log(drifted ? `DRIFT: ${changes.length} pending change(s):\n  - ${changes.join("\n  - ")}` : "OK: manifest already carries the payload");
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
console.log(`proposer skills: ${proposer.resources.skills.join(", ")}`);
console.log(`proposer mcpTools: ${JSON.stringify(proposer.resources.mcpTools)}`);
