#!/usr/bin/env node
// Verifier probe for openspec change `blueprint-authoring-skills`.
// Every Scenario in specs/blueprint-authoring-skills/spec.md is judged here
// against the REAL validator (server/tide-topology.js) and the REAL pack at
// $FP_PACKS_ROOT (default ../fleet-packs, whatever its current HEAD — the
// manifest sha256 printed below names the tree judged, not a pinned commit).
// Read-only: nothing is written outside this process; the pack copy is an
// in-memory clone.
//
// Run from the repo root:
//   node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs
// Exit: 0 = every Scenario passed; 1 = at least one failed.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  TIDE_BLUEPRINT_LEAF,
  TIDE_BLUEPRINT_SERVER,
  TIDE_MEMORY_SERVER,
  TIDE_PERMISSION_ROLES,
  TIDE_PROPOSER_FORBIDDEN_PREFIXES,
  TIDE_PROPOSER_SEARCH_FAMILIES,
  TIDE_ROLE_TOOLS,
  proposerForbiddenServer,
  proposerForbiddenSearchServer,
  proposerForbiddenSearchTool,
  proposerForbiddenTool,
  validateTideTopology,
} from "../../../../server/tide-topology.js";
import { toolFaceRules } from "../../../../agent-runner/harness/acp-config-dir.js";
import { effectiveMcpTools } from "../../../../lib/pack-manifest.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../../..");
const PACKS_ROOT = process.env.FP_PACKS_ROOT || path.join(REPO, "..", "fleet-packs");
const ROLES = path.join(PACKS_ROOT, "tide", "tide-coding-roles", "manifest.json");
const FLEET = path.join(PACKS_ROOT, "tide", "tide-coding-fleet", "manifest.json");

const load = () => ({
  rolesManifest: JSON.parse(fs.readFileSync(ROLES, "utf8")),
  fleetManifest: JSON.parse(fs.readFileSync(FLEET, "utf8")),
});
// The pack moves independently of this repo (measured 2026-12-12: 1cc4847
// verified the change, then HEAD gained cliVerbs and the same probe flipped
// R3S1 red). Print the pack's content hash so a probe run names the tree it
// judged instead of trusting a path that silently points at a newer commit.
const packHash = () => createHash("sha256").update(fs.readFileSync(ROLES)).digest("hex").slice(0, 12);
const clone = (x) => JSON.parse(JSON.stringify(x));
const codes = (r) => r.errors.map((e) => e.code);
const has = (res, code, ...needles) =>
  res.errors.some((e) => e.code === code && needles.every((n) => String(e.error).includes(n)));

const results = [];
const PACK_PRESENT = fs.existsSync(ROLES) && fs.existsSync(FLEET);

// Two shapes, one probe (2026-12-24, round 75).
//
// Before this: every block called `load()`, so with no fleet-packs checkout
// (a single-repo CI job) the probe was 21 FAIL / 0 pass — a reader that ran
// it would have had to be red, so nobody wired one. Measured both shapes
// before the change: packs present `21/21 pass, rc=0`; `FP_PACKS_ROOT=/tmp/
// definitely-no-packs` `0/21, rc=1`.
//
// Now a block that cannot judge here says so BY NAME and the run reports
// `not judged`, which is a different fact from `judged and red`. The default
// is `needsPack: true` (fail-closed): a block that does not explicitly claim
// `{ needsPack: false }` is treated as pack-dependent, so a future
// pack-free-miracle block cannot silently skip — it must say so.
function scenario(id, title, optsOrFn, maybeFn) {
  const fn = typeof optsOrFn === "function" ? optsOrFn : maybeFn;
  const opts = typeof optsOrFn === "function" ? {} : (optsOrFn ?? {});
  const needsPack = opts.needsPack !== false;
  if (needsPack && !PACK_PRESENT) {
    results.push({
      id,
      title,
      status: "skip",
      detail: `needs a fleet-packs checkout; looked for ${path.relative(REPO, ROLES)} and ${path.relative(REPO, FLEET)} (FP_PACKS_ROOT=${PACKS_ROOT})`,
    });
    return;
  }
  try {
    const detail = fn();
    results.push({ id, title, status: "pass", detail });
  } catch (err) {
    results.push({ id, title, status: "fail", detail: String(err?.message ?? err) });
  }
}
function expect(cond, msg) {
  if (!cond) throw new Error(msg);
}

console.log(`# probe-scenarios  ${new Date().toISOString()}`);
console.log(`repo        = ${REPO}`);
console.log(`packs root  = ${PACKS_ROOT}  (exists=${fs.existsSync(ROLES)})`);
console.log(`pack sha256 = ${fs.existsSync(ROLES) ? packHash() : "n/a (missing)"}`);
console.log(`topology    = server/tide-topology.js  (TIDE_MEMORY_SERVER=${TIDE_MEMORY_SERVER})`);
console.log("");

// ── R1 S1: 只读叶在案、写面零命中 ──────────────────────────────────────────
scenario("R1S1", "只读叶在案、写面零命中", () => {
  const { rolesManifest } = load();
  const proposer = rolesManifest.agents.find((a) => a.id === "tide-proposer");
  const face = TIDE_ROLE_TOOLS["tide-proposer"];
  const effective = effectiveMcpTools(rolesManifest, proposer);
  const serialized = JSON.stringify(effective);
  const banned = ["blueprint_save", "blueprint_validate"].filter((t) => serialized.includes(t));
  console.log(`[R1S1] duty face            = ${JSON.stringify(face)}`);
  console.log(`[R1S1] effectiveMcpTools    = ${JSON.stringify(effective)}`);
  console.log(`[R1S1] banned in serialized = ${JSON.stringify(banned)} (want [])`);
  expect(face.includes("blueprint_drafts_list"), "duty face is missing blueprint_drafts_list");
  expect(!face.includes("blueprint_save"), "duty face carries blueprint_save");
  expect(!face.includes("blueprint_validate"), "duty face carries blueprint_validate");
  // Spec R1: "该岗的蓝图面 MUST 恰为这一条工具" — the blueprint SUBSET of the
  // duty face is pinned to exactly one leaf, so a third blueprint tool (e.g.
  // blueprint_export) reds here by name instead of hiding behind includes().
  const dutyBlueprint = face.filter((t) => t.startsWith("blueprint_"));
  expect(
    JSON.stringify(dutyBlueprint) === JSON.stringify(["blueprint_drafts_list"]),
    `duty-face blueprint subset must be exactly ["blueprint_drafts_list"] (got ${JSON.stringify(dutyBlueprint)})`,
  );
  expect(banned.length === 0, `serialized effective face carries write tools: ${banned}`);
  // Spec R1: "该岗的蓝图面 MUST 恰为这一条工具" — the HOME server's allowlist
  // and the proposer's mcpTools are the two declaration faces that can widen the
  // blueprint face together. Measured 2026-12-22 before the gate judged this:
  // both faces agreeing on `blueprint_save` returned `ok=true errors=[]`, and
  // the write face materialized. A third read leaf is the same violation.
  for (const extra of ["blueprint_save", "blueprint_export"]) {
    const widened = clone(rolesManifest);
    widened.mcpServers.find((s) => s.registryName === TIDE_BLUEPRINT_SERVER).allowTools.push(extra);
    const homeProposer = widened.agents.find((a) => a.id === "tide-proposer");
    homeProposer.resources.mcpTools[TIDE_BLUEPRINT_SERVER].push(extra);
    const widenedSerialized = JSON.stringify(effectiveMcpTools(widened, homeProposer));
    const widenedRes = validateTideTopology({
      rolesManifest: widened,
      fleetManifest: load().fleetManifest,
      roleTools: { ...TIDE_ROLE_TOOLS, "tide-proposer": [...TIDE_ROLE_TOOLS["tide-proposer"], extra] },
    });
    console.log(
      `[R1S1] home widened ${extra}: materialized=${widenedSerialized.includes(extra)} ok=${widenedRes.ok} codes=${JSON.stringify(codes(widenedRes))} (want materialized=true, ok=false)`,
    );
    expect(widenedSerialized.includes(extra), `${extra} did not materialize — the gate assertion below would pin nothing`);
    expect(widenedRes.ok === false, `the blueprint face accepted a widened home server with ${extra}`);
    expect(
      has(widenedRes, "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", "tide-proposer", extra),
      `no FORBIDDEN naming tide-proposer + ${extra} on the widened home server`,
    );
  }
  // Server-layer half on its own: widen ONLY the home allowlist. No role
  // narrows it, so no role row exists — the only face that can see this shape
  // is the allowlist scan itself. Without an assertion that pins THAT row, the
  // role branch above can satisfy every check while the server branch is dead
  // (measured: mutating the server scan to `for (const tool of [])` left the
  // probe 13/13 until this assertion was added).
  const homeOnly = clone(rolesManifest);
  homeOnly.mcpServers.find((s) => s.registryName === TIDE_BLUEPRINT_SERVER).allowTools.push("blueprint_validate");
  const homeOnlyRes = validateTideTopology({ rolesManifest: homeOnly, fleetManifest: load().fleetManifest });
  console.log(
    `[R1S1] home allowlist-only widen blueprint_validate: ok=${homeOnlyRes.ok} codes=${JSON.stringify(codes(homeOnlyRes))} (want ok=false)`,
  );
  expect(homeOnlyRes.ok === false, "a home allowlist widened alone was accepted");
  expect(
    has(homeOnlyRes, "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", "server 'blueprint-author' allowlist", "blueprint_validate"),
    "no server-layer FORBIDDEN row naming the home allowlist",
  );
  expect(
    !homeOnlyRes.errors.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /role '/.test(e.error)),
    "a server-only widen must not invent a role row",
  );
  // detector self-check, two readings:
  // (a) widen ONLY the role declaration — the server allowTools still filters it
  //     out, so the effective face stays clean. This is a second lock, not the scan.
  // (b) widen BOTH the server allowlist and the role declaration — the same
  //     serialization scan must then see the write face (otherwise zero-hit is
  //     vacuous), and the validator must red it.
  const planted = clone(rolesManifest);
  planted.agents.find((a) => a.id === "tide-proposer").resources.mcpTools["blueprint-author"].push("blueprint_save");
  const plantedRoleSer = JSON.stringify(effectiveMcpTools(planted, planted.agents.find((a) => a.id === "tide-proposer")));
  console.log(`[R1S1] self-check (a) role-only widen visible in effective face = ${plantedRoleSer.includes("blueprint_save")} (false = server allowlist filtered it)`);
  const plantedBoth = clone(rolesManifest);
  plantedBoth.mcpServers.find((s) => s.registryName === "blueprint-author").allowTools.push("blueprint_save");
  plantedBoth.agents.find((a) => a.id === "tide-proposer").resources.mcpTools["blueprint-author"].push("blueprint_save");
  const plantedBothSer = JSON.stringify(effectiveMcpTools(plantedBoth, plantedBoth.agents.find((a) => a.id === "tide-proposer")));
  console.log(`[R1S1] self-check (b) both-widened visible in effective face      = ${plantedBothSer.includes("blueprint_save")} (want true)`);
  expect(plantedBothSer.includes("blueprint_save"), "scan failed to detect a write face even with allowlist widened (zero-hit is meaningless)");
  const fleetManifest = load().fleetManifest;
  const plantedRes = validateTideTopology({ rolesManifest: plantedBoth, fleetManifest });
  console.log(`[R1S1] self-check (b) validator ok=${plantedRes.ok} codes=${JSON.stringify(codes(plantedRes))} (want false)`);
  expect(plantedRes.ok === false, "validator stayed green on a widened write face");
  return { dutyFace: face, effective, banned };
});

