import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  TIDE_PACK_DIRS,
  TIDE_PERMISSION_ROLES,
  TIDE_RUNTIME_PRESETS,
  TIDE_ROLE_TOOLS,
  readTidePackInputs,
  tidePackPaths,
  validateTideTopology,
} from "./tide-topology.js";
import { TOOL_FACE_NAMES, toolFaceRules } from "../agent-runner/harness/acp-config-dir.js";
import { effectiveMcpTools } from "../lib/pack-manifest.js";

// workspace-only: reads the sibling ../fleet-packs tree, which exists only in
// the workspace checkout, not in the public CI tree — skipped there, run here.
// FP_PACKS_ROOT points at a fleet-packs root when several worktrees coexist
// (`~/finddata/fleet-packs` is shared; a tide branch may live in another clone).
const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PACKS_ROOT = process.env.FP_PACKS_ROOT || path.join(REPO, "..", "fleet-packs");
const PACKS = path.join(PACKS_ROOT, "tide");
const ROLES = path.join(PACKS, "tide-coding-roles", "manifest.json");
const FLEET = path.join(PACKS, "tide-coding-fleet", "manifest.json");

function load() {
  return {
    rolesManifest: JSON.parse(fs.readFileSync(ROLES, "utf8")),
    fleetManifest: JSON.parse(fs.readFileSync(FLEET, "utf8")),
  };
}
const clone = (x) => JSON.parse(JSON.stringify(x));
const codes = (r) => r.errors.map((e) => e.code);

test("real tide packs validate: 6 roles, 3 runtime presets, supervisor, 0 handoffs", () => {
  const { rolesManifest, fleetManifest } = load();
  const res = validateTideTopology({ rolesManifest, fleetManifest });
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.equal(TIDE_PERMISSION_ROLES.length, 6);
  assert.equal(Object.keys(TIDE_RUNTIME_PRESETS).length, 3);
  assert.deepEqual(TIDE_RUNTIME_PRESETS.worker, ["tide-implementer"]);
  assert.equal(fleetManifest.fleet.orchestration.mode, "supervisor");
  assert.equal((fleetManifest.fleet.orchestration.edges ?? []).filter((e) => e.kind === "handoff").length, 0);
  for (const a of rolesManifest.agents) {
    assert.ok(a.resources.skills.includes("tide-openspec-workflow"), a.id);
    assert.ok(a.resources.mcpTools["fd-memory"].length > 0, a.id);
  }
  assert.deepEqual(rolesManifest.agents.find((a) => a.id === "tide-implementer").serving, {
    protocol: "a2a",
    harness: "claude-code",
  });
});

test("red: re-adding one handoff edge is rejected", () => {
  const { rolesManifest, fleetManifest } = load();
  const f = clone(fleetManifest);
  f.fleet.orchestration.edges = [{ from: "tide-dispatch", to: "tide-proposer", kind: "handoff" }];
  const res = validateTideTopology({ rolesManifest, fleetManifest: f });
  assert.equal(res.ok, false);
  assert.ok(codes(res).includes("TIDE_FLEET_HANDOFF_FORBIDDEN"), JSON.stringify(res.errors));
});

test("red: dropping the workflow skill from a role is rejected", () => {
  const { rolesManifest, fleetManifest } = load();
  const r = clone(rolesManifest);
  r.agents.find((a) => a.id === "tide-reviewer").resources.skills = [];
  const res = validateTideTopology({ rolesManifest: r, fleetManifest });
  assert.equal(res.ok, false);
  assert.ok(codes(res).includes("TIDE_ROLE_SKILL_MISSING"));
});

test("red: widening a tool outside the pack allowlist is rejected", () => {
  const { rolesManifest, fleetManifest } = load();
  const r = clone(rolesManifest);
  r.agents.find((a) => a.id === "tide-verifier").resources.mcpTools["fd-memory"].push("memory_handoff_begin");
  const res = validateTideTopology({ rolesManifest: r, fleetManifest });
  assert.equal(res.ok, false);
  assert.ok(codes(res).includes("TIDE_ROLE_MCP_TOOLS_WIDEN"));
});