// ── R1 S2: 蓝图面只开给提案岗 ──────────────────────────────────────────────
// The spec's THEN is "every non-proposer role" — so this loop sweeps EVERY pack
// agent, not just the roster. 2026-12-22 measured gap: filtering by
// TIDE_PERMISSION_ROLES skipped a pack role outside the roster; renaming
// `tide-verifier` to an unknown id and giving it `blueprint-author:
// ["blueprint_drafts_list"]` really materializes the leaf, and the only red was
// `TIDE_ROLE_MISSING` (about the missing verifier) — the exclusivity judgement
// never saw the shape though the coverage gate counted this block as judging it
// (verification-chain-must-reach-the-judge).
scenario("R1S2", "蓝图面只开给提案岗", () => {
  const memoryThree = ["memory_query", "memory_read_page", "memory_write_page"];
  const carriesBlueprint = (effective) => JSON.stringify(effective).includes("blueprint_");
  const judgeRole = (roles, agent) => {
    const face = [...(TIDE_ROLE_TOOLS[agent.id] ?? [])].sort();
    const effective = effectiveMcpTools(roles, agent);
    const roster = TIDE_PERMISSION_ROLES.includes(agent.id);
    if (roster) {
      expect(JSON.stringify(face) === JSON.stringify(memoryThree), `${agent.id} duty face is not the memory three`);
      expect(JSON.stringify(Object.keys(effective)) === JSON.stringify(["fd-memory"]), `${agent.id} carries a non-memory server`);
      expect(
        JSON.stringify([...effective["fd-memory"]].sort()) === JSON.stringify(memoryThree),
        `${agent.id} fd-memory face is not the memory three`,
      );
    }
    // Roster or not: a non-proposer role must never materialize a blueprint leaf.
    expect(
      !carriesBlueprint(effective),
      `${agent.id}${roster ? "" : " (outside TIDE_PERMISSION_ROLES)"} carries a blueprint leaf — the exclusivity judge must not skip it`,
    );
    return { id: agent.id, roster, dutyFace: face, effective };
  };

  const { rolesManifest } = load();
  const seen = [];
  for (const agent of rolesManifest.agents.filter((a) => a.id !== "tide-proposer")) {
    const row = judgeRole(rolesManifest, agent);
    seen.push(row);
    console.log(`[R1S2] ${agent.id}${row.roster ? "" : " (non-roster)"} dutyFace=${JSON.stringify(row.dutyFace)} effective=${JSON.stringify(row.effective)}`);
  }
  const rosterOthers = seen.filter((r) => r.roster);
  expect(
    rosterOthers.length === TIDE_PERMISSION_ROLES.length - 1,
    `expected ${TIDE_PERMISSION_ROLES.length - 1} non-proposer permission roles, got ${rosterOthers.length}`,
  );

  // Red-once control for the non-roster branch: swap `tide-verifier`'s id for an
  // unknown one inside the roster size (so the count stays 7) and give it the
  // leaf. The same judgeRole() must red it; the roster sweep above alone would
  // have walked straight past this shape.
  const swapped = clone(rolesManifest);
  const ghost = swapped.agents.find((a) => a.id === "tide-verifier");
  ghost.id = "tide-ghost";
  ghost.resources.mcpServers = ["fd-memory", "blueprint-author"];
  ghost.resources.mcpTools = {
    "fd-memory": ["memory_query", "memory_read_page", "memory_write_page"],
    "blueprint-author": ["blueprint_drafts_list"],
  };
  let ghostReds = 0;
  try {
    judgeRole(swapped, ghost);
  } catch {
    ghostReds = 1;
  }
  console.log(
    `[R1S2] planted non-roster '${ghost.id}': materialized=${carriesBlueprint(effectiveMcpTools(swapped, ghost))} judge reds=${ghostReds} (want 1)`,
  );
  expect(ghostReds === 1, `judge stayed green on a non-roster role carrying the blueprint leaf`);
  // The local scan above is the probe's own judge. The SHIPPED validator is
  // the one that matters at delivery; before 2026-12-23 it skipped every role
  // outside TIDE_PERMISSION_ROLES before the blueprint checks, so this shape
  // returned only TIDE_ROLE_MISSING and no FORBIDDEN row.
  const ghostRes = validateTideTopology({ rolesManifest: swapped, fleetManifest: load().fleetManifest });
  console.log(
    `[R1S2] planted non-roster '${ghost.id}': validator ok=${ghostRes.ok} codes=${JSON.stringify(codes(ghostRes))} (want ok=false with FORBIDDEN)`,
  );
  expect(
    has(ghostRes, "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", ghost.id, "blueprint_drafts_list"),
    "the validator skipped a non-roster role carrying the blueprint leaf",
  );

  // Second red-once control: a ROSTER non-proposer (reviewer) narrowed onto the
  // home server's read leaf, with the pack declaration agreeing. This is the
  // shape the validator-level branch judges by name; judgeRole() only scans
  // effectiveMcpTools, so calling the validator here is what proves the gate —
  // not merely the probe's local scan — sees the leaf on the roster as well.
  const reviewerPlanted = clone(rolesManifest);
  const reviewer = reviewerPlanted.agents.find((a) => a.id === "tide-reviewer");
  reviewer.resources.mcpServers = [...reviewer.resources.mcpServers, TIDE_BLUEPRINT_SERVER];
  reviewer.resources.mcpTools[TIDE_BLUEPRINT_SERVER] = ["blueprint_drafts_list"];
  const reviewerRoleTools = {
    ...TIDE_ROLE_TOOLS,
    "tide-reviewer": [...TIDE_ROLE_TOOLS["tide-reviewer"], "blueprint_drafts_list"],
  };
  expect(
    carriesBlueprint(effectiveMcpTools(reviewerPlanted, reviewer)),
    "planted reviewer did not materialize the blueprint leaf — the gate assertion below would pin nothing",
  );
  const reviewerRes = validateTideTopology({
    rolesManifest: reviewerPlanted,
    fleetManifest: load().fleetManifest,
    roleTools: reviewerRoleTools,
  });
  console.log(
    `[R1S2] planted roster '${reviewer.id}' narrowed onto the read leaf: materialized=true validator ok=${reviewerRes.ok} codes=${JSON.stringify(codes(reviewerRes))} (want ok=false)`,
  );
  expect(reviewerRes.ok === false, "the validator stayed green on a roster non-proposer carrying the blueprint read leaf");
  expect(
    has(reviewerRes, "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", "tide-reviewer", "only 'tide-proposer' holds it"),
    "no FORBIDDEN naming the reviewer and the single-owner rule",
  );

  // Malformed-narrowing half: a non-array `mcpTools['blueprint-author']` is
  // read by effectiveMcpTools as "no narrowing", so the whole server allowlist
  // arrives. The validator used to book only the REQUIRED row about the shape.
  const malformed = clone(rolesManifest);
  const malformedReviewer = malformed.agents.find((a) => a.id === "tide-reviewer");
  malformedReviewer.resources.mcpServers = ["fd-memory", TIDE_BLUEPRINT_SERVER];
  malformedReviewer.resources.mcpTools[TIDE_BLUEPRINT_SERVER] = "blueprint_drafts_list";
  console.log(
    `[R1S2] malformed narrowing: reviewer effective=${JSON.stringify(effectiveMcpTools(malformed, malformedReviewer))}`,
  );
  expect(
    carriesBlueprint(effectiveMcpTools(malformed, malformedReviewer)),
    "the malformed-narrowing reviewer did not materialize the blueprint leaf — the gate assertion below would pin nothing",
  );
  const malformedRes = validateTideTopology({ rolesManifest: malformed, fleetManifest: load().fleetManifest });
  console.log(
    `[R1S2] malformed narrowing: validator ok=${malformedRes.ok} codes=${JSON.stringify(codes(malformedRes))} (want REQUIRED + FORBIDDEN)`,
  );
  expect(
    has(malformedRes, "TIDE_ROLE_MCP_TOOLS_REQUIRED", "tide-reviewer", "non-empty array"),
    "the malformed-shape row was dropped",
  );
  expect(
    has(malformedRes, "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", "tide-reviewer", "malformed mcpTools", "blueprint_drafts_list"),
    "the delivered blueprint leaf was not booked FORBIDDEN on a malformed narrowing",
  );

  // Third red-once control: the proposer itself renamed. The roster misses a
  // proposer (TIDE_ROLE_MISSING), but the renamed role still receives the leaf;
  // the exclusivity rule keys on the role id and must red there too.
  const renamed = clone(rolesManifest);
  renamed.agents.find((a) => a.id === "tide-proposer").id = "tide-ghost";
  const renamedRes = validateTideTopology({ rolesManifest: renamed, fleetManifest: load().fleetManifest });
  console.log(
    `[R1S2] renamed proposer: validator ok=${renamedRes.ok} codes=${JSON.stringify(codes(renamedRes))} (want FORBIDDEN on 'tide-ghost')`,
  );
  expect(
    has(renamedRes, "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", "tide-ghost", "blueprint_drafts_list"),
    "the validator did not book a renamed proposer still receiving the leaf",
  );

  // Fourth red-once control: a roster non-proposer that omits BOTH resource
  // lists. `effectiveMcpTools` then hands it the whole pack (the blueprint
  // leaf included), while the validator used to stop at
  // TIDE_ROLE_MCP_TOOLS_REQUIRED about the absent declaration. R1 S2 puts the
  // ban on the delivered face, so the validator must also book FORBIDDEN.
  const bare = clone(rolesManifest);
  const bareReviewer = bare.agents.find((a) => a.id === "tide-reviewer");
  delete bareReviewer.resources.mcpTools;
  delete bareReviewer.resources.mcpServers;
  console.log(
    `[R1S2] no mcpTools narrowing: reviewer effective=${JSON.stringify(effectiveMcpTools(bare, bareReviewer))}`,
  );
  expect(
    carriesBlueprint(effectiveMcpTools(bare, bareReviewer)),
    "the both-lists-omitted reviewer did not materialize the blueprint leaf — the gate assertion below would pin nothing",
  );
  const bareRes = validateTideTopology({ rolesManifest: bare, fleetManifest: load().fleetManifest });
  console.log(
    `[R1S2] no mcpTools narrowing: validator ok=${bareRes.ok} codes=${JSON.stringify(codes(bareRes))} (want REQUIRED + FORBIDDEN)`,
  );
  expect(
    has(bareRes, "TIDE_ROLE_MCP_TOOLS_REQUIRED", "tide-reviewer", "must declare resources.mcpTools"),
    "the missing-declaration row was dropped",
  );
  expect(
    has(bareRes, "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", "tide-reviewer", "blueprint_drafts_list"),
    "the delivered blueprint leaf was not booked FORBIDDEN when the narrowing is absent",
  );
  return seen;
});

// ── R1 S3b: 省略 mcpTools 收窄同样按生效面判红 ────────────────────────────
scenario("R1S3b", "省略 mcpTools 收窄同样按生效面判红", () => {
  const { rolesManifest, fleetManifest } = load();

  // (a) BOTH lists omitted — the whole pack materializes.
  const bothOmitted = clone(rolesManifest);
  const bothReviewer = bothOmitted.agents.find((a) => a.id === "tide-reviewer");
  delete bothReviewer.resources.mcpTools;
  delete bothReviewer.resources.mcpServers;
  const bothEffective = effectiveMcpTools(bothOmitted, bothReviewer);
  console.log(`[R1S3b] both lists omitted: reviewer effective=${JSON.stringify(bothEffective)}`);
  expect(
    JSON.stringify(bothEffective["blueprint-author"] ?? null) === JSON.stringify(["blueprint_drafts_list"]),
    "runtime check: the leaf did not materialize when both lists are omitted",
  );
  const bothRes = validateTideTopology({ rolesManifest: bothOmitted, fleetManifest });
  console.log(`[R1S3b] both lists omitted: ok=${bothRes.ok} codes=${JSON.stringify(codes(bothRes))}`);
  expect(
    has(bothRes, "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", "tide-reviewer", "blueprint_drafts_list"),
    "no FORBIDDEN for the delivered leaf when both lists are omitted",
  );
  expect(
    has(bothRes, "TIDE_ROLE_MCP_TOOLS_REQUIRED", "tide-reviewer", "must declare resources.mcpTools"),
    "the REQUIRED row for the absent narrowing must stay booked",
  );

  // (b) narrowing omitted, keep-set retains the home server — one server's
  //     whole allowlist materializes.
  const keyOnly = clone(rolesManifest);
  const keyReviewer = keyOnly.agents.find((a) => a.id === "tide-reviewer");
  delete keyReviewer.resources.mcpTools;
  keyReviewer.resources.mcpServers = ["fd-memory", TIDE_BLUEPRINT_SERVER];
  const keyEffective = effectiveMcpTools(keyOnly, keyReviewer);
  console.log(`[R1S3b] keep-set kept, narrowing omitted: reviewer effective=${JSON.stringify(keyEffective)}`);
  expect(
    JSON.stringify(keyEffective[TIDE_BLUEPRINT_SERVER] ?? null) === JSON.stringify(["blueprint_drafts_list"]),
    "runtime check: the leaf did not materialize when only the narrowing is omitted",
  );
  const keyRes = validateTideTopology({ rolesManifest: keyOnly, fleetManifest });
  console.log(`[R1S3b] keep-set kept, narrowing omitted: ok=${keyRes.ok} codes=${JSON.stringify(codes(keyRes))}`);
  expect(
    has(keyRes, "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", "tide-reviewer", "blueprint_drafts_list"),
    "no FORBIDDEN for the delivered leaf when only the narrowing is omitted",
  );

  // Green half: no role on the live pack reaches this shape.
  const live = validateTideTopology({ rolesManifest, fleetManifest });
  expect(live.ok === true, `the live pack reds on the omitted-narrowing judge: ${JSON.stringify(live.errors)}`);
  return { live: Object.keys(bothEffective) };
});