test("red: pipeline mode and undeclared harness are rejected", () => {
  const { rolesManifest, fleetManifest } = load();
  const f = clone(fleetManifest);
  f.fleet.orchestration.mode = "pipeline";
  const r = clone(rolesManifest);
  r.agents.find((a) => a.id === "tide-implementer").serving.harness = "codex";
  const res = validateTideTopology({ rolesManifest: r, fleetManifest: f });
  assert.equal(res.ok, false);
  assert.ok(codes(res).includes("TIDE_FLEET_MODE"));
  assert.ok(codes(res).includes("TIDE_HARNESS_NOT_DECLARED"));
});

test("flotilla harness shapes are accepted at the DECLARATION gate; execute gate stays honest", () => {
  const { rolesManifest, fleetManifest } = load();
  for (const shape of ["flotilla", "flotilla:doubao", "flotilla:deepseek-harness", "flotilla:claude-code"]) {
    const r = clone(rolesManifest);
    r.agents.find((a) => a.id === "tide-implementer").serving.harness = shape;
    const res = validateTideTopology({ rolesManifest: r, fleetManifest });
    // Not-declared must NOT fire for any of these shapes.
    assert.ok(!codes(res).includes("TIDE_HARNESS_NOT_DECLARED"), `${shape}: ${JSON.stringify(res.errors)}`);
    // The record lookup keys on the flotilla record; its verified.execute is
    // null until the real-machine gun — the fail is the honest execute gate.
    if (!res.ok) {
      assert.ok(codes(res).includes("TIDE_HARNESS_NOT_VERIFIED"), `${shape}: only the execute gate may fire, got ${JSON.stringify(res.errors)}`);
    }
  }
});

test("red: an undeclared flotilla profile is rejected", () => {
  const { rolesManifest, fleetManifest } = load();
  const r = clone(rolesManifest);
  r.agents.find((a) => a.id === "tide-implementer").serving.harness = "flotilla:nonexistent-profile";
  const res = validateTideTopology({ rolesManifest: r, fleetManifest });
  assert.equal(res.ok, false);
  assert.ok(codes(res).includes("TIDE_HARNESS_NOT_DECLARED"), JSON.stringify(res.errors));
});

test("red: a role mapped into two runtime presets breaks the collapse", () => {
  const { rolesManifest, fleetManifest } = load();
  const presets = clone(TIDE_RUNTIME_PRESETS);
  presets.gate.push("tide-implementer");
  const res = validateTideTopology({ rolesManifest, fleetManifest, runtimePresets: presets });
  assert.equal(res.ok, false);
  assert.ok(codes(res).includes("TIDE_RUNTIME_PRESETS"));
});

// ── thin reader (build-tide-pack-from-topology) ─────────────────────────────

test("tidePackPaths: default layout is <packsRoot>/tide/<pack>/manifest.json", () => {
  const paths = tidePackPaths({ packsRoot: "/x/fleet-packs" });
  assert.equal(paths.roles, path.join("/x/fleet-packs", "tide", TIDE_PACK_DIRS.roles, "manifest.json"));
  assert.equal(paths.fleet, path.join("/x/fleet-packs", "tide", TIDE_PACK_DIRS.fleet, "manifest.json"));
  // a checkout whose packs sit at the root (no tide/ level) is layout too, not a special case
  assert.equal(tidePackPaths({ packsRoot: "/x", tideDir: "" }).roles, path.join("/x", "tide-coding-roles", "manifest.json"));
  assert.throws(() => tidePackPaths({}), /packsRoot is required/);
});

test("readTidePackInputs: explicit paths win, reading is injected (no disk)", () => {
  const seen = [];
  const res = readTidePackInputs({
    rolesPath: "/stage/tide/tide-coding-roles/manifest.json",
    fleetPath: "/stage/tide/tide-coding-fleet/template.json",
    readJson: (p) => {
      seen.push(p);
      return { from: p };
    },
  });
  assert.deepEqual(seen, [
    "/stage/tide/tide-coding-roles/manifest.json",
    "/stage/tide/tide-coding-fleet/template.json",
  ]);
  assert.deepEqual(res.rolesManifest, { from: "/stage/tide/tide-coding-roles/manifest.json" });
  assert.deepEqual(res.fleetManifest, { from: "/stage/tide/tide-coding-fleet/template.json" });
  // half a pair is a caller bug: refuse instead of reading one and guessing the other
  assert.throws(() => readTidePackInputs({ rolesPath: "/only/roles.json" }), /both rolesPath and fleetPath/);
});

test("readTidePackInputs: the repo packs it reads are the ones the validator judges", () => {
  const res = readTidePackInputs({ packsRoot: PACKS_ROOT });
  assert.deepEqual(res.paths, { roles: ROLES, fleet: FLEET });
  assert.deepEqual(res.rolesManifest, JSON.parse(fs.readFileSync(ROLES, "utf8")));
  assert.deepEqual(res.fleetManifest, JSON.parse(fs.readFileSync(FLEET, "utf8")));
  assert.deepEqual(
    validateTideTopology(res),
    validateTideTopology({ rolesManifest: res.rolesManifest, fleetManifest: res.fleetManifest }),
  );
});

// ── per-role tool face (tide-v2-task-lease-acp-workers 5.5 / 5.6) ───────────
//
// 5.1/5.5/5.6 ask the PACK to declare the duty matrix, not the platform to
// guess it: `resources.toolFace` per permission label (design D10), narrowed
// `resources.mcpTools`, and a built-in face that materializes the documented
// deny set. The platform half landed as acp-readonly-role-tool-face
// (lib/pack-manifest.js RESOURCE_TOOL_FACES + harness/acp-config-dir.js
// TOOL_FACE_RULES); these cases pin the pack half against it.
const PACK_SKIP = fs.existsSync(ROLES) ? false : `fleet-packs checkout not found at ${PACKS_ROOT}`;
const FACE_BY_ROLE = Object.freeze({
  "tide-dispatch": "orchestrate",
  "tide-proposer": "docs",
  "tide-implementer": "code",
  "tide-reviewer": "review",
  "tide-verifier": "verify",
  "tide-steward": "merge",
});
// Who may edit the tree at all, and who may push it. The six labels must not
// collapse into one face — that is the whole point of the matrix.
const NO_EDIT_ROLES = ["tide-dispatch", "tide-reviewer", "tide-verifier", "tide-steward"];
const NO_PUSH_ROLES = ["tide-dispatch", "tide-proposer", "tide-reviewer", "tide-verifier"];

test("pack: each permission label declares the duty matrix's toolFace", { skip: PACK_SKIP }, () => {
  const roles = JSON.parse(fs.readFileSync(ROLES, "utf8"));
  for (const [id, face] of Object.entries(FACE_BY_ROLE)) {
    const agent = roles.agents.find((a) => a.id === id);
    assert.ok(agent, `pack is missing '${id}'`);
    assert.equal(agent.resources.toolFace, face, `${id} must declare resources.toolFace='${face}'`);
  }
  // The pack may only name faces the platform's closed set knows.
  const declared = roles.agents.map((a) => a.resources.toolFace);
  assert.deepEqual([...declared].sort(), [...Object.values(FACE_BY_ROLE)].sort());
  for (const face of declared) assert.ok(TOOL_FACE_NAMES.includes(face), `${face} is not a platform face`);
});

test("pack: effectiveMcpTools is the declared set — narrowing is identity", { skip: PACK_SKIP }, () => {
  const roles = JSON.parse(fs.readFileSync(ROLES, "utf8"));
  for (const agent of roles.agents) {
    const effective = effectiveMcpTools(roles, agent);
    const declared = agent.resources.mcpTools;
    assert.deepEqual(Object.keys(effective).sort(), Object.keys(declared).sort(), agent.id);
    for (const server of Object.keys(declared)) {
      assert.deepEqual([...effective[server]].sort(), [...declared[server]].sort(), `${agent.id}/${server}`);
    }
  }
  // Reviewer is the read-only memory role; nobody silently inherits write.
  const reviewer = roles.agents.find((a) => a.id === "tide-reviewer");
  assert.ok(!effectiveMcpTools(roles, reviewer)["fd-memory"].includes("memory_write_page"));
});