// ── R1 S4b: 省略 mcpTools 对象里单个 server 键同样按生效面判红 ───────────────
scenario("R1S4", "mcpTools 对象里缺单个 server 键同样按生效面判红", () => {
  const { rolesManifest, fleetManifest } = load();

  // (a) the role keeps blueprint-author, but the mcpTools object misses that key.
  const kept = clone(rolesManifest);
  const keptReviewer = kept.agents.find((a) => a.id === "tide-reviewer");
  keptReviewer.resources.mcpServers = ["fd-memory", TIDE_BLUEPRINT_SERVER];
  delete keptReviewer.resources.mcpTools[TIDE_BLUEPRINT_SERVER];
  const keptEffective = effectiveMcpTools(kept, keptReviewer);
  console.log(`[R1S4a] kept server, key absent: reviewer effective=${JSON.stringify(keptEffective)}`);
  expect(
    JSON.stringify(keptEffective[TIDE_BLUEPRINT_SERVER] ?? null) === JSON.stringify(["blueprint_drafts_list"]),
    "runtime check: the leaf did not materialize when the server key is absent from mcpTools",
  );
  const keptRes = validateTideTopology({ rolesManifest: kept, fleetManifest });
  console.log(`[R1S4a] kept server, key absent: ok=${keptRes.ok} codes=${JSON.stringify(codes(keptRes))}`);
  expect(
    has(keptRes, "TIDE_ROLE_MCP_TOOLS_WIDEN", "tide-reviewer", TIDE_BLUEPRINT_SERVER),
    "no WIDEN for the kept server without an mcpTools narrowing",
  );
  expect(
    has(keptRes, "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", "tide-reviewer", "blueprint_drafts_list", "without an mcpTools narrowing"),
    "no FORBIDDEN for the delivered leaf when the server key is absent from mcpTools",
  );

  // (b) mcpServers omitted and mcpTools is an empty object — same delivery.
  const empty = clone(rolesManifest);
  const emptyReviewer = empty.agents.find((a) => a.id === "tide-reviewer");
  delete emptyReviewer.resources.mcpServers;
  emptyReviewer.resources.mcpTools = {};
  const emptyEffective = effectiveMcpTools(empty, emptyReviewer);
  console.log(`[R1S4b] empty mcpTools, no keep-set: reviewer effective=${JSON.stringify(emptyEffective)}`);
  expect(
    JSON.stringify(emptyEffective[TIDE_BLUEPRINT_SERVER] ?? null) === JSON.stringify(["blueprint_drafts_list"]),
    "runtime check: the leaf did not materialize when mcpTools is an empty object and mcpServers is omitted",
  );
  const emptyRes = validateTideTopology({ rolesManifest: empty, fleetManifest });
  console.log(`[R1S4b] empty mcpTools, no keep-set: ok=${emptyRes.ok} codes=${JSON.stringify(codes(emptyRes))}`);
  expect(
    has(emptyRes, "TIDE_ROLE_MCP_TOOLS_WIDEN", "tide-reviewer", TIDE_BLUEPRINT_SERVER),
    "the declaration gap must stay booked as WIDEN when mcpServers is omitted",
  );
  expect(
    has(emptyRes, "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", "tide-reviewer", "blueprint_drafts_list", "without an mcpTools narrowing"),
    "no FORBIDDEN for the delivered leaf when mcpTools is an empty object",
  );

  // Green half: the live pack narrows every server each role keeps.
  const live = validateTideTopology({ rolesManifest, fleetManifest });
  expect(live.ok === true, `the live pack reds on the per-key omission judge: ${JSON.stringify(live.errors)}`);
  return { live: Object.keys(keptEffective) };
});

// ── R1 S5: 收窄里出现非工具名 ──────────────────────────────────────────────
// A well-formed array whose ENTRIES are not tool names used to take the whole
// verdict down: `tool.startsWith` threw a TypeError out of the validator, so
// every row (blueprint and memory alike) disappeared. The runtime half is why
// this is a shape row and not a delivered-leaf ban — `effectiveMcpTools` drops
// non-string leaves.
scenario("R1S5", "收窄数组里出现非工具名时按形状判红，不得抛出", () => {
  const { rolesManifest, fleetManifest } = load();
  const shapes = [
    ["proposer-null", "tide-proposer", null],
    ["reviewer-number", "tide-reviewer", 42],
    ["proposer-object", "tide-proposer", { name: TIDE_BLUEPRINT_LEAF }],
  ];
  for (const [label, role, value] of shapes) {
    const m = clone(rolesManifest);
    const agent = m.agents.find((a) => a.id === role);
    agent.resources.mcpServers = [TIDE_MEMORY_SERVER, TIDE_BLUEPRINT_SERVER];
    agent.resources.mcpTools[TIDE_BLUEPRINT_SERVER] = [value];
    const delivered = effectiveMcpTools(m, agent)[TIDE_BLUEPRINT_SERVER] ?? [];
    console.log(`[R1S5:${label}] delivered = ${JSON.stringify(delivered)}`);
    expect(JSON.stringify(delivered) === "[]", `runtime check: a non-string leaf must not be delivered (${label})`);
    let res;
    try {
      res = validateTideTopology({ rolesManifest: m, fleetManifest });
    } catch (err) {
      throw new Error(`the validator threw on ${label}: ${err?.name}: ${err?.message}`);
    }
    console.log(`[R1S5:${label}] ok=${res.ok} codes=${JSON.stringify(codes(res))}`);
    expect(
      has(res, "TIDE_ROLE_MCP_TOOLS_REQUIRED", `role '${role}' mcpTools['${TIDE_BLUEPRINT_SERVER}']`, "not a tool name"),
      `no shape row naming the role and the server key (${label})`,
    );
  }
  const live = validateTideTopology({ rolesManifest, fleetManifest });
  expect(live.ok === true, `the live pack reds on the non-string judge: ${JSON.stringify(live.errors)}`);
  return { shapes: shapes.length };
});

// ── R2 S1: pack 先扩、topology 未跟上 → WIDEN ──────────────────────────────
scenario("R2S1", "pack 先扩、topology 未跟上判红", () => {
  const { rolesManifest, fleetManifest } = load();
  const oldFace = { ...TIDE_ROLE_TOOLS, "tide-proposer": ["memory_query", "memory_read_page", "memory_write_page"] };
  const res = validateTideTopology({ rolesManifest, fleetManifest, roleTools: oldFace });
  console.log(`[R2S1] ok=${res.ok} codes=${JSON.stringify(codes(res))}`);
  for (const e of res.errors) console.log(`[R2S1]   ${e.code} | ${e.error}`);
  expect(res.ok === false, "validator stayed green with pack widened ahead of topology");
  expect(
    has(res, "TIDE_ROLE_MCP_TOOLS_WIDEN", "tide-proposer", "blueprint_drafts_list"),
    "no WIDEN naming tide-proposer + blueprint_drafts_list",
  );
  return res.errors.map((e) => `${e.code} | ${e.error}`);
});

// ── R2 S2: topology 先授、pack 未声明 → REQUIRED ───────────────────────────
scenario("R2S2", "topology 先授、pack 未声明判红", () => {
  const { rolesManifest, fleetManifest } = load();
  const r = clone(rolesManifest);
  const proposer = r.agents.find((a) => a.id === "tide-proposer");
  proposer.resources.mcpServers = proposer.resources.mcpServers.filter((s) => s !== "blueprint-author");
  delete proposer.resources.mcpTools["blueprint-author"];
  const res = validateTideTopology({ rolesManifest: r, fleetManifest });
  console.log(`[R2S2] ok=${res.ok} codes=${JSON.stringify(codes(res))}`);
  for (const e of res.errors) console.log(`[R2S2]   ${e.code} | ${e.error}`);
  expect(res.ok === false, "validator stayed green with topology granting an undeclared leaf");
  expect(
    has(res, "TIDE_ROLE_MCP_TOOLS_REQUIRED", "tide-proposer", "blueprint_drafts_list"),
    "no REQUIRED naming tide-proposer + blueprint_drafts_list",
  );
  return res.errors.map((e) => `${e.code} | ${e.error}`);
});

// ── R2 S3: server 清单与 mcpTools 必须同面 ─────────────────────────────────
scenario("R2S3", "server 清单与 mcpTools 必须同面", () => {
  const { rolesManifest, fleetManifest } = load();
  const out = [];

  // (a) the leaf is declared, but the server is dropped from the list that
  //     materializes it → the grant dies at materialization time.
  const dropped = clone(rolesManifest);
  const proposer = dropped.agents.find((a) => a.id === "tide-proposer");
  proposer.resources.mcpServers = proposer.resources.mcpServers.filter((s) => s !== "blueprint-author");
  const rd = validateTideTopology({ rolesManifest: dropped, fleetManifest });
  console.log(`[R2S3a] mcpServers drop: ok=${rd.ok} codes=${JSON.stringify(codes(rd))}`);
  for (const e of rd.errors) console.log(`[R2S3a]   ${e.code} | ${e.error}`);
  expect(rd.ok === false, "validator stayed green with a leaf declared but its server not kept");
  expect(
    has(rd, "TIDE_ROLE_MCP_TOOLS_REQUIRED", "tide-proposer", "blueprint-author"),
    "no REQUIRED naming tide-proposer + blueprint-author",
  );
  expect(
    JSON.stringify(Object.keys(effectiveMcpTools(dropped, proposer))) === JSON.stringify(["fd-memory"]),
    "effectiveMcpTools still materializes the dropped server — probe expectation out of date",
  );
  out.push(...rd.errors.map((e) => `a: ${e.code} | ${e.error}`));

  // (b) a non-proposer keeps the server with no mcpTools narrowing → the pack
  //     allowlist applies whole, i.e. another role gains the blueprint leaf.
  const kept = clone(rolesManifest);
  const reviewer = kept.agents.find((a) => a.id === "tide-reviewer");
  reviewer.resources.mcpServers = [...reviewer.resources.mcpServers, "blueprint-author"];
  const rk = validateTideTopology({ rolesManifest: kept, fleetManifest });
  console.log(`[R2S3b] mcpServers add:  ok=${rk.ok} codes=${JSON.stringify(codes(rk))}`);
  for (const e of rk.errors) console.log(`[R2S3b]   ${e.code} | ${e.error}`);
  expect(rk.ok === false, "validator stayed green with an un-narrowed server kept by a non-proposer");
  expect(
    has(rk, "TIDE_ROLE_MCP_TOOLS_WIDEN", "tide-reviewer", "blueprint-author"),
    "no WIDEN naming tide-reviewer + blueprint-author",
  );
  expect(
    JSON.stringify(effectiveMcpTools(kept, reviewer)["blueprint-author"]) === JSON.stringify(["blueprint_drafts_list"]),
    "effectiveMcpTools no longer hands the whole allowlist — probe expectation out of date",
  );
  out.push(...rk.errors.map((e) => `b: ${e.code} | ${e.error}`));
  return out;
});

// ── R3 S1: 第二 server 的叶不被记忆义务误判 ────────────────────────────────
scenario("R3S1", "第二 server 的叶不被记忆义务误判", () => {
  const { rolesManifest, fleetManifest } = load();
  const proposer = rolesManifest.agents.find((a) => a.id === "tide-proposer");
  console.log(`[R3S1] proposer mcpServers = ${JSON.stringify(proposer.resources.mcpServers)}`);
  console.log(`[R3S1] proposer mcpTools   = ${JSON.stringify(proposer.resources.mcpTools)}`);
  const res = validateTideTopology({ rolesManifest, fleetManifest });
  console.log(`[R3S1] ok=${res.ok} errors=${res.errors.length} codes=${JSON.stringify(codes(res))}`);
  for (const e of res.errors) console.log(`[R3S1]   ${e.code} | ${e.error}`);
  // The misfire this Scenario rules out has ONE signature: the server-scoped
  // memory duty (`must keep '<tool>'`, tide-topology.js:297) firing even though
  // fd-memory still declares the tool. Judge that class, not validator-wide
  // greenness — on 2026-12-12 the pack gained cliVerbs (fleet-packs 789b1f3/
  // 0d9dfdb) and unrelated TIDE_ROLE_CLI_VERB_WIDEN rows made this Scenario
  // read as a memory-duty failure. R3S1's THEN in spec.md was narrowed the same
  // day to name exactly this invariant. Red-green measured: with the narrowing
  // reverted, `must keep 'memory_query'`/`'memory_read_page'` fire on the real
  // pack; with it in place they do not.
  const misfired = res.errors.filter(
    (e) => e.code === "TIDE_ROLE_MCP_TOOLS_REQUIRED" && /must keep '(memory_query|memory_read_page)'/.test(e.error),
  );
  const blueprintRequired = res.errors.filter(
    (e) => e.code === "TIDE_ROLE_MCP_TOOLS_REQUIRED" && /blueprint/.test(e.error),
  );
  expect(misfired.length === 0, `memory duty misfired onto the second server: ${JSON.stringify(misfired)}`);
  expect(blueprintRequired.length === 0, `blueprint server booked as a memory server: ${JSON.stringify(blueprintRequired)}`);
  expect(
    JSON.stringify(proposer.resources.mcpTools["blueprint-author"]) === JSON.stringify(["blueprint_drafts_list"]),
    "blueprint-author does not carry exactly the read-only leaf",
  );
  // Everything else red on the real pack is a DIFFERENT change's double-book
  // (reported, not judged here): this Scenario owns the memory-duty dimension.
  // Narrow the exemption to the one known other dimension by code, so a NOVEL
  // error class still reds this Scenario instead of being swallowed.
  const other = res.errors.filter((e) => !misfired.includes(e) && !blueprintRequired.includes(e));
  const foreign = other.filter((e) => !String(e.code).startsWith("TIDE_ROLE_CLI_VERB_"));
  if (other.length) {
    console.log(`[R3S1] out-of-scope drift (cliVerbs double-book, owned elsewhere): ${JSON.stringify(codes({ errors: other }))}`);
  }
  expect(foreign.length === 0, `unattributed validator errors on the real pack: ${JSON.stringify(foreign)}`);
  return { ok: res.ok, errors: res.errors.length, misfired: misfired.length, outOfScope: other.length };
});