test("pack: the declared face materializes the documented deny set per lane", { skip: PACK_SKIP }, () => {
  const roles = JSON.parse(fs.readFileSync(ROLES, "utf8"));
  const rulesFor = (id) => toolFaceRules(roles.agents.find((a) => a.id === id).resources.toolFace);

  for (const id of NO_EDIT_ROLES) {
    const { allow, deny } = rulesFor(id);
    for (const tool of ["Edit", "Write", "NotebookEdit"]) {
      assert.ok(deny.includes(tool), `${id} must deny ${tool} (read-only / no-code lane)`);
      assert.ok(!allow.some((a) => a.startsWith(`${tool}(`) || a === tool), `${id} must not allow ${tool}`);
    }
  }
  for (const id of NO_PUSH_ROLES) {
    assert.ok(rulesFor(id).deny.includes("Bash(git push *)"), `${id} must not push`);
  }
  // Only the merge lane may push, and it still never writes the tree.
  const merge = rulesFor("tide-steward");
  assert.ok(merge.allow.includes("Bash(git push *)") && merge.allow.includes("Bash(git merge *)"));
  assert.ok(merge.deny.includes("Edit") && merge.deny.includes("Write"));
  // The proposer writes changes and nothing else.
  const docs = rulesFor("tide-proposer");
  assert.deepEqual(docs.allow, ["Edit(openspec/changes/**)"], "a proposer's only write is a change file");
  for (const dir of ["src", "paas", "agent-runner", "lib", "server"]) {
    assert.ok(docs.deny.includes(`Edit(${dir}/**)`), `proposer must not edit ${dir}/`);
  }
  // The implementer is the one complete code face — no extra denies.
  assert.deepEqual(rulesFor("tide-implementer"), { allow: [], deny: [] });
});

test("red: an unknown toolFace is refused, never silently emptied", () => {
  assert.throws(() => toolFaceRules("admin"), /unknown toolFace 'admin'/);
  assert.throws(() => toolFaceRules(""), /unknown toolFace/);
  // The six faces are one closed set on both sides of the boundary.
  assert.deepEqual([...TOOL_FACE_NAMES].sort(), ["code", "docs", "merge", "orchestrate", "review", "verify"]);
});

// ── proposer recon face (equip-tide-proposer-recon 3.1 / 3.2 / 5.2) ─────────
//
// The change gives the proposer one external read (`fetch` on eco-mcp-fetch)
// and three inline recon skills. The pair must be written in two places —
// the pack manifest (what the role asks for) and this module's duty matrix
// (what the role may ask for) — so the fixtures judge each arm separately:
// manifest without topology is RED, topology without manifest is GREEN (a
// granted leaf nobody uses is not a violation), both is GREEN.
const RECON_SKILLS = ["tide-recon-web", "tide-recon-github", "tide-blueprint-map"];

/** The matrix as it stood before the change: proposer without `fetch`. */
const roleToolsWithoutFetch = () => {
  const m = clone(TIDE_ROLE_TOOLS);
  m["tide-proposer"] = m["tide-proposer"].filter((t) => t !== "fetch");
  return m;
};

test("real packs: the proposer holds fetch and the widened pair is green", () => {
  const { rolesManifest, fleetManifest } = load();
  const res = validateTideTopology({ rolesManifest, fleetManifest });
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  const proposer = rolesManifest.agents.find((a) => a.id === "tide-proposer");
  assert.deepEqual(proposer.resources.mcpTools["eco-mcp-fetch"], ["fetch"]);
  assert.deepEqual(
    [...TIDE_ROLE_TOOLS["tide-proposer"]].sort(),
    ["fetch", "memory_query", "memory_read_page", "memory_write_page"],
  );
});

test("red: the manifest declares fetch while the topology face was not widened", () => {
  const { rolesManifest, fleetManifest } = load();
  const res = validateTideTopology({ rolesManifest, fleetManifest, roleTools: roleToolsWithoutFetch() });
  assert.equal(res.ok, false);
  assert.ok(
    res.errors.some(
      (e) => e.code === "TIDE_ROLE_MCP_TOOLS_WIDEN" && /tide-proposer/.test(e.error) && /'fetch'/.test(e.error),
    ),
    JSON.stringify(res.errors),
  );
  // The failure is the widen, not the memory duty misfiring on the fetch server.
  assert.equal(
    res.errors.filter((e) => e.code === "TIDE_ROLE_MCP_TOOLS_REQUIRED").length,
    0,
    JSON.stringify(res.errors),
  );
});

test("green: topology grants fetch but no manifest asks for it (no false positive)", () => {
  const { rolesManifest, fleetManifest } = load();
  const r = clone(rolesManifest);
  const proposer = r.agents.find((a) => a.id === "tide-proposer");
  delete proposer.resources.mcpTools["eco-mcp-fetch"];
  r.mcpServers = r.mcpServers.filter((m) => m.registryName !== "eco-mcp-fetch");
  const res = validateTideTopology({ rolesManifest: r, fleetManifest });
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  // …and the same un-used grant under the pre-change matrix is green too.
  const res2 = validateTideTopology({ rolesManifest: r, fleetManifest, roleTools: roleToolsWithoutFetch() });
  assert.equal(res2.ok, true, JSON.stringify(res2.errors));
});