// ── R1 S3: 省略 server 清单不得按整包默认放行 ──────────────────────────────
scenario("R1S3", "省略 server 清单不得按整包默认放行", () => {
  const { rolesManifest, fleetManifest } = load();
  const r = clone(rolesManifest);
  for (const a of r.agents) delete a.resources.mcpServers;
  const reviewer = r.agents.find((a) => a.id === "tide-reviewer");
  const effective = effectiveMcpTools(r, reviewer);
  console.log(`[R1S3] reviewer effective(with list omitted) = ${JSON.stringify(effective)}`);
  // Runtime half: on this shape the leaf really arrives (that is why the
  // omission is a widen, not a harmless default).
  expect(
    JSON.stringify(effective["blueprint-author"]) === JSON.stringify(["blueprint_drafts_list"]),
    "effectiveMcpTools no longer hands the whole pack on an omitted list — probe expectation out of date",
  );
  const res = validateTideTopology({ rolesManifest: r, fleetManifest });
  console.log(`[R1S3] ok=${res.ok} codes=${JSON.stringify(codes(res))}`);
  for (const e of res.errors) console.log(`[R1S3]   ${e.code} | ${e.error}`);
  expect(res.ok === false, "validator stayed green with every role's server list omitted");
  expect(
    has(res, "TIDE_ROLE_MCP_TOOLS_WIDEN", "tide-reviewer", "blueprint-author"),
    "no WIDEN naming tide-reviewer + blueprint-author on the omitted list",
  );
  // Control: the same omitted list where every server IS narrowed in mcpTools
  // is not a widen — effectiveMcpTools intersects with the role's mcpTools, so
  // a narrowed server keeps its narrowing (measured 2026-12-22; a first draft
  // that booked every pack server here was wrong).
  const narrowed = clone(rolesManifest);
  for (const a of narrowed.agents) {
    delete a.resources.mcpServers;
    for (const s of narrowed.mcpServers) {
      if (!(s.registryName in a.resources.mcpTools)) a.resources.mcpTools[s.registryName] = [];
    }
  }
  const p = narrowed.agents.find((a) => a.id === "tide-proposer");
  console.log(`[R1S3] control (all narrowed) proposer fd-memory = ${JSON.stringify(effectiveMcpTools(narrowed, p)["fd-memory"])}`);
  expect(
    JSON.stringify(effectiveMcpTools(narrowed, p)["fd-memory"]) === JSON.stringify(p.resources.mcpTools["fd-memory"]),
    "runtime check: an omitted list widened a server the role narrows in mcpTools",
  );
  const controlRes = validateTideTopology({ rolesManifest: narrowed, fleetManifest });
  expect(
    !controlRes.errors.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_WIDEN" && /omits resources\.mcpServers/.test(e.error)),
    `a fully narrowed omitted list must not be booked as a widen: ${JSON.stringify(controlRes.errors)}`,
  );
  return res.errors.map((e) => `${e.code} | ${e.error}`);
});