test("red: fetch leaves the proposer lane only — another role may not bind it", () => {
  const { rolesManifest, fleetManifest } = load();
  const r = clone(rolesManifest);
  r.agents.find((a) => a.id === "tide-verifier").resources.mcpTools["eco-mcp-fetch"] = ["fetch"];
  const res = validateTideTopology({ rolesManifest: r, fleetManifest });
  assert.equal(res.ok, false);
  assert.ok(
    res.errors.some(
      (e) => e.code === "TIDE_ROLE_MCP_TOOLS_WIDEN" && /tide-verifier/.test(e.error) && /'fetch'/.test(e.error),
    ),
    JSON.stringify(res.errors),
  );
});

test("red: the memory duty is scoped to the memory server, never dropped", () => {
  const { rolesManifest, fleetManifest } = load();
  const r = clone(rolesManifest);
  r.agents.find((a) => a.id === "tide-reviewer").resources.mcpTools["fd-memory"] = ["memory_query"];
  const res = validateTideTopology({ rolesManifest: r, fleetManifest });
  assert.ok(
    res.errors.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_REQUIRED" && /memory_read_page/.test(e.error)),
    JSON.stringify(res.errors),
  );
  // Dropping the server outright is not a way around the duty either.
  const r2 = clone(rolesManifest);
  delete r2.agents.find((a) => a.id === "tide-steward").resources.mcpTools["fd-memory"];
  const res2 = validateTideTopology({ rolesManifest: r2, fleetManifest });
  assert.ok(
    res2.errors.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_REQUIRED" && /fd-memory/.test(e.error)),
    JSON.stringify(res2.errors),
  );
});

test("pack: the three recon skills are inlined and only the proposer binds them", { skip: PACK_SKIP }, () => {
  const roles = JSON.parse(fs.readFileSync(ROLES, "utf8"));
  for (const name of RECON_SKILLS) {
    const skill = roles.skills.find((s) => s.name === name);
    assert.ok(skill, `pack must inline '${name}'`);
    assert.match(skill.content, /^---\nname: /, `${name} must open with YAML frontmatter`);
    assert.match(skill.content, new RegExp(`name:\\s*${name}`), `${name} frontmatter must name itself`);
    assert.ok(skill.description.trim().length > 0, `${name} must carry a description`);
    assert.ok(skill.description.length <= 300, `${name} description must fit the pack cap`);
    assert.ok(skill.content.split("\n").length <= 60, `${name} must stay within 60 lines`);
  }
  const proposer = roles.agents.find((a) => a.id === "tide-proposer");
  assert.deepEqual([...proposer.resources.skills].sort(), [...RECON_SKILLS, "tide-openspec-workflow"].sort());
  for (const agent of roles.agents.filter((a) => a.id !== "tide-proposer")) {
    assert.deepEqual(agent.resources.skills, ["tide-openspec-workflow"], agent.id);
  }
});

test("pack: the proposer's tool face stays inside the boundary the change drew", { skip: PACK_SKIP }, () => {
  const roles = JSON.parse(fs.readFileSync(ROLES, "utf8"));
  const proposer = roles.agents.find((a) => a.id === "tide-proposer");
  const effective = effectiveMcpTools(roles, proposer);
  assert.deepEqual(Object.keys(effective).sort(), ["eco-mcp-fetch", "fd-memory"]);
  assert.deepEqual([...effective["eco-mcp-fetch"]], ["fetch"]);
  const flat = JSON.stringify(effective).toLowerCase();
  for (const banned of ["playwright", "browser", "ego", "blueprint_author", "blueprint_save", "blueprint_validate"]) {
    assert.ok(!flat.includes(banned), `proposer must not hold '${banned}'`);
  }
  // No other label gained a server: the recon face is the proposer's alone.
  for (const agent of roles.agents.filter((a) => a.id !== "tide-proposer")) {
    assert.deepEqual(Object.keys(agent.resources.mcpTools), ["fd-memory"], agent.id);
  }
});