// ── RECON S1 (cont.): the search clause of "工具面不超范围" ─────────────────
// The suite's `registry-search` case pins the same shapes; this block is the
// verifier's independent reading through the public validator only.
scenario("RECON1b", "搜索族四账一致判红且四面各自可达", () => {
  const { rolesManifest, fleetManifest } = load();
  const out = [];

  // (a) table-only: nothing materializes, every subset check is satisfied.
  const tableOnly = {
    ...TIDE_ROLE_TOOLS,
    "tide-proposer": [...TIDE_ROLE_TOOLS["tide-proposer"], "tavily_search"],
  };
  const tableRes = validateTideTopology({ rolesManifest, fleetManifest, roleTools: tableOnly });
  console.log(`[RECON1b] table-only ok=${tableRes.ok} codes=${JSON.stringify(codes(tableRes))} (want false)`);
  expect(tableRes.ok === false, "validator stayed green with a table-only search tool");
  expect(
    has(tableRes, "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", "tide-proposer", "tavily_search"),
    "no FORBIDDEN naming tide-proposer + tavily_search on the table-only shape",
  );
  out.push(...tableRes.errors.map((e) => `a: ${e.code} | ${e.error}`));

  // (b) every surface agrees; the leaf name is neutral, so only the SERVER
  //     family can identify it — and the runtime really hands it over.
  const widened = clone(rolesManifest);
  widened.mcpServers.push({ registryName: "brave-search", allowTools: ["web_search"] });
  const proposer = widened.agents.find((a) => a.id === "tide-proposer");
  proposer.resources.mcpServers = [...proposer.resources.mcpServers, "brave-search"];
  proposer.resources.mcpTools["brave-search"] = ["web_search"];
  const roleTools = {
    ...TIDE_ROLE_TOOLS,
    "tide-proposer": [...TIDE_ROLE_TOOLS["tide-proposer"], "web_search"],
  };
  expect(
    JSON.stringify(effectiveMcpTools(widened, proposer)["brave-search"]) === JSON.stringify(["web_search"]),
    "effectiveMcpTools no longer delivers the planted search server — probe expectation out of date",
  );
  const res = validateTideTopology({ rolesManifest: widened, fleetManifest, roleTools });
  console.log(`[RECON1b] four surfaces agree ok=${res.ok} codes=${JSON.stringify(codes(res))} (want false)`);
  for (const e of res.errors) console.log(`[RECON1b]   ${e.code} | ${e.error}`);
  expect(res.ok === false, "validator stayed green with all four surfaces agreeing on a search server");
  expect(
    has(res, "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", "tide-proposer", "brave-search", "(brave)"),
    "no FORBIDDEN naming tide-proposer + brave-search + family brave",
  );
  out.push(...res.errors.map((e) => `b: ${e.code} | ${e.error}`));

  // (b2) each remaining face reachable ALONE, with its own label pinned — the
  //      labels are what a deleted branch would take away.
  const proposerWith = (manifest) => manifest.agents.find((a) => a.id === "tide-proposer");
  const forb = (r, label) =>
    r.errors.filter((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /registry-search/.test(e.error) && label.test(e.error));

  const declaredServer = clone(rolesManifest);
  declaredServer.mcpServers.push({ registryName: "serper-mcp", allowTools: ["search"] });
  proposerWith(declaredServer).resources.mcpTools["serper-mcp"] = ["search"];
  const declaredServerRes = validateTideTopology({
    rolesManifest: declaredServer,
    fleetManifest,
    roleTools: { ...TIDE_ROLE_TOOLS, "tide-proposer": [...TIDE_ROLE_TOOLS["tide-proposer"], "search"] },
  });
  console.log(`[RECON1b] declared-server-only rows = ${forb(declaredServerRes, /pack declaration server/).length} (want >=1)`);
  expect(
    forb(declaredServerRes, /pack declaration server/).some((e) => /serper-mcp/.test(e.error) && /\(serper\)/.test(e.error)),
    `declaration-server face is not reachable alone: ${JSON.stringify(declaredServerRes.errors)}`,
  );

  const declaredLeaf = clone(rolesManifest);
  declaredLeaf.mcpServers.push({ registryName: "search-gateway", allowTools: ["tavily_search"] });
  proposerWith(declaredLeaf).resources.mcpTools["search-gateway"] = ["tavily_search"];
  const declaredLeafRes = validateTideTopology({
    rolesManifest: declaredLeaf,
    fleetManifest,
    roleTools: { ...TIDE_ROLE_TOOLS, "tide-proposer": [...TIDE_ROLE_TOOLS["tide-proposer"], "tavily_search"] },
  });
  console.log(`[RECON1b] declared-leaf-only rows = ${forb(declaredLeafRes, /pack declaration tool/).length} (want >=1)`);
  expect(
    forb(declaredLeafRes, /pack declaration tool/).some((e) => /tavily_search/.test(e.error)),
    `declaration-leaf face is not reachable alone: ${JSON.stringify(declaredLeafRes.errors)}`,
  );

  const deliveredServer = clone(rolesManifest);
  deliveredServer.mcpServers.push({ registryName: "serper-mcp", allowTools: ["search"] });
  proposerWith(deliveredServer).resources.mcpServers = [...proposerWith(deliveredServer).resources.mcpServers, "serper-mcp"];
  const deliveredServerRes = validateTideTopology({
    rolesManifest: deliveredServer,
    fleetManifest,
    roleTools: { ...TIDE_ROLE_TOOLS, "tide-proposer": [...TIDE_ROLE_TOOLS["tide-proposer"], "search"] },
  });
  console.log(`[RECON1b] delivered-server-only rows = ${forb(deliveredServerRes, /delivered face server/).length} (want >=1)`);
  expect(
    forb(deliveredServerRes, /delivered face server/).some((e) => /serper-mcp/.test(e.error)),
    `delivered-server face is not reachable alone: ${JSON.stringify(deliveredServerRes.errors)}`,
  );

  const deliveredLeaf = clone(rolesManifest);
  deliveredLeaf.mcpServers.push({ registryName: "search-gateway", allowTools: ["tavily_search"] });
  proposerWith(deliveredLeaf).resources.mcpServers = [...proposerWith(deliveredLeaf).resources.mcpServers, "search-gateway"];
  const deliveredLeafRes = validateTideTopology({
    rolesManifest: deliveredLeaf,
    fleetManifest,
    roleTools: { ...TIDE_ROLE_TOOLS, "tide-proposer": [...TIDE_ROLE_TOOLS["tide-proposer"], "tavily_search"] },
  });
  console.log(`[RECON1b] delivered-leaf-only rows = ${forb(deliveredLeafRes, /delivered face tool/).length} (want >=1)`);
  expect(
    forb(deliveredLeafRes, /delivered face tool/).some((e) => /tavily_search/.test(e.error)),
    `delivered-leaf face is not reachable alone: ${JSON.stringify(deliveredLeafRes.errors)}`,
  );

  // (c) Anti-false-positive: the bundled platform `websearch` server (neutral
  //     `web_search` leaf) is NOT a registry-search family. Same four-book
  //     shape, and the ban must stay silent.
  const bundled = clone(rolesManifest);
  bundled.mcpServers.push({ registryName: "websearch", allowTools: ["web_search", "web_read"] });
  const bundledProposer = bundled.agents.find((a) => a.id === "tide-proposer");
  bundledProposer.resources.mcpServers = [...bundledProposer.resources.mcpServers, "websearch"];
  bundledProposer.resources.mcpTools["websearch"] = ["web_search"];
  const bundledRes = validateTideTopology({
    rolesManifest: bundled,
    fleetManifest,
    roleTools: { ...TIDE_ROLE_TOOLS, "tide-proposer": [...TIDE_ROLE_TOOLS["tide-proposer"], "web_search"] },
  });
  const bundledHits = bundledRes.errors.filter(
    (e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /registry-search/.test(e.error),
  );
  console.log(`[RECON1b] bundled websearch booked as registry-search = ${bundledHits.length} (want 0)`);
  for (const e of bundledHits) console.log(`[RECON1b]   ${e.code} | ${e.error}`);
  expect(bundledHits.length === 0, `the bundled websearch server was booked as registry-search: ${JSON.stringify(bundledHits)}`);

  // (d) Green half on real data, same signature as the suite.
  const live = validateTideTopology({ rolesManifest, fleetManifest });
  const liveHits = live.errors.filter(
    (e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /registry-search/.test(e.error),
  );
  console.log(`[RECON1b] live pack registry-search rows = ${liveHits.length} (want 0)`);
  expect(liveHits.length === 0, `the search ban fires on the untouched live pack: ${JSON.stringify(liveHits)}`);
  return out;
});

// ── R3 S2: 记忆 server 掉工具仍判红 ────────────────────────────────────────
scenario("R3S2", "记忆 server 掉工具仍判红", () => {
  const { rolesManifest, fleetManifest } = load();
  const out = [];
  for (const dropped of ["memory_query", "memory_read_page"]) {
    const r = clone(rolesManifest);
    const proposer = r.agents.find((a) => a.id === "tide-proposer");
    proposer.resources.mcpTools["fd-memory"] = proposer.resources.mcpTools["fd-memory"].filter((t) => t !== dropped);
    const res = validateTideTopology({ rolesManifest: r, fleetManifest });
    console.log(`[R3S2] drop ${dropped}: ok=${res.ok} codes=${JSON.stringify(codes(res))}`);
    for (const e of res.errors) console.log(`[R3S2]   ${e.code} | ${e.error}`);
    expect(res.ok === false, `validator stayed green with fd-memory missing ${dropped}`);
    // "must keep '<tool>'" is emitted ONLY by the TIDE_MEMORY_SERVER branch
    // (server/tide-topology.js:297-303); the duty-face floor says "must declare
    // duty tool '<tool>'". Both must name the dropped tool.
    expect(
      has(res, "TIDE_ROLE_MCP_TOOLS_REQUIRED", "tide-proposer", `must keep '${dropped}'`),
      `memory-server branch did not fire for ${dropped}`,
    );
    expect(
      has(res, "TIDE_ROLE_MCP_TOOLS_REQUIRED", "tide-proposer", `must declare duty tool '${dropped}'`),
      `duty-face floor did not fire for ${dropped}`,
    );
    out.push({ dropped, errors: res.errors.map((e) => `${e.code} | ${e.error}`) });
    // Third face of the same Scenario: a SHADOWED fd-memory entry (declared
    // before the clean one, so `effectiveMcpTools` folds it away) that drops a
    // duty tool used to read green, because the server-layer scan read the
    // last-wins `mcpByName` Map. Measured 2026-12-23 on a live-pack clone.
    const shadowed = clone(rolesManifest);
    const clean = shadowed.mcpServers.find((m) => m.registryName === TIDE_MEMORY_SERVER);
    const shadow = clone(clean);
    shadow.allowTools = shadow.allowTools.filter((t) => t !== dropped);
    shadowed.mcpServers = [shadow, ...shadowed.mcpServers];
    const shadowProposer = shadowed.agents.find((a) => a.id === "tide-proposer");
    const shadowDelivered = effectiveMcpTools(shadowed, shadowProposer)["fd-memory"] ?? [];
    console.log(`[R3S2] shadow drop ${dropped}: runtime still delivers = ${shadowDelivered.includes(dropped)} (want true)`);
    expect(shadowDelivered.includes(dropped), `${dropped}: the shadowed entry must lose the runtime fold`);
    const shadowRes = validateTideTopology({ rolesManifest: shadowed, fleetManifest });
    console.log(`[R3S2] shadow drop ${dropped}: ok=${shadowRes.ok} codes=${JSON.stringify(codes(shadowRes))}`);
    for (const e of shadowRes.errors) console.log(`[R3S2]   ${e.code} | ${e.error}`);
    expect(shadowRes.ok === false, `validator stayed green with a SHADOWED fd-memory entry missing ${dropped}`);
    expect(
      has(shadowRes, "TIDE_ROLE_MCP_TOOLS_REQUIRED", `server '${TIDE_MEMORY_SERVER}' allowlist must keep`, `'${dropped}'`),
      `shadowed fd-memory drop of ${dropped} was not booked at the server layer`,
    );
  }
  return out;
});

// ── R2 S4: 缺整张 server 清单按整包放行 ────────────────────────────────────
scenario("R2S4", "缺整张清单按整包放行同样判红", () => {
  const { rolesManifest, fleetManifest } = load();
  const out = [];

  // A non-proposer omits the WHOLE resources.mcpServers key and does not
  // narrow blueprint-author in mcpTools: the keep-set is null, so the pack
  // allowlist applies unfiltered and the role really receives the leaf.
  const bare = clone(rolesManifest);
  const reviewer = bare.agents.find((a) => a.id === "tide-reviewer");
  delete reviewer.resources.mcpServers;
  const delivered = effectiveMcpTools(bare, reviewer);
  console.log(`[R2S4a] reviewer effective(with list omitted) = ${JSON.stringify(delivered)}`);
  expect(
    JSON.stringify(delivered["blueprint-author"]) === JSON.stringify(["blueprint_drafts_list"]),
    "effectiveMcpTools no longer hands the leaf on an omitted list — probe expectation out of date",
  );
  const res = validateTideTopology({ rolesManifest: bare, fleetManifest });
  console.log(`[R2S4a] ok=${res.ok} codes=${JSON.stringify(codes(res))}`);
  for (const e of res.errors) console.log(`[R2S4a]   ${e.code} | ${e.error}`);
  expect(res.ok === false, "validator stayed green with the omitted list");
  expect(
    has(res, "TIDE_ROLE_MCP_TOOLS_WIDEN", "tide-reviewer", "blueprint-author"),
    "no WIDEN naming tide-reviewer + blueprint-author on the omitted list",
  );
  out.push(...res.errors.map((e) => `a: ${e.code} | ${e.error}`));

  // Reverse control: the SAME omitted list, but every server narrowed in
  // mcpTools. `effectiveMcpTools` intersects with the role's narrowing, so a
  // narrowed server keeps its narrowing and this must NOT be booked as a widen.
  const narrowed = clone(rolesManifest);
  for (const agent of narrowed.agents) {
    delete agent.resources.mcpServers;
    for (const server of narrowed.mcpServers) {
      if (!(server.registryName in agent.resources.mcpTools)) agent.resources.mcpTools[server.registryName] = [];
    }
  }
  const control = validateTideTopology({ rolesManifest: narrowed, fleetManifest });
  const controlWidens = control.errors.filter(
    (e) => e.code === "TIDE_ROLE_MCP_TOOLS_WIDEN" && /omits resources\.mcpServers/.test(e.error),
  );
  console.log(`[R2S4b] control (all narrowed) omitted-list widen rows = ${controlWidens.length} (want 0)`);
  expect(controlWidens.length === 0, `a fully narrowed omitted list was booked as a widen: ${JSON.stringify(controlWidens)}`);
  return out;
});

// ── R2 S5: 蓝图叶挂错 server ───────────────────────────────────────────────
scenario("R2S5", "蓝图叶挂错 server 判红（含重复声明与 allowlist 停放）", () => {
  const { rolesManifest, fleetManifest } = load();
  const out = [];

  // (a) MOVE the leaf to fd-memory and widen that server's allowlist, so the
  //     runtime really hands it over. Declaration checks all read green on
  //     this shape — only the one-server rule can red it.
  const moved = clone(rolesManifest);
  const fd = moved.mcpServers.find((m) => m.registryName === TIDE_MEMORY_SERVER);
  fd.allowTools = [...fd.allowTools, "blueprint_drafts_list"];
  const movedProposer = moved.agents.find((a) => a.id === "tide-proposer");
  movedProposer.resources.mcpServers = movedProposer.resources.mcpServers.filter((s) => s !== TIDE_BLUEPRINT_SERVER);
  movedProposer.resources.mcpTools[TIDE_MEMORY_SERVER] = [
    ...movedProposer.resources.mcpTools[TIDE_MEMORY_SERVER],
    "blueprint_drafts_list",
  ];
  delete movedProposer.resources.mcpTools[TIDE_BLUEPRINT_SERVER];
  const delivered = effectiveMcpTools(moved, movedProposer);
  console.log(`[R2S5a] moved effective = ${JSON.stringify(delivered)}`);
  expect(
    (delivered[TIDE_MEMORY_SERVER] ?? []).includes("blueprint_drafts_list"),
    "effectiveMcpTools no longer delivers the moved leaf — probe expectation out of date",
  );
  const rm = validateTideTopology({ rolesManifest: moved, fleetManifest });
  console.log(`[R2S5a] ok=${rm.ok} codes=${JSON.stringify(codes(rm))}`);
  for (const e of rm.errors) console.log(`[R2S5a]   ${e.code} | ${e.error}`);
  expect(rm.ok === false, "validator stayed green with the leaf moved off blueprint-author");
  expect(
    has(rm, "TIDE_ROLE_MCP_TOOLS_WRONG_SERVER", "tide-proposer", TIDE_MEMORY_SERVER, "blueprint_drafts_list"),
    "no WRONG_SERVER naming tide-proposer + fd-memory + blueprint_drafts_list",
  );
  out.push(...rm.errors.map((e) => `a: ${e.code} | ${e.error}`));

  // (b) DUPLICATE the leaf: the primary channel is intact, so nothing else
  //     reds — the wrong-server rule must still fire.
  const dup = clone(rolesManifest);
  const fd2 = dup.mcpServers.find((m) => m.registryName === TIDE_MEMORY_SERVER);
  fd2.allowTools = [...fd2.allowTools, "blueprint_drafts_list"];
  const dupProposer = dup.agents.find((a) => a.id === "tide-proposer");
  dupProposer.resources.mcpTools[TIDE_MEMORY_SERVER] = [
    ...dupProposer.resources.mcpTools[TIDE_MEMORY_SERVER],
    "blueprint_drafts_list",
  ];
  expect(
    JSON.stringify(effectiveMcpTools(dup, dupProposer)[TIDE_BLUEPRINT_SERVER]) === JSON.stringify(["blueprint_drafts_list"]),
    "the primary blueprint channel is no longer intact in the duplicated shape",
  );
  const rd = validateTideTopology({ rolesManifest: dup, fleetManifest });
  console.log(`[R2S5b] ok=${rd.ok} codes=${JSON.stringify(codes(rd))}`);
  for (const e of rd.errors) console.log(`[R2S5b]   ${e.code} | ${e.error}`);
  expect(rd.ok === false, "validator stayed green with the leaf duplicated across servers");
  expect(
    has(rd, "TIDE_ROLE_MCP_TOOLS_WRONG_SERVER", "tide-proposer", TIDE_MEMORY_SERVER),
    "no WRONG_SERVER naming tide-proposer + fd-memory on the duplicated shape",
  );
  out.push(...rd.errors.map((e) => `b: ${e.code} | ${e.error}`));

  // (c) ALLOWLIST-ONLY: park the leaf in fd-memory's allowTools and let no role
  //     name it. Nothing is delivered (the role narrowing stays clean), so this
  //     is a declaration-layer shape — and before the server-layer half of the
  //     rule existed it read ok=true on a real pack copy. R2 says a blueprint
  //     leaf appearing on another server is a wrong home; the allowlist is
  //     where it appears, so the judgment must name the server and the leaf.
  const parked = clone(rolesManifest);
  const fd3 = parked.mcpServers.find((m) => m.registryName === TIDE_MEMORY_SERVER);
  fd3.allowTools = [...fd3.allowTools, "blueprint_drafts_list"];
  const parkProposer = parked.agents.find((a) => a.id === "tide-proposer");
  console.log(`[R2S5c] parked proposer effective = ${JSON.stringify(effectiveMcpTools(parked, parkProposer))}`);
  expect(
    !(effectiveMcpTools(parked, parkProposer)[TIDE_MEMORY_SERVER] ?? []).includes("blueprint_drafts_list"),
    "the parked allowlist leaf reached the proposer at runtime — the shape is no longer declaration-only",
  );
  const rp = validateTideTopology({ rolesManifest: parked, fleetManifest });
  console.log(`[R2S5c] ok=${rp.ok} codes=${JSON.stringify(codes(rp))}`);
  for (const e of rp.errors) console.log(`[R2S5c]   ${e.code} | ${e.error}`);
  expect(rp.ok === false, "validator stayed green with the leaf parked on another server's allowlist");
  expect(
    rp.errors.some(
      (e) =>
        e.code === "TIDE_ROLE_MCP_TOOLS_WRONG_SERVER" &&
        /server 'fd-memory' allowlist/.test(e.error) &&
        /blueprint_drafts_list/.test(e.error),
    ),
    "no WRONG_SERVER naming the fd-memory allowlist and blueprint_drafts_list",
  );
  out.push(...rp.errors.map((e) => `c: ${e.code} | ${e.error}`));

  // (d) SHADOWED DUPLICATE ENTRY: declare a bad entry BEFORE the clean one. The
  //     last-wins Map keeps the clean entry, so nothing is delivered — but the
  //     pack still declares the bad allowlist, and R2 judges the server list
  //     itself. Before the mcpEntries half existed this shape read ok=true.
  const shadowed = clone(rolesManifest);
  shadowed.mcpServers = [
    { registryName: TIDE_MEMORY_SERVER, allowTools: ["memory_query", "memory_read_page", "memory_write_page", "blueprint_drafts_list"] },
    ...shadowed.mcpServers,
  ];
  const shadowProposer = shadowed.agents.find((a) => a.id === "tide-proposer");
  console.log(`[R2S5d] shadowed proposer effective = ${JSON.stringify(effectiveMcpTools(shadowed, shadowProposer))}`);
  expect(
    !(effectiveMcpTools(shadowed, shadowProposer)[TIDE_MEMORY_SERVER] ?? []).includes("blueprint_drafts_list"),
    "the shadowed allowlist entry reached the proposer at runtime — the shape is no longer declaration-only",
  );
  const rs = validateTideTopology({ rolesManifest: shadowed, fleetManifest });
  console.log(`[R2S5d] ok=${rs.ok} codes=${JSON.stringify(codes(rs))}`);
  for (const e of rs.errors) console.log(`[R2S5d]   ${e.code} | ${e.error}`);
  expect(rs.ok === false, "validator stayed green with a shadowed server entry carrying the blueprint leaf");
  expect(
    rs.errors.some(
      (e) =>
        e.code === "TIDE_ROLE_MCP_TOOLS_WRONG_SERVER" &&
        /server 'fd-memory' allowlist/.test(e.error) &&
        /blueprint_drafts_list/.test(e.error),
    ),
    "no WRONG_SERVER naming the shadowed fd-memory allowlist and blueprint_drafts_list",
  );
  out.push(...rs.errors.map((e) => `d: ${e.code} | ${e.error}`));

  // Green half: the live pack rides blueprint-author only.
  const live = validateTideTopology({ rolesManifest, fleetManifest });
  expect(
    live.errors.filter((e) => e.code === "TIDE_ROLE_MCP_TOOLS_WRONG_SERVER").length === 0,
    "the wrong-server rule fires on the untouched live pack",
  );
  return out;
});

// ── R2 S6: home server 未 pin（整面声明） ──────────────────────────────────
scenario("R2S6", "home server 未 pin（整面声明）同样判红", () => {
  const { rolesManifest, fleetManifest } = load();
  const out = [];
  const homeOf = (m) => m.mcpServers.find((s) => s.registryName === TIDE_BLUEPRINT_SERVER);
  const unpinnedShapes = [
    [
      "fullSurface",
      (entry) => {
        delete entry.allowTools;
        entry.fullSurface = true;
        entry.fullSurfaceReason = "the server serves the one leaf";
      },
    ],
    [
      "no allowTools key",
      (entry) => {
        delete entry.allowTools;
      },
    ],
  ];

  for (const [label, mutate] of unpinnedShapes) {
    // (a) No role keeps the home server. Nothing materializes, so this is a
    //     declaration-layer shape — the server entry itself must still be booked.
    const declared = clone(rolesManifest);
    mutate(homeOf(declared));
    const declaredProposer = declared.agents.find((a) => a.id === "tide-proposer");
    declaredProposer.resources.mcpServers = declaredProposer.resources.mcpServers.filter((s) => s !== TIDE_BLUEPRINT_SERVER);
    delete declaredProposer.resources.mcpTools[TIDE_BLUEPRINT_SERVER];
    console.log(`[R2S6a:${label}] proposer effective = ${JSON.stringify(effectiveMcpTools(declared, declaredProposer))}`);
    expect(
      !JSON.stringify(effectiveMcpTools(declared, declaredProposer)).includes("blueprint_"),
      `${label}: the unpinned entry must not materialize any blueprint leaf when no role keeps it`,
    );
    const rd = validateTideTopology({ rolesManifest: declared, fleetManifest });
    console.log(`[R2S6a:${label}] ok=${rd.ok} codes=${JSON.stringify(codes(rd))}`);
    for (const e of rd.errors) console.log(`[R2S6a:${label}]   ${e.code} | ${e.error}`);
    expect(rd.ok === false, `${label}: an unpinned home entry passed with no role keeping it`);
    expect(
      has(rd, "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", "blueprint-author", "unpinned"),
      `${label}: no server-layer FORBIDDEN naming the unpinned home entry`,
    );
    out.push(...rd.errors.map((e) => `a:${label}: ${e.code} | ${e.error}`));

    // (b) The same unpinned entry with a widened narrowing: the write face and
    //     a neutral memory leaf really materialize. Each non-unique leaf is its
    //     own violation — a `blueprint_`-prefix-only scan would miss memory_query.
    const widened = clone(rolesManifest);
    mutate(homeOf(widened));
    const widenedProposer = widened.agents.find((a) => a.id === "tide-proposer");
    widenedProposer.resources.mcpTools[TIDE_BLUEPRINT_SERVER] = [
      "blueprint_drafts_list",
      "blueprint_save",
      "memory_query",
    ];
    const delivered = effectiveMcpTools(widened, widenedProposer);
    console.log(`[R2S6b:${label}] proposer effective = ${JSON.stringify(delivered[TIDE_BLUEPRINT_SERVER])}`);
    expect(
      JSON.stringify(delivered[TIDE_BLUEPRINT_SERVER]) === JSON.stringify(["blueprint_drafts_list", "blueprint_save", "memory_query"]),
      `${label}: runtime check — the unpinned entry must really hand over every narrowed leaf`,
    );
    const rw = validateTideTopology({ rolesManifest: widened, fleetManifest });
    console.log(`[R2S6b:${label}] ok=${rw.ok} codes=${JSON.stringify(codes(rw))}`);
    for (const e of rw.errors) console.log(`[R2S6b:${label}]   ${e.code} | ${e.error}`);
    expect(rw.ok === false, `${label}: a widened narrowing on an unpinned home entry passed`);
    expect(
      has(rw, "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", "tide-proposer", "blueprint_save"),
      `${label}: the write leaf was not booked FORBIDDEN`,
    );
    // Self-check that the write leaf is really reachable through THIS face:
    // remove the unpinned-entry row and the write leaf is still booked by the
    // role-layer comparison. The neutral leaf is what the role layer used to
    // miss when it scanned only `blueprint_`; if that branch is dead, this
    // assertion is the one that reds.
    const roleOnly = clone(widened);
    const roleProposer = roleOnly.agents.find((a) => a.id === "tide-proposer");
    roleProposer.resources.mcpTools[TIDE_BLUEPRINT_SERVER] = ["blueprint_drafts_list", "memory_query"];
    const rr = validateTideTopology({ rolesManifest: roleOnly, fleetManifest });
    expect(
      has(rr, "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", "tide-proposer", "memory_query"),
      `${label}: the neutral leaf is not judged at the role layer on an unpinned entry — the 'exactly one leaf' rule reads prefix-only`,
    );
    expect(
      has(rw, "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", "tide-proposer", "memory_query"),
      `${label}: the neutral leaf was not booked FORBIDDEN`,
    );
    out.push(...rw.errors.map((e) => `b:${label}: ${e.code} | ${e.error}`));

    // (c) SHADOWED unpinned entry: the clean entry wins the runtime fold, so
    //     nothing materializes — but the pack still declares the whole face,
    //     and R2 judges the server list itself.
    const shadowed = clone(rolesManifest);
    shadowed.mcpServers = [{ ...homeOf(shadowed) }, ...shadowed.mcpServers];
    mutate(shadowed.mcpServers[0]);
    const shadowProposer = shadowed.agents.find((a) => a.id === "tide-proposer");
    console.log(`[R2S6c:${label}] proposer effective = ${JSON.stringify(effectiveMcpTools(shadowed, shadowProposer)[TIDE_BLUEPRINT_SERVER])}`);
    expect(
      JSON.stringify(effectiveMcpTools(shadowed, shadowProposer)[TIDE_BLUEPRINT_SERVER]) === JSON.stringify(["blueprint_drafts_list"]),
      `${label}: the shadowed unpinned entry must not win the runtime fold`,
    );
    const rs = validateTideTopology({ rolesManifest: shadowed, fleetManifest });
    console.log(`[R2S6c:${label}] ok=${rs.ok} codes=${JSON.stringify(codes(rs))}`);
    for (const e of rs.errors) console.log(`[R2S6c:${label}]   ${e.code} | ${e.error}`);
    expect(rs.ok === false, `${label}: a shadowed unpinned home entry passed`);
    expect(
      has(rs, "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", "blueprint-author", "unpinned"),
      `${label}: no server-layer FORBIDDEN naming the shadowed unpinned entry`,
    );
    out.push(...rs.errors.map((e) => `c:${label}: ${e.code} | ${e.error}`));
  }

  // Green half: the live home entry names exactly the one leaf.
  const live = validateTideTopology({ rolesManifest, fleetManifest });
  expect(
    live.errors.filter((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /unpinned/.test(e.error)).length === 0,
    "the unpinned-home rule fires on the untouched live pack",
  );
  return out;
});

// ── RECON S1: 工具面不超范围（内置 + mcp） ────────────────────────────────
// The starter-registry clause is its own block: it is a distinct Scenario in
// the delta, so deleting this block must red coverage rather than let RECON1
// keep claiming it. Reads the tracked `market-starters.json` inside this repo.
scenario("RECON1d", "平台 starter 注册表里的 Browser 类 server 一律命中", () => {
  const { rolesManifest, fleetManifest } = load();
  const starters = JSON.parse(fs.readFileSync(path.join(REPO, "market-starters.json"), "utf8"));
  const browserStarters = (starters?.mcpServers ?? []).filter((m) => m?.category === "Browser");
  expect(browserStarters.length > 0, "market-starters.json names no Browser-category server — the registry anchor is vacuous");
  const unmatched = browserStarters.filter((m) => !proposerForbiddenServer(m.name) && !proposerForbiddenTool(m.name));
  console.log(
    `[RECON1d] registry Browser starters = ${JSON.stringify(browserStarters.map((m) => m.name))}, unmatched = ${JSON.stringify(unmatched.map((m) => m.name))} (want [])`,
  );
  expect(unmatched.length === 0, `registry Browser starter(s) not booked by the browser ban: ${JSON.stringify(unmatched.map((m) => m.name))}`);

  // Red-once control on the registry-named family itself: a proposer that
  // agrees on every surface still reds, and the tool really materializes.
  const registryName = browserStarters[0].name;
  const registryPlanted = clone(rolesManifest);
  registryPlanted.mcpServers.push({ registryName, allowTools: ["snapshot"] });
  const registryProposer = registryPlanted.agents.find((a) => a.id === "tide-proposer");
  registryProposer.resources.mcpServers = [...registryProposer.resources.mcpServers, registryName];
  registryProposer.resources.mcpTools[registryName] = ["snapshot"];
  const registryTools = {
    ...TIDE_ROLE_TOOLS,
    "tide-proposer": [...TIDE_ROLE_TOOLS["tide-proposer"], "snapshot"],
  };
  const registryRes = validateTideTopology({ rolesManifest: registryPlanted, fleetManifest, roleTools: registryTools });
  console.log(
    `[RECON1d] registry starter '${registryName}' four-book: effective=${JSON.stringify(effectiveMcpTools(registryPlanted, registryProposer)[registryName])} ok=${registryRes.ok} codes=${JSON.stringify(codes(registryRes))} (want false)`,
  );
  expect(
    JSON.stringify(effectiveMcpTools(registryPlanted, registryProposer)[registryName]) === JSON.stringify(["snapshot"]),
    "the registry-named browser starter did not materialize — the judge below would pin nothing",
  );
  expect(
    has(registryRes, "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", "tide-proposer", registryName),
    `the browser ban did not fire on the registry Browser starter '${registryName}'`,
  );
});

// ── RECON S1: 声明面单独命中的浏览器族 server（死通道也要点名） ─────────────
// Its own block on purpose: the "工具面不超范围" Scenario now says the
// DECLARATION face is judged on its own, so deleting this judge must red the
// coverage gate rather than let RECON1 (which judges the delivered face) keep
// claiming the clause.
scenario("RECON1f", "工具面不超范围", () => {
  const { rolesManifest, fleetManifest } = load();
  const declared = clone(rolesManifest);
  declared.mcpServers.push({ registryName: "playwright-mcp", allowTools: ["snapshot"] });
  const proposer = declared.agents.find((a) => a.id === "tide-proposer");
  // Named in the narrowing, NOT kept in resources.mcpServers.
  proposer.resources.mcpTools["playwright-mcp"] = ["snapshot"];
  const delivered = effectiveMcpTools(declared, proposer)["playwright-mcp"] ?? null;
  console.log(`[RECON1f] declaration-only browser server: delivered=${JSON.stringify(delivered)} (want null)`);
  expect(delivered === null, "the declaration-only shape delivered a tool — this is not the face under test");
  const res = validateTideTopology({ rolesManifest: declared, fleetManifest });
  console.log(`[RECON1f] ok=${res.ok} codes=${JSON.stringify(codes(res))} (want false)`);
  expect(res.ok === false, "a browser server named only by the declaration read green");
  expect(
    has(res, "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", "pack declaration server", "playwright-mcp", "(playwright)"),
    `the declaration face did not book the browser server: ${JSON.stringify(res.errors)}`,
  );
  expect(
    !res.errors.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /delivered face server/.test(e.error)),
    "nothing is delivered, so no delivered-face row may be invented",
  );
  const live = validateTideTopology({ rolesManifest, fleetManifest });
  expect(
    live.errors.filter((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN").length === 0,
    "the declaration-face browser ban fires on the untouched live pack",
  );
  return { delivered, codes: codes(res) };
});

// ── RECON S1: 内置工具面不可解析 ────────────────────────────────────────────
// The built-in half of the face is read through a MATERIALIZER (`toolFaceRules`),
// which throws on an unknown name by design. A validator must return a verdict:
// a thrown error books nothing, and callers that catch per pack record "could
// not judge" instead of red.
scenario("RECON1e", "内置工具面不可解析时判红，不得抛异常", () => {
  const { rolesManifest, fleetManifest } = load();
  const live = validateTideTopology({ rolesManifest, fleetManifest });
  expect(live.ok === true, `live pack must stay green: ${JSON.stringify(codes(live))}`);
  expect(
    !live.errors.some((e) => e.code === "TIDE_ROLE_TOOL_FACE_UNKNOWN"),
    "the unreadable-built-in-face row fires on the untouched live pack",
  );
  const out = [];
  for (const face of ["web-browser", "playwright"]) {
    const m = clone(rolesManifest);
    m.agents.find((a) => a.id === "tide-proposer").resources.toolFace = face;
    let res = null;
    let threw = null;
    try {
      res = validateTideTopology({ rolesManifest: m, fleetManifest });
    } catch (err) {
      threw = err;
    }
    expect(threw === null, `validator threw on toolFace '${face}': ${threw?.code ?? threw?.message}`);
    expect(res.ok === false, `toolFace '${face}' read green`);
    expect(
      has(res, "TIDE_ROLE_TOOL_FACE_UNKNOWN", "tide-proposer", `'${face}'`),
      `no TIDE_ROLE_TOOL_FACE_UNKNOWN naming '${face}': ${JSON.stringify(codes(res))}`,
    );
    expect(
      !res.errors.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN"),
      `toolFace '${face}' dragged the untouched MCP face red: ${JSON.stringify(res.errors)}`,
    );
    out.push({ face, ok: res.ok, codes: codes(res) });
  }
  // The TYPE half: a declared face that is not a string used to be read as "no
  // face declared", so the whole verdict came back clean — measured 2026-12-24 on
  // the clean pack export, `resources.toolFace = 42` → `ok=true codes=[]`. The
  // Scenario bans every value outside the six faces, not only the string ones.
  for (const [face, token] of [
    [42, "42"],
    [{ name: "docs" }, '{"name":"docs"}'],
    [["docs"], '["docs"]'],
    ["", "''"],
  ]) {
    const m = clone(rolesManifest);
    m.agents.find((a) => a.id === "tide-proposer").resources.toolFace = face;
    let res = null;
    let threw = null;
    try {
      res = validateTideTopology({ rolesManifest: m, fleetManifest });
    } catch (err) {
      threw = err;
    }
    expect(threw === null, `validator threw on non-string toolFace ${JSON.stringify(face)}: ${threw?.message}`);
    expect(res.ok === false, `non-string toolFace ${JSON.stringify(face)} read green`);
    expect(
      has(res, "TIDE_ROLE_TOOL_FACE_UNKNOWN", "tide-proposer", token),
      `no TIDE_ROLE_TOOL_FACE_UNKNOWN naming ${token}: ${JSON.stringify(codes(res))}`,
    );
    out.push({ face: JSON.stringify(face), ok: res.ok, codes: codes(res) });
  }
  // Negative control: NOT declaring a face is a different axis, so it must stay
  // clean — otherwise the guard reds every role that simply has none.
  const absent = clone(rolesManifest);
  delete absent.agents.find((a) => a.id === "tide-proposer").resources.toolFace;
  const absentRes = validateTideTopology({ rolesManifest: absent, fleetManifest });
  expect(
    !absentRes.errors.some((e) => e.code === "TIDE_ROLE_TOOL_FACE_UNKNOWN"),
    `an absent built-in face must not be booked: ${JSON.stringify(codes(absentRes))}`,
  );
  // The Scenario's third clause — the unreadable face must not swallow the rest
  // of the SAME verdict. Measured 2026-12-24: a `return rows` right after that
  // row left every judge green, because no case carried both shapes in one
  // verdict. This shape does: unreadable face + declaration-only browser server.
  const combined = clone(rolesManifest);
  combined.agents.find((a) => a.id === "tide-proposer").resources.toolFace = 42;
  combined.mcpServers.push({ registryName: "playwright-mcp", allowTools: ["snapshot"] });
  combined.agents.find((a) => a.id === "tide-proposer").resources.mcpTools["playwright-mcp"] = ["snapshot"];
  const combinedRes = validateTideTopology({ rolesManifest: combined, fleetManifest });
  expect(
    has(combinedRes, "TIDE_ROLE_TOOL_FACE_UNKNOWN", "tide-proposer", "42"),
    `combined verdict lost the unreadable-face row: ${JSON.stringify(codes(combinedRes))}`,
  );
  expect(
    combinedRes.ok === false &&
      combinedRes.errors.some(
        (e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /pack declaration server/.test(e.error) && /playwright-mcp/.test(e.error),
      ),
    `the unreadable face swallowed the browser row from the same verdict: ${JSON.stringify(codes(combinedRes))}`,
  );
  console.log(
    `[RECON1e] combined unreadable face + declaration-only browser server: ok=${combinedRes.ok} codes=${JSON.stringify(codes(combinedRes))} (want both rows)`,
  );
  console.log(`[RECON1e] ${JSON.stringify(out)} (want ok=false each)`);
  console.log(`[RECON1e] absent face stays clean: ok=${absentRes.ok} codes=${JSON.stringify(codes(absentRes))}`);
  return out;
});

scenario("RECON1", "工具面不超范围", () => {
  const { rolesManifest, fleetManifest } = load();
  const proposer = rolesManifest.agents.find((a) => a.id === "tide-proposer");
  expect(proposer, "pack declares no tide-proposer — the face has no holder");
  const effective = effectiveMcpTools(rolesManifest, proposer);
  const packDeclared = Object.values(proposer.resources.mcpTools).flat();
  const delivered = Object.values(effective).flat();
  const builtin = toolFaceRules(proposer.resources.toolFace);
  const faces = [
    ["duty face", TIDE_ROLE_TOOLS["tide-proposer"]],
    ["pack declaration", packDeclared],
    ["delivered face", delivered],
    ["built-in allow rules", builtin.allow],
  ];
  for (const [face, tools] of faces) {
    const hits = tools.filter((tool) => proposerForbiddenTool(tool));
    console.log(`[RECON1] ${face}: browser-class hits = ${JSON.stringify(hits)} (want [])`);
    expect(hits.length === 0, `${face} carries a browser-class tool: ${JSON.stringify(hits)}`);
  }
  // A browser-family SERVER with a neutral leaf is the same post-level ban.
  // Judge the two faces that can name a server; a leaf-prefix-only scan would
  // read green on `playwright-mcp` / `snapshot`.
  for (const [face, servers] of [
    ["pack declaration server", Object.keys(proposer.resources.mcpTools)],
    ["delivered face server", Object.keys(effective)],
  ]) {
    const hits = servers.filter((server) => proposerForbiddenServer(server));
    console.log(`[RECON1] ${face}: browser-class hits = ${JSON.stringify(hits)} (want [])`);
    expect(hits.length === 0, `${face} carries a browser-class server: ${JSON.stringify(hits)}`);
  }
  console.log(`[RECON1] proposer toolFace = ${JSON.stringify(proposer.resources.toolFace)} (built-in allow=${JSON.stringify(builtin.allow)})`);
  console.log(`[RECON1] forbidden prefixes = ${JSON.stringify(TIDE_PROPOSER_FORBIDDEN_PREFIXES)}`);

  // Self-check (a): a browser tool in the injected duty table only. Nothing
  // materializes, so every pre-existing check was satisfied — this half used
  // to be unjudged and is the one the post-level ban must catch.
  const tableOnly = {
    ...TIDE_ROLE_TOOLS,
    "tide-proposer": [...TIDE_ROLE_TOOLS["tide-proposer"], "playwright_navigate"],
  };
  const tableRes = validateTideTopology({ rolesManifest, fleetManifest, roleTools: tableOnly });
  console.log(`[RECON1] self-check (a) table-only browser tool: ok=${tableRes.ok} codes=${JSON.stringify(codes(tableRes))} (want false)`);
  expect(
    has(tableRes, "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", "tide-proposer", "playwright_navigate"),
    "the browser ban did not fire on a table-only browser tool",
  );

  // Self-check (b): pack server + allowlist + role mcpTools + injected table
  // all agree on a browser tool — still red.
  const planted = clone(rolesManifest);
  planted.mcpServers.push({ registryName: "playwright-mcp", allowTools: ["browser_snapshot"] });
  const plantedProposer = planted.agents.find((a) => a.id === "tide-proposer");
  plantedProposer.resources.mcpServers = [...plantedProposer.resources.mcpServers, "playwright-mcp"];
  plantedProposer.resources.mcpTools["playwright-mcp"] = ["browser_snapshot"];
  const bothBooks = {
    ...TIDE_ROLE_TOOLS,
    "tide-proposer": [...TIDE_ROLE_TOOLS["tide-proposer"], "browser_snapshot"],
  };
  const plantedRes = validateTideTopology({ rolesManifest: planted, fleetManifest, roleTools: bothBooks });
  console.log(`[RECON1] self-check (b) four surfaces agree: ok=${plantedRes.ok} codes=${JSON.stringify(codes(plantedRes))} (want false)`);
  expect(plantedRes.ok === false, "a proposer browser tool passed with all surfaces agreeing");
  expect(
    has(plantedRes, "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", "tide-proposer", "browser_snapshot"),
    "the browser ban did not fire on the delivered face",
  );
  expect(
    JSON.stringify(effectiveMcpTools(planted, plantedProposer)["playwright-mcp"]) === JSON.stringify(["browser_snapshot"]),
    "effectiveMcpTools no longer delivers the planted browser tool — probe expectation out of date",
  );

  // Green half on real data: nothing on the live proposer face is browser-class
  // and the ban does not fire on the untouched pack.
  const liveRes = validateTideTopology({ rolesManifest, fleetManifest });
  expect(
    liveRes.errors.filter((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN").length === 0,
    "the browser ban fires on the untouched live pack",
  );
  expect(
    Object.keys(proposer.resources.mcpTools).filter((s) => proposerForbiddenServer(s)).length === 0,
    "a browser-family server is on the live proposer face",
  );
  return {
    duty: TIDE_ROLE_TOOLS["tide-proposer"].filter((t) => proposerForbiddenTool(t)),
    pack: packDeclared.filter((t) => proposerForbiddenTool(t)),
    delivered: delivered.filter((t) => proposerForbiddenTool(t)),
    servers: Object.keys(effective).filter((s) => proposerForbiddenServer(s)),
  };
});

// ── RECON S1b: 浏览器族 server 配中性叶 ────────────────────────────────────
scenario("RECON1c", "浏览器族 server + 中性叶", () => {
  const { rolesManifest, fleetManifest } = load();
  // The server name is the only detectable signal: `snapshot` carries no
  // browser prefix, so a leaf-prefix-only judge reads green here.
  const neutral = clone(rolesManifest);
  neutral.mcpServers.push({ registryName: "playwright-mcp", allowTools: ["snapshot"] });
  const neutralProposer = neutral.agents.find((a) => a.id === "tide-proposer");
  neutralProposer.resources.mcpServers = [...neutralProposer.resources.mcpServers, "playwright-mcp"];
  neutralProposer.resources.mcpTools["playwright-mcp"] = ["snapshot"];
  const neutralBooks = {
    ...TIDE_ROLE_TOOLS,
    "tide-proposer": [...TIDE_ROLE_TOOLS["tide-proposer"], "snapshot"],
  };
  const neutralRes = validateTideTopology({ rolesManifest: neutral, fleetManifest, roleTools: neutralBooks });
  console.log(`[RECON1c] browser server + neutral leaf: ok=${neutralRes.ok} codes=${JSON.stringify(codes(neutralRes))} (want false)`);
  expect(neutralRes.ok === false, "a browser-family server with a neutral leaf passed");
  expect(
    has(neutralRes, "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", "tide-proposer", "playwright-mcp", "(playwright)"),
    "the browser ban did not fire on the server name",
  );
  expect(
    JSON.stringify(effectiveMcpTools(neutral, neutralProposer)["playwright-mcp"]) === JSON.stringify(["snapshot"]),
    "effectiveMcpTools no longer delivers the neutral-leaf browser tool — probe expectation out of date",
  );
  // Delivered-face-only shape: omit the whole `resources.mcpServers` list, so
  // no `mcpTools` key names the browser server. The pack default materializes
  // it whole; only the delivered-face scan can name the server there.
  const inherited = clone(rolesManifest);
  inherited.mcpServers.push({ registryName: "playwright-mcp", allowTools: ["snapshot"] });
  delete inherited.agents.find((a) => a.id === "tide-proposer").resources.mcpServers;
  const inheritedProposer = inherited.agents.find((a) => a.id === "tide-proposer");
  const inheritedRes = validateTideTopology({ rolesManifest: inherited, fleetManifest });
  console.log(`[RECON1c] omitted list, inherited browser server: ok=${inheritedRes.ok} codes=${JSON.stringify(codes(inheritedRes))} (want false)`);
  expect(
    JSON.stringify(effectiveMcpTools(inherited, inheritedProposer)["playwright-mcp"]) === JSON.stringify(["snapshot"]),
    "effectiveMcpTools no longer inherits the browser server — probe expectation out of date",
  );
  expect(
    has(inheritedRes, "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", "tide-proposer", "delivered face server", "playwright-mcp"),
    "the delivered-face half of the browser server ban did not fire",
  );
  // Omitted-narrowing shape: the keep-set still names the browser server, the
  // pack carries it, and only `resources.mcpTools` is gone. The post-level ban
  // sat behind the missing-declaration `continue` and booked REQUIRED only —
  // while `effectiveMcpTools` really delivered the neutral leaf. The scenario
  // must judge the delivered capability, not the declaration branch.
  const omitted = clone(rolesManifest);
  omitted.mcpServers.push({ registryName: "playwright-mcp", allowTools: ["snapshot"] });
  const omittedProposer = omitted.agents.find((a) => a.id === "tide-proposer");
  omittedProposer.resources.mcpServers = [...omittedProposer.resources.mcpServers, "playwright-mcp"];
  delete omittedProposer.resources.mcpTools;
  const omittedTools = {
    ...TIDE_ROLE_TOOLS,
    "tide-proposer": [...TIDE_ROLE_TOOLS["tide-proposer"], "snapshot"],
  };
  const omittedRes = validateTideTopology({ rolesManifest: omitted, fleetManifest, roleTools: omittedTools });
  console.log(`[RECON1c] omitted narrowing, kept browser server: ok=${omittedRes.ok} codes=${JSON.stringify(codes(omittedRes))} (want false)`);
  expect(
    JSON.stringify(effectiveMcpTools(omitted, omittedProposer)["playwright-mcp"]) === JSON.stringify(["snapshot"]),
    "effectiveMcpTools no longer delivers the browser server with an omitted narrowing — probe expectation out of date",
  );
  expect(
    has(omittedRes, "TIDE_ROLE_MCP_TOOLS_FORBIDDEN", "tide-proposer", "playwright-mcp", "(playwright)"),
    "the browser server ban did not fire when mcpTools was omitted",
  );
  // Green half: no browser-family server on the live proposer face.
  const live = validateTideTopology({ rolesManifest, fleetManifest });
  expect(
    live.errors.filter((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN").length === 0,
    "the browser server ban fires on the untouched live pack",
  );
  return { live: Object.keys(neutralProposer.resources.mcpTools).filter((s) => proposerForbiddenServer(s)) };
});

// ── RECON S2: 蓝图只读叶是唯一授权，写面仍关闭 ────────────────────────────
scenario("RECON2", "蓝图只读叶是唯一授权，写面仍关闭", () => {
  const { rolesManifest } = load();
  const proposer = rolesManifest.agents.find((a) => a.id === "tide-proposer");
  const dutyBlueprint = TIDE_ROLE_TOOLS["tide-proposer"].filter((t) => String(t).startsWith("blueprint_"));
  const packBlueprint = proposer.resources.mcpTools[TIDE_BLUEPRINT_SERVER];
  console.log(`[RECON2] duty blueprint = ${JSON.stringify(dutyBlueprint)} pack blueprint = ${JSON.stringify(packBlueprint)}`);
  expect(
    JSON.stringify(dutyBlueprint) === JSON.stringify(["blueprint_drafts_list"]),
    `duty face blueprint set is not exactly the read leaf: ${JSON.stringify(dutyBlueprint)}`,
  );
  expect(
    JSON.stringify(packBlueprint) === JSON.stringify(["blueprint_drafts_list"]),
    `pack mcpTools['${TIDE_BLUEPRINT_SERVER}'] is not exactly the read leaf: ${JSON.stringify(packBlueprint)}`,
  );
  const serialized = JSON.stringify(effectiveMcpTools(rolesManifest, proposer));
  for (const banned of ["blueprint_save", "blueprint_validate"]) {
    expect(!serialized.includes(banned), `serialized effective face carries ${banned}: ${serialized}`);
  }
  return { dutyBlueprint, packBlueprint };
});

console.log("");
const skipped = results.filter((r) => r.status === "skip");
const ran = results.filter((r) => r.status !== "skip");
const failed = ran.filter((r) => r.status !== "pass");
const passed = results.filter((r) => r.status === "pass");
for (const r of results) {
  const tag = r.status === "pass" ? "PASS" : r.status === "skip" ? "SKIP" : "FAIL";
  console.log(`${tag}  ${r.id}  ${r.title}`);
  if (r.status !== "pass") console.log(`      ${r.detail}`);
}
console.log("");
console.log(`scenarios=${results.length} pass=${passed.length} fail=${failed.length} skip=${skipped.length}`);

// Coverage is judged separately from the scenarios themselves: a missing block
// is not a red Scenario, it is an absent one, and `fail=0` would read as green.
// Expected titles are parsed from the spec deltas at run time (never a
// hand-copied id list), so a Scenario added to a delta without a judge reds.
const SPEC_DELTAS = Object.freeze({
  "blueprint-authoring-skills": path.join(HERE, "..", "specs", "blueprint-authoring-skills", "spec.md"),
  "tide-proposer-recon": path.join(HERE, "..", "specs", "tide-proposer-recon", "spec.md"),
});
const COVERS = Object.freeze({
  "blueprint-authoring-skills": Object.freeze({
    R1S1: ["只读叶在案、写面零命中"],
    R1S2: ["蓝图面只开给提案岗"],
    R1S3: ["省略 server 清单不得按整包默认放行"],
    R1S3b: ["省略 mcpTools 收窄同样按生效面判红"],
    R1S4: ["mcpTools 对象里缺单个 server 键同样按生效面判红"],
    R1S5: ["收窄数组里出现非工具名时按形状判红，不得抛出"],
    R2S1: ["pack 先扩、topology 未跟上判红"],
    R2S2: ["topology 先授、pack 未声明判红"],
    R2S3: ["server 清单与 mcpTools 同面，两个单边各自判红"],
    R2S4: ["缺整张清单按整包放行同样判红"],
    R2S5: ["蓝图叶挂错 server 判红（含重复声明与 allowlist 停放）"],
    R2S6: ["home server 未 pin（整面声明）同样判红"],
    R3S1: ["第二 server 的叶不被记忆义务误判"],
    R3S2: ["记忆 server 掉工具仍判红"],
  }),
  "tide-proposer-recon": Object.freeze({
    RECON1: ["工具面不超范围"],
    RECON1d: ["平台 starter 注册表里的 Browser 类 server 一律命中"],
    RECON1b: ["搜索族四账一致判红且四面各自可达"],
    RECON1c: ["浏览器族 server + 中性叶"],
    RECON1e: ["内置工具面不可解析时判红，不得抛异常"],
    RECON1f: ["工具面不超范围"],
    RECON2: ["蓝图只读叶是唯一授权，写面仍关闭"],
  }),
});
const ALL_COVERS = Object.freeze(Object.assign({}, ...Object.values(COVERS)));
const specScenarioTitles = (file) => {
  if (!fs.existsSync(file)) return null;
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.startsWith("#### Scenario:"))
    .map((line) => line.slice("#### Scenario:".length).trim());
};

// "claimed" is judged over blocks that EXECUTED (pass or fail): a skipped
// block's COVERS entry is static metadata, not a claim this run made — the
// shape it would have judged never materialized. `allIds` is used only to
// catch a COVERS id that names no block at all, which is anchor drift.
const allIds = results.map((r) => r.id);
const allSet = new Set(allIds);
const ranIds = ran.map((r) => r.id);
// Two classifications, kept apart on purpose (round 75):
//   anchor = the probe cannot tie its own claim set to the deltas it reads.
//            Shape-independent: judgeable with or without a fleet-packs checkout.
//   gap    = a delta Scenario / COVERS id has no counterpart among the blocks
//            that RAN. Only judgeable when nothing was skipped — with skips
//            every delta Scenario looks gapful, which is not a defect.
const anchorProblems = [];
const gapProblems = [];
const summary = [];
const unclaimedIds = ranIds.filter((id) => !ALL_COVERS[id]);
if (unclaimedIds.length) anchorProblems.push(`unclaimed=[${unclaimedIds.join(", ")}] — a block ran without claiming any Scenario`);
for (const [delta, coversById] of Object.entries(COVERS)) {
  const specTitles = specScenarioTitles(SPEC_DELTAS[delta]);
  const specTitleList = specTitles ?? [];
  const claimedTitles = new Set();
  const orphanClaims = [];
  for (const id of ranIds) {
    for (const title of coversById[id] ?? []) {
      claimedTitles.add(title);
      if (!specTitleList.includes(title)) orphanClaims.push(`${id}→${title}`);
    }
  }
  const missingTitles = specTitleList.filter((title) => !claimedTitles.has(title));
  const unlinkedIds = Object.keys(coversById).filter((id) => !allSet.has(id));
  const covered = specTitleList.filter((title) => claimedTitles.has(title)).length;
  if (specTitles === null) anchorProblems.push(`${delta}: spec delta unreadable (${SPEC_DELTAS[delta]}) — nothing anchors the Scenario set`);
  else if (specTitleList.length === 0) anchorProblems.push(`${delta}: spec delta names no Scenario — coverage would be vacuous`);
  if (orphanClaims.length) anchorProblems.push(`${delta}: orphan=[${orphanClaims.join(", ")}]`);
  if (unlinkedIds.length) anchorProblems.push(`${delta}: unlinked=[${unlinkedIds.join(", ")}] — COVERS names an id no block declares`);
  if (!skipped.length) {
    if (missingTitles.length) gapProblems.push(`${delta}: missing=[${missingTitles.join(", ")}]`);
    if (unlinkedIds.length) gapProblems.push(`${delta}: unlinked=[${unlinkedIds.join(", ")}]`);
  }
  summary.push(`${delta}=${covered}/${specTitleList.length} covered`);
}

// Four states, so a reader can tell "judged and red" from "not judged here":
//   0 = judged, every Scenario passed, deltas fully anchored
//   1 = a block ran and judged something red
//   2 = nothing judged (no fleet-packs checkout); skips are named above
//   3 = the probe cannot anchor its own claims (delta unreadable/gap/orphan)
const STATE = Object.freeze({ GREEN: 0, RED: 1, NOT_JUDGED: 2, ANCHOR_BROKEN: 3 });
let state = STATE.GREEN;
if (failed.length) state = STATE.RED;
else if (anchorProblems.length || gapProblems.length) state = STATE.ANCHOR_BROKEN;
else if (skipped.length) state = STATE.NOT_JUDGED;

console.log(`spec deltas: ${summary.join(", ")}`);
if (state === STATE.GREEN) {
  console.log("coverage=OK — every Scenario in both spec deltas is judged by a block that ran and passed");
} else if (state === STATE.NOT_JUDGED) {
  console.log(
    `coverage=NOT-JUDGED — ${skipped.length}/${results.length} blocks need a fleet-packs checkout, so ${summary.join(", ")} is not a claim made here`,
  );
} else if (state === STATE.ANCHOR_BROKEN) {
  console.log(`state=ANCHOR-BROKEN ${[...anchorProblems, ...gapProblems].join(" ")}`);
} else {
  console.log(`state=RED failed=[${failed.map((r) => r.id).join(", ")}]`);
}
const STATE_NAME = ["GREEN", "RED", "NOT_JUDGED", "ANCHOR_BROKEN"][state];
console.log(`probe-exit=${state} (${STATE_NAME})`);
process.exit(state);
