import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  TIDE_BLUEPRINT_LEAF,
  TIDE_BLUEPRINT_SERVER,
  TIDE_MEMORY_SERVER,
  TIDE_OPERATOR_PLAYBOOK,
  TIDE_OPERATOR_ROLE,
  TIDE_PACK_DIRS,
  TIDE_PERMISSION_ROLES,
  TIDE_PROPOSER_FORBIDDEN_PREFIXES,
  TIDE_PROPOSER_SEARCH_FAMILIES,
  TIDE_ROLE_TOOLS,
  TIDE_RUNTIME_PRESETS,
  TIDE_SKILL,
  proposerForbiddenServer,
  proposerForbiddenTool,
  proposerForbiddenSearchServer,
  proposerForbiddenSearchTool,
  readTidePackInputs,
  resolveToolFace,
  tidePackPaths,
  validateTideTopology,
} from "./tide-topology.js";
import { TOOL_FACE_NAMES, toolFaceRules } from "../agent-runner/harness/acp-config-dir.js";
import { effectiveMcpTools } from "../lib/pack-manifest.js";

// NOT workspace-only (2026-12-24, round 74). This file used to carry a
// `// workspace-only:` marker, so `scripts/unit-shard.mjs` dropped the WHOLE
// file from the public CI shard: the live-pack half cannot resolve there (the
// sibling `../fleet-packs` tree does not exist in a single-repo checkout) and
// the marker was the only switch available at file granularity. The measured
// cost was that the blueprint judgement this change exists for had ZERO CI
// reader — 55 tests, none executed in CI (round 73 note, residual R4).
//
// The file now splits by TEST, not by file: the live-pack tests carry
// `{ skip: PACK_SKIP }` (named, never silent — the skip reason says which
// directory is missing), and the pure + synthetic-fixture tests run everywhere,
// CI included. `syntheticTidePack()` below builds a complete pack in memory, so
// the validator's blueprint/memory judgement runs with no sibling tree at all.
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

// What `load()` depends on: without the sibling fleet-packs tree the live-pack
// tests can only throw, and a red that names a missing directory claims nothing
// about the gate. Every test that reads the live pack says so with this skip —
// the reason is printed on every run, so "fewer tests ran" is never silent.
// Hoisted above the first live-pack test in round 74 when the whole file joined
// the CI lane (see the header).
const PACK_SKIP = fs.existsSync(ROLES) ? false : `fleet-packs checkout not found at ${PACKS_ROOT}`;

test("real tide packs validate: 7 roles, 3 runtime presets, supervisor, 0 handoffs", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  const res = validateTideTopology({ rolesManifest, fleetManifest });
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.equal(TIDE_PERMISSION_ROLES.length, 7);
  assert.equal(Object.keys(TIDE_RUNTIME_PRESETS).length, 3);
  assert.deepEqual(TIDE_RUNTIME_PRESETS.worker, ["tide-implementer", "tide-operator"], "运维岗与实施岗同走 worker 预设（执行而非判词）");
  assert.equal(fleetManifest.fleet.orchestration.mode, "supervisor");
  assert.equal((fleetManifest.fleet.orchestration.edges ?? []).filter((e) => e.kind === "handoff").length, 0);
  for (const a of rolesManifest.agents) {
    assert.ok(a.resources.skills.includes("tide-openspec-workflow"), a.id);
    assert.ok(a.resources.mcpTools["fd-memory"].length > 0, a.id);
  }
  // The reviewer is the one role that carries the code-quality skills: its
  // verdict is only as good as the review discipline shipped with it.
  // 判据写成「下限 + 独占」，不写整条相等：tide-review-role spec 只规定 reviewer
  // MUST 携带 ponytail-review / ocr-code-review-delegate，并未规定 skills 全集；
  // fleet-packs 侧把 tide-norm-carrier 注入多个岗位后，整条相等会在真实数据上恒红
  // 却证明不了任何新东西（fleet-packs 65fae67 起 reviewer 有 4 条）。独占性才是
  // 「唯一携带代码质量技能」的本意，且它判的是原断言看不见的另一半。
  const reviewerSkills = rolesManifest.agents.find((a) => a.id === "tide-reviewer").resources.skills;
  for (const skill of ["tide-openspec-workflow", "ponytail-review", "ocr-code-review-delegate"]) {
    assert.ok(reviewerSkills.includes(skill), `审核岗必须携带 ${skill}`);
  }
  const codeQuality = ["ponytail-review", "ocr-code-review-delegate"];
  assert.deepEqual(
    rolesManifest.agents
      .filter((a) => codeQuality.some((s) => a.resources.skills.includes(s)))
      .map((a) => a.id),
    ["tide-reviewer"],
    "审核岗是唯一携带代码质量技能的岗位",
  );
  assert.deepEqual(rolesManifest.agents.find((a) => a.id === "tide-implementer").serving, {
    protocol: "a2a",
    harness: "claude-code",
  });
});

test("red: re-adding one handoff edge is rejected", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  const f = clone(fleetManifest);
  f.fleet.orchestration.edges = [{ from: "tide-dispatch", to: "tide-proposer", kind: "handoff" }];
  const res = validateTideTopology({ rolesManifest, fleetManifest: f });
  assert.equal(res.ok, false);
  assert.ok(codes(res).includes("TIDE_FLEET_HANDOFF_FORBIDDEN"), JSON.stringify(res.errors));
});

test("red: dropping the workflow skill from a role is rejected", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  const r = clone(rolesManifest);
  r.agents.find((a) => a.id === "tide-reviewer").resources.skills = [];
  const res = validateTideTopology({ rolesManifest: r, fleetManifest });
  assert.equal(res.ok, false);
  assert.ok(codes(res).includes("TIDE_ROLE_SKILL_MISSING"));
});

test("red: widening a tool outside the pack allowlist is rejected", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  const r = clone(rolesManifest);
  r.agents.find((a) => a.id === "tide-verifier").resources.mcpTools["fd-memory"].push("memory_handoff_begin");
  const res = validateTideTopology({ rolesManifest: r, fleetManifest });
  assert.equal(res.ok, false);
  assert.ok(codes(res).includes("TIDE_ROLE_MCP_TOOLS_WIDEN"));
});

test("red: dropping a duty tool is rejected — the other direction of the same gate", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  const r = clone(rolesManifest);
  // The measurable case: the reviewer's persona promises a verdict page, the
  // pack stops declaring the one tool that can write it.
  r.agents.find((a) => a.id === "tide-reviewer").resources.mcpTools["fd-memory"] = [
    "memory_query",
    "memory_read_page",
  ];
  const res = validateTideTopology({ rolesManifest: r, fleetManifest });
  assert.equal(res.ok, false);
  assert.ok(codes(res).includes("TIDE_ROLE_MCP_TOOLS_REQUIRED"), JSON.stringify(res.errors));
  assert.ok(res.errors.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_REQUIRED" && /tide-reviewer/.test(e.error) && /memory_write_page/.test(e.error)), JSON.stringify(res.errors));
});

// ── memory duty survives the server narrowing (openspec:
// blueprint-authoring-skills R3 S2) ─────────────────────────────────────────
//
// The narrowing at tide-topology.js:302 must not weaken the original
// obligation: when `fd-memory` itself drops memory_query, the gate must still
// book TIDE_ROLE_MCP_TOOLS_REQUIRED. `must keep` is emitted ONLY by that
// server-scoped branch — the duty-face floor right below it says `must declare
// duty tool` — so asserting the wording keeps this case pointed at the
// narrowing instead of the floor, which would red either way.
//
// PACK_SKIP (hoisted to the top in round 74) says what `load()` depends on:
// without the sibling pack this test can only throw, and a red that names a
// missing directory claims nothing about the narrowing. The guard is the same
// one the `pack:` group uses.

test("red: the memory server dropping a required memory tool is booked REQUIRED by the server-scoped duty", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  for (const dropped of ["memory_query", "memory_read_page"]) {
    const r = clone(rolesManifest);
    const proposer = r.agents.find((a) => a.id === "tide-proposer");
    proposer.resources.mcpTools["fd-memory"] = proposer.resources.mcpTools["fd-memory"].filter((t) => t !== dropped);
    const res = validateTideTopology({ rolesManifest: r, fleetManifest });
    assert.equal(res.ok, false, dropped);
    assert.ok(
      res.errors.some(
        (e) =>
          e.code === "TIDE_ROLE_MCP_TOOLS_REQUIRED" &&
          /tide-proposer/.test(e.error) &&
          new RegExp(`must keep '${dropped}'`).test(e.error),
      ),
      `${dropped}: ${JSON.stringify(res.errors)}`,
    );
  }
});

// R3 S2 has a SECOND face the role loop cannot see: the memory SERVER's own
// allowlist. Dropping a memory tool there leaves every role's mcpTools correct,
// so the server-scoped branch stays silent and the pack is booked only WIDEN —
// while `effectiveMcpTools` really stops delivering the leaf to all seven
// roles. Measured 2026-12-22 before the server-layer branch: zero REQUIRED
// rows. The runtime assertion first proves the drop is real (otherwise the
// gate assertion would pin nothing), then the gate must name the server.
test("red: the memory server's own allowlist dropping a duty tool is booked REQUIRED", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  for (const dropped of ["memory_query", "memory_read_page"]) {
    const r = clone(rolesManifest);
    const memory = r.mcpServers.find((m) => m.registryName === "fd-memory");
    memory.allowTools = memory.allowTools.filter((t) => t !== dropped);
    const delivered = r.agents.map((a) => effectiveMcpTools(r, a)["fd-memory"] ?? []);
    assert.ok(
      delivered.every((leaves) => !leaves.includes(dropped)),
      `${dropped} is still delivered after the allowlist drop — this shape would prove nothing`,
    );
    const res = validateTideTopology({ rolesManifest: r, fleetManifest });
    assert.equal(res.ok, false, dropped);
    assert.ok(
      res.errors.some(
        (e) =>
          e.code === "TIDE_ROLE_MCP_TOOLS_REQUIRED" &&
          /server 'fd-memory' allowlist must keep/.test(e.error) &&
          new RegExp(`must keep '${dropped}'`).test(e.error),
      ),
      `${dropped}: ${JSON.stringify(res.errors)}`,
    );
  }
});

// R3 S2's THIRD face: the server-layer scan used to read the last-wins
// `mcpByName` Map while the blueprint scan read every declared entry. A
// shadowed `fd-memory` entry (declared BEFORE the clean one, so `effectiveMcpTools`
// folds it away) that drops a memory tool therefore read `ok=true codes=[]`.
// Measured 2026-12-23 on a live-pack clone. A shadowed entry is not a live
// channel, but it is still the pack's `fd-memory` declaration, and R3 S2 bans
// the missing tool from that declaration — not from the surviving duplicate.
test("red: a SHADOWED fd-memory entry dropping a duty tool is still booked REQUIRED", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  for (const dropped of ["memory_query", "memory_read_page"]) {
    const r = clone(rolesManifest);
    const clean = r.mcpServers.find((m) => m.registryName === "fd-memory");
    const shadow = clone(clean);
    shadow.allowTools = shadow.allowTools.filter((t) => t !== dropped);
    r.mcpServers = [shadow, ...r.mcpServers];
    const proposer = r.agents.find((a) => a.id === "tide-proposer");
    assert.ok(
      (effectiveMcpTools(r, proposer)["fd-memory"] ?? []).includes(dropped),
      `${dropped}: the shadowed entry must lose the runtime fold — otherwise this shape is the live-drop case above`,
    );
    const res = validateTideTopology({ rolesManifest: r, fleetManifest });
    assert.equal(res.ok, false, `${dropped}: a shadowed fd-memory drop must not pass`);
    assert.ok(
      res.errors.some(
        (e) =>
          e.code === "TIDE_ROLE_MCP_TOOLS_REQUIRED" &&
          /server 'fd-memory' allowlist must keep/.test(e.error) &&
          new RegExp(`must keep '${dropped}'`).test(e.error),
      ),
      `${dropped}: ${JSON.stringify(res.errors)}`,
    );
  }
  assert.equal(validateTideTopology({ rolesManifest, fleetManifest }).ok, true);
});

// ── the memory duty is pinned to fd-memory (openspec: blueprint-authoring-skills
// R3 S1) ─────────────────────────────────────────────────────────────────────
//
// S2 above keeps the obligation alive; this case keeps it from spilling onto
// the proposer's SECOND server. `blueprint-author` carries one read-only leaf
// and no memory tools, and that is not a shortfall — the narrowing at
// tide-topology.js:302 says so.
//
// Judged by signature, not validator-wide greenness: on 2026-12-12 the pack
// gained `resources.cliVerbs` on another change's double book (fleet-packs
// 0d9dfdb × e920769a3), and that dimension's reds are NOT this Requirement's.
// Only TIDE_ROLE_MCP_TOOLS_REQUIRED rows that name a memory tool or the
// blueprint face may red this case; a novel error class still shows up in the
// file's other cases.
//
// Red-green: revert :302 to the pre-narrowing shape (`if (true)`) and
// `must keep 'memory_query'` / `'memory_read_page'` fire against
// `blueprint-author` → this case reds; with the narrowing in place it is green.
test("pack: the memory duty is pinned to fd-memory — the blueprint server is never booked for memory tools", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  const proposer = rolesManifest.agents.find((a) => a.id === "tide-proposer");
  assert.deepEqual(
    proposer.resources.mcpTools["blueprint-author"],
    ["blueprint_drafts_list"],
    "the second server must be declared with exactly its read-only leaf — otherwise this case proves nothing",
  );
  const res = validateTideTopology({ rolesManifest, fleetManifest });
  const booked = res.errors.filter(
    (e) =>
      e.code === "TIDE_ROLE_MCP_TOOLS_REQUIRED" &&
      (/must keep '(memory_query|memory_read_page)'/.test(e.error) || /blueprint/.test(e.error)),
  );
  assert.deepEqual(booked, [], `memory duty misfired onto a non-memory server: ${JSON.stringify(res.errors)}`);
});

// ── blueprint-author read face (openspec: blueprint-authoring-skills 5.1) ───
//
// One read-only leaf for the proposer: a filed change may cite the owner's
// in-progress draft. The gate must be double-booked — a pack that widens
// before the topology and a topology that grants before the pack are both red,
// and the write faces never appear on either side.

test("red: a pack widened into blueprint_drafts_list before the topology grants it is a widen", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  const oldFace = {
    ...TIDE_ROLE_TOOLS,
    "tide-proposer": ["memory_query", "memory_read_page", "memory_write_page"],
  };
  const res = validateTideTopology({ rolesManifest, fleetManifest, roleTools: oldFace });
  assert.equal(res.ok, false);
  assert.ok(
    res.errors.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_WIDEN" && /tide-proposer/.test(e.error) && /blueprint_drafts_list/.test(e.error)),
    JSON.stringify(res.errors),
  );
});

test("red: the topology granting blueprint_drafts_list without a pack declaration is a dead channel", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  const r = clone(rolesManifest);
  const proposer = r.agents.find((a) => a.id === "tide-proposer");
  proposer.resources.mcpServers = proposer.resources.mcpServers.filter((s) => s !== "blueprint-author");
  delete proposer.resources.mcpTools["blueprint-author"];
  const res = validateTideTopology({ rolesManifest: r, fleetManifest });
  assert.equal(res.ok, false);
  assert.ok(
    res.errors.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_REQUIRED" && /tide-proposer/.test(e.error) && /blueprint_drafts_list/.test(e.error)),
    JSON.stringify(res.errors),
  );
});

// ── the role's server list is the face that materializes (openspec:
// blueprint-authoring-skills R2 S3) ─────────────────────────────────────────
//
// `effectiveMcpTools` keeps only the servers named in the role's
// `resources.mcpServers`; `mcpTools` alone declares nothing at runtime. A
// one-sided edit of THAT pair is therefore the same double-book failure the
// two cases above pin one level up:
//   · mcpTools declares blueprint-author, the list drops it → the leaf is
//     declared but never delivered (dead channel);
//   · a role's list gains blueprint-author with no mcpTools narrowing → the
//     whole pack allowlist applies, i.e. a non-proposer role gains the leaf.
//
// Measured 2026-12-12 before the server-list branch landed: both shapes came
// back `ok=true errors=[]`, so R2's “两处同时声明” was a claim without a
// judge. The contract expects one; this case is that judge.
test("red: the role's server list and mcpTools must name the same servers — either one-sided edit is booked", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();

  // dead channel: the proposer declares the leaf but stops keeping the server
  const listed = clone(rolesManifest);
  const proposer = listed.agents.find((a) => a.id === "tide-proposer");
  proposer.resources.mcpServers = proposer.resources.mcpServers.filter((s) => s !== "blueprint-author");
  const droppedRes = validateTideTopology({ rolesManifest: listed, fleetManifest });
  assert.equal(droppedRes.ok, false, "a leaf declared only in mcpTools must not pass");
  assert.ok(
    droppedRes.errors.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_REQUIRED" && /tide-proposer/.test(e.error) && /blueprint-author/.test(e.error)),
    JSON.stringify(droppedRes.errors),
  );
  // ...and the runtime agrees the grant is gone: the leaf no longer materializes
  assert.deepEqual(Object.keys(effectiveMcpTools(listed, proposer)), ["fd-memory"]);

  // widen: a second role keeps the server without narrowing it
  const kept = clone(rolesManifest);
  const reviewer = kept.agents.find((a) => a.id === "tide-reviewer");
  reviewer.resources.mcpServers = [...reviewer.resources.mcpServers, "blueprint-author"];
  const keptRes = validateTideTopology({ rolesManifest: kept, fleetManifest });
  assert.equal(keptRes.ok, false, "a server kept without an mcpTools narrowing must not pass");
  assert.ok(
    keptRes.errors.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_WIDEN" && /tide-reviewer/.test(e.error) && /blueprint-author/.test(e.error)),
    JSON.stringify(keptRes.errors),
  );
  // ...and the runtime shows why it is a widen: the pack allowlist arrives whole
  assert.deepEqual(effectiveMcpTools(kept, reviewer)["blueprint-author"], ["blueprint_drafts_list"]);
});

// An ABSENT list is not neutral. `effectiveMcpTools` (lib/pack-manifest.js:885)
// reads a missing `resources.mcpServers` as "keep the whole pack"; with the
// pack carrying a second server, that default hands the proposer's blueprint
// leaf to every role. Measured 2026-12-22 on a clone of the live pack with the
// list deleted: validator `ok=true errors=[]` while `effectiveMcpTools`
// returned `{ "blueprint-author": ["blueprint_drafts_list"] }` for all seven
// roles. The two one-sided edits above are judged; omitting the list was the
// same grant by default one field higher and had no judge.
test("red: an absent resources.mcpServers list must not inherit the whole pack", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  const r = clone(rolesManifest);
  for (const agent of r.agents) delete agent.resources.mcpServers;
  const reviewer = r.agents.find((a) => a.id === "tide-reviewer");
  // Runtime half first: prove the leaf really is delivered on this shape,
  // otherwise the gate assertion below would be pinning nothing.
  assert.deepEqual(
    effectiveMcpTools(r, reviewer)["blueprint-author"],
    ["blueprint_drafts_list"],
    "runtime check: the blueprint leaf must really arrive on the omitted list",
  );
  const res = validateTideTopology({ rolesManifest: r, fleetManifest });
  assert.equal(res.ok, false, "an absent server list must not pass — the whole pack would materialize");
  assert.ok(
    res.errors.some(
      (e) => e.code === "TIDE_ROLE_MCP_TOOLS_WIDEN" && /tide-reviewer/.test(e.error) && /blueprint-author/.test(e.error),
    ),
    JSON.stringify(res.errors),
  );
  // Control: the SAME omitted list with every server narrowed in mcpTools is
  // NOT a widen — `effectiveMcpTools` intersects with the role's mcpTools, so
  // a narrowed server keeps its narrowing. The branch must judge the missing
  // KEY, not merely the missing list; measured 2026-12-22 (a first draft that
  // booked every pack server here was wrong and was reverted).
  const narrowed = clone(rolesManifest);
  for (const agent of narrowed.agents) {
    delete agent.resources.mcpServers;
    for (const server of narrowed.mcpServers) {
      if (!(server.registryName in agent.resources.mcpTools)) agent.resources.mcpTools[server.registryName] = [];
    }
  }
  const proposer = narrowed.agents.find((a) => a.id === "tide-proposer");
  assert.deepEqual(
    effectiveMcpTools(narrowed, proposer)["fd-memory"],
    proposer.resources.mcpTools["fd-memory"],
    "runtime check: an omitted list must NOT widen a server the role narrows in mcpTools",
  );
  const narrowedRes = validateTideTopology({ rolesManifest: narrowed, fleetManifest });
  assert.ok(
    !narrowedRes.errors.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_WIDEN" && /omits resources\.mcpServers/.test(e.error)),
    `a fully narrowed omitted list must not be booked as a widen: ${JSON.stringify(narrowedRes.errors)}`,
  );
});

// ── a missing mcpTools narrowing is not neutral either (openspec:
// blueprint-authoring-skills R1 S2) ─────────────────────────────────────────
//
// The absent-`resources.mcpServers` case above judges the KEEP-SET half. The
// other half is `resources.mcpTools`: omitting it makes `effectiveMcpTools`
// hand the role the pack allowlist unfiltered, and with BOTH lists omitted a
// non-proposer really receives `blueprint_drafts_list` — measured 2026-12-23
// on a clone of the live pack: `effectiveMcpTools` returned
// `{fd-memory: […5 leaves], blueprint-author: ["blueprint_drafts_list"]}` for
// `tide-reviewer`, while `validateTideTopology` stopped at
// `TIDE_ROLE_MCP_TOOLS_REQUIRED` (about the missing declaration) and booked no
// `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`. R1 S2 puts the ban on the DELIVERED face, so
// the row about the absent declaration must not be the only reader.
test("red: a role with no mcpTools narrowing is judged on what it actually receives, not only on the missing declaration", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();

  // Shape A: both lists omitted. The runtime hands over the whole pack.
  const bare = clone(rolesManifest);
  const bareReviewer = bare.agents.find((a) => a.id === "tide-reviewer");
  delete bareReviewer.resources.mcpTools;
  delete bareReviewer.resources.mcpServers;
  assert.deepEqual(
    effectiveMcpTools(bare, bareReviewer)["blueprint-author"],
    ["blueprint_drafts_list"],
    "runtime check: the leaf must really arrive when both resource lists are omitted",
  );
  const bareRes = validateTideTopology({ rolesManifest: bare, fleetManifest });
  assert.equal(bareRes.ok, false, "a role with no narrowing must not pass");
  assert.ok(
    bareRes.errors.some(
      (e) => e.code === "TIDE_ROLE_MCP_TOOLS_REQUIRED" && /tide-reviewer/.test(e.error) && /must declare resources\.mcpTools/.test(e.error),
    ),
    `the missing-declaration row must stay booked: ${JSON.stringify(bareRes.errors)}`,
  );
  assert.ok(
    bareRes.errors.some(
      (e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /tide-reviewer/.test(e.error) && /blueprint_drafts_list/.test(e.error),
    ),
    `the delivered blueprint leaf must be booked FORBIDDEN, not only REQUIRED: ${JSON.stringify(bareRes.errors)}`,
  );

  // Shape B: the narrowing key is gone but the keep-set stays — same delivery.
  const keyOnly = clone(rolesManifest);
  const keyReviewer = keyOnly.agents.find((a) => a.id === "tide-reviewer");
  delete keyReviewer.resources.mcpTools;
  keyReviewer.resources.mcpServers = ["fd-memory", "blueprint-author"];
  assert.deepEqual(
    effectiveMcpTools(keyOnly, keyReviewer)["blueprint-author"],
    ["blueprint_drafts_list"],
    "runtime check: the leaf must really arrive when only the narrowing is omitted",
  );
  const keyRes = validateTideTopology({ rolesManifest: keyOnly, fleetManifest });
  assert.equal(keyRes.ok, false, "a kept server with no narrowing must not pass");
  assert.ok(
    keyRes.errors.some(
      (e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /tide-reviewer/.test(e.error) && /blueprint_drafts_list/.test(e.error),
    ),
    `a kept server with no narrowing delivers the leaf and must be named: ${JSON.stringify(keyRes.errors)}`,
  );

  // Green half: the exclusivity ban names non-proposer roles; the live pack
  // keeps the reviewer on the memory server alone and stays clean.
  assert.equal(validateTideTopology({ rolesManifest, fleetManifest }).ok, true);
  const liveReviewer = rolesManifest.agents.find((a) => a.id === "tide-reviewer");
  assert.deepEqual(
    Object.keys(effectiveMcpTools(rolesManifest, liveReviewer)),
    ["fd-memory"],
    "the live reviewer keeps the memory server alone",
  );
});

// A malformed `mcpTools[server]` is the same omission wearing a declaration.
// `effectiveMcpTools` (lib/pack-manifest.js:890) reads a non-array entry as
// "no narrowing", so the server's whole allowlist applies. Measured 2026-12-23
// on a clone of the live pack: `tide-reviewer` with
// `mcpTools['blueprint-author']` set to a string / object / null / [] really
// received `blueprint_drafts_list`, while the validator booked only
// `TIDE_ROLE_MCP_TOOLS_REQUIRED` about the shape — R1 S2's delivered-face ban
// had no reader on this shape. The row below is that reader.
test("red: a malformed mcpTools narrowing is judged on the blueprint leaf it actually delivers", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  const malformed = [
    ["string", "blueprint_drafts_list"],
    ["object", { leaves: ["blueprint_drafts_list"] }],
    ["null", null],
  ];
  for (const [label, value] of malformed) {
    const r = clone(rolesManifest);
    const reviewer = r.agents.find((a) => a.id === "tide-reviewer");
    reviewer.resources.mcpServers = ["fd-memory", "blueprint-author"];
    reviewer.resources.mcpTools["blueprint-author"] = value;
    assert.deepEqual(
      effectiveMcpTools(r, reviewer)["blueprint-author"],
      ["blueprint_drafts_list"],
      `runtime check (${label}): the pack allowlist must really arrive when the narrowing is malformed`,
    );
    const res = validateTideTopology({ rolesManifest: r, fleetManifest });
    assert.equal(res.ok, false, `a malformed narrowing (${label}) must not pass`);
    assert.ok(
      res.errors.some(
        (e) =>
          e.code === "TIDE_ROLE_MCP_TOOLS_REQUIRED" &&
          /tide-reviewer/.test(e.error) &&
          /non-empty array/.test(e.error),
      ),
      `the malformed-shape row must stay booked (${label}): ${JSON.stringify(res.errors)}`,
    );
    assert.ok(
      res.errors.some(
        (e) =>
          e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" &&
          /tide-reviewer/.test(e.error) &&
          /malformed mcpTools/.test(e.error) &&
          /blueprint_drafts_list/.test(e.error),
      ),
      `the delivered blueprint leaf must be booked FORBIDDEN on a malformed narrowing (${label}): ${JSON.stringify(res.errors)}`,
    );
  }

  // Green half: the live reviewer has a well-formed narrowing to fd-memory only,
  // so neither row may fire on the untouched pack.
  const liveRes = validateTideTopology({ rolesManifest, fleetManifest });
  assert.equal(liveRes.ok, true, JSON.stringify(liveRes.errors));
  assert.equal(
    liveRes.errors.filter((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /malformed mcpTools/.test(e.error)).length,
    0,
    "the malformed-narrowing ban fires on the untouched live pack",
  );
});

// The malformed case above pins the CONTAINER (`mcpTools[server]` must be a
// non-empty array). The container can be a perfectly good array whose ELEMENTS
// are not tool names, and before this case that shape killed the whole verdict:
// measured 2026-12-24 on a clean export of the live pack, `[null]` (proposer),
// `[42]` (reviewer) and `[{ name: … }]` (proposer) on `blueprint-author` each
// made `validateTideTopology` throw `TypeError: tool.startsWith is not a
// function` — every blueprint AND memory row vanished with it, so a caller that
// catches per pack records "could not judge", not red
// (`verification-chain-must-reach-the-judge`). The runtime half is the reason
// this is a shape row and not a delivered-leaf ban: `effectiveMcpTools` drops
// non-string leaves, so nothing is handed to the role.
test("red: a non-string narrowing entry is booked as a shape defect, never thrown out of the validator", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  const shapes = [
    ["proposer home leaf null", "tide-proposer", null],
    ["reviewer home leaf number", "tide-reviewer", 42],
    ["proposer home leaf object", "tide-proposer", { name: "blueprint_drafts_list" }],
  ];
  for (const [label, role, value] of shapes) {
    const r = clone(rolesManifest);
    const agent = r.agents.find((a) => a.id === role);
    agent.resources.mcpServers = ["fd-memory", "blueprint-author"];
    agent.resources.mcpTools["blueprint-author"] = [value];
    // Runtime half first: a non-string entry is not a tool, so the face is
    // empty. Without this the case could pass on a grant it never proved.
    assert.deepEqual(
      effectiveMcpTools(r, agent)["blueprint-author"],
      [],
      `runtime check (${label}): a non-string leaf must not be delivered`,
    );
    let res = null;
    assert.doesNotThrow(() => {
      res = validateTideTopology({ rolesManifest: r, fleetManifest });
    }, `a non-string narrowing entry (${label}) must be judged, not thrown out of the validator`);
    assert.equal(res.ok, false, `a non-string narrowing entry (${label}) must not pass`);
    assert.ok(
      res.errors.some(
        (e) =>
          e.code === "TIDE_ROLE_MCP_TOOLS_REQUIRED" &&
          e.error.includes(`role '${role}' mcpTools['blueprint-author']`) &&
          /not a tool name/.test(e.error),
      ),
      `the shape row must name the role and the server key (${label}): ${JSON.stringify(res.errors)}`,
    );
  }

  // Green half: the live pack carries no non-string leaf, so the shape row may
  // not fire on it.
  const liveRes = validateTideTopology({ rolesManifest, fleetManifest });
  assert.equal(liveRes.ok, true, JSON.stringify(liveRes.errors));
  assert.equal(
    liveRes.errors.filter((e) => /not a tool name/.test(e.error)).length,
    0,
    "the non-string shape row fires on the untouched live pack",
  );
});

// An `mcpTools` OBJECT that simply lacks the key for a server the role does not
// narrow is the same omission one level narrower than the cases above: the
// whole object exists, so the missing-declaration branch never runs, while
// `effectiveMcpTools` reads the absent key as "no narrowing" and hands the role
// that server's whole allowlist. Measured 2026-12-23 on a live-pack clone: a
// reviewer keeping `blueprint-author` with the `blueprint-author` key absent
// from `mcpTools` received `blueprint_drafts_list` while the validator booked
// only `TIDE_ROLE_MCP_TOOLS_WIDEN` — the delivered-face ban had no row for this
// shape. The rows below are that reader.
test("red: an mcpTools object missing one server key is judged on the blueprint leaf it actually delivers", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();

  // Shape A: the role keeps blueprint-author, the mcpTools object exists but
  // omits the blueprint-author key.
  const kept = clone(rolesManifest);
  const keptReviewer = kept.agents.find((a) => a.id === "tide-reviewer");
  keptReviewer.resources.mcpServers = ["fd-memory", "blueprint-author"];
  delete keptReviewer.resources.mcpTools["blueprint-author"];
  assert.deepEqual(
    effectiveMcpTools(kept, keptReviewer)["blueprint-author"],
    ["blueprint_drafts_list"],
    "runtime check: the leaf must really arrive when the server key is absent from mcpTools",
  );
  const keptRes = validateTideTopology({ rolesManifest: kept, fleetManifest });
  assert.equal(keptRes.ok, false, "a kept server whose mcpTools key is absent must not pass");
  assert.ok(
    keptRes.errors.some(
      (e) => e.code === "TIDE_ROLE_MCP_TOOLS_WIDEN" && /tide-reviewer/.test(e.error) && /blueprint-author/.test(e.error),
    ),
    `the un-narrowed declaration row must stay booked: ${JSON.stringify(keptRes.errors)}`,
  );
  assert.ok(
    keptRes.errors.some(
      (e) =>
        e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" &&
        /tide-reviewer/.test(e.error) &&
        /blueprint_drafts_list/.test(e.error) &&
        /without an mcpTools narrowing/.test(e.error),
    ),
    `the delivered blueprint leaf must be booked FORBIDDEN, not only WIDEN: ${JSON.stringify(keptRes.errors)}`,
  );

  // Shape B: mcpServers omitted too, mcpTools is an empty object — every
  // server is kept by default and none is narrowed.
  const empty = clone(rolesManifest);
  const emptyReviewer = empty.agents.find((a) => a.id === "tide-reviewer");
  delete emptyReviewer.resources.mcpServers;
  emptyReviewer.resources.mcpTools = {};
  assert.deepEqual(
    effectiveMcpTools(empty, emptyReviewer)["blueprint-author"],
    ["blueprint_drafts_list"],
    "runtime check: the leaf must really arrive when mcpServers is omitted and mcpTools is empty",
  );
  const emptyRes = validateTideTopology({ rolesManifest: empty, fleetManifest });
  assert.equal(emptyRes.ok, false, "an empty mcpTools object with no keep-set must not pass");
  assert.ok(
    emptyRes.errors.some(
      (e) =>
        e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" &&
        /tide-reviewer/.test(e.error) &&
        /blueprint_drafts_list/.test(e.error) &&
        /without an mcpTools narrowing/.test(e.error),
    ),
    `the omitted-keep-set sibling must book the delivered leaf FORBIDDEN too: ${JSON.stringify(emptyRes.errors)}`,
  );

  // Green half: the live pack narrows every server each role keeps, so neither
  // row fires on the untouched pack.
  const liveRes = validateTideTopology({ rolesManifest, fleetManifest });
  assert.equal(liveRes.ok, true, JSON.stringify(liveRes.errors));
  assert.equal(
    liveRes.errors.filter((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /without an mcpTools narrowing and receives/.test(e.error)).length,
    0,
    "the per-key omission ban fires on the untouched live pack",
  );
});

// ── the blueprint read face rides ONE server (openspec:
// blueprint-authoring-skills R1/R2) ─────────────────────────────────────────
//
// TIDE_BLUEPRINT_SERVER is not decoration: a `blueprint_*` leaf is only served
// by `blueprint-author`. Moving it onto another server still materializes
// (that server's allowlist can be widened to match), so every declaration
// check read green — measured 2026-12-22 on two real pack clones: the leaf
// moved to `fd-memory` and the leaf duplicated on both servers both returned
// `ok=true errors=[]`. That is exactly the dead channel the constant's comment
// promises to catch, and it was the one hole no case judged.
test("red: a blueprint leaf on any server but blueprint-author is a dead channel", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();

  // Part 1: move the leaf to fd-memory (the server that does not serve it) and
  // widen that server's allowlist so the runtime really hands it over.
  const moved = clone(rolesManifest);
  const fd = moved.mcpServers.find((m) => m.registryName === "fd-memory");
  fd.allowTools = [...fd.allowTools, "blueprint_drafts_list"];
  const movedProposer = moved.agents.find((a) => a.id === "tide-proposer");
  movedProposer.resources.mcpServers = movedProposer.resources.mcpServers.filter((s) => s !== "blueprint-author");
  movedProposer.resources.mcpTools["fd-memory"] = [
    ...movedProposer.resources.mcpTools["fd-memory"],
    "blueprint_drafts_list",
  ];
  delete movedProposer.resources.mcpTools["blueprint-author"];
  // Runtime half first: prove the leaf really is delivered on this shape,
  // otherwise the gate assertion below would be pinning nothing.
  assert.deepEqual(
    effectiveMcpTools(moved, movedProposer)["fd-memory"],
    ["memory_query", "memory_read_page", "memory_write_page", "blueprint_drafts_list"],
    "runtime check: the moved leaf must really arrive on fd-memory",
  );
  const movedRes = validateTideTopology({ rolesManifest: moved, fleetManifest });
  assert.equal(movedRes.ok, false, "a blueprint leaf on fd-memory must not pass");
  assert.ok(
    movedRes.errors.some(
      (e) => e.code === "TIDE_ROLE_MCP_TOOLS_WRONG_SERVER" && /tide-proposer/.test(e.error) && /fd-memory/.test(e.error) && /blueprint_drafts_list/.test(e.error),
    ),
    JSON.stringify(movedRes.errors),
  );

  // Part 2: duplicate the leaf on both servers. The primary source stays
  // intact, so nothing else reds — only the wrong-server judgment can.
  const duplicated = clone(rolesManifest);
  const fd2 = duplicated.mcpServers.find((m) => m.registryName === "fd-memory");
  fd2.allowTools = [...fd2.allowTools, "blueprint_drafts_list"];
  const dupProposer = duplicated.agents.find((a) => a.id === "tide-proposer");
  dupProposer.resources.mcpTools["fd-memory"] = [
    ...dupProposer.resources.mcpTools["fd-memory"],
    "blueprint_drafts_list",
  ];
  assert.deepEqual(
    effectiveMcpTools(duplicated, dupProposer)["blueprint-author"],
    ["blueprint_drafts_list"],
    "runtime check: the primary channel is still intact in the duplicated shape",
  );
  const dupRes = validateTideTopology({ rolesManifest: duplicated, fleetManifest });
  assert.equal(dupRes.ok, false, "a duplicated blueprint leaf must not pass");
  assert.ok(
    dupRes.errors.some(
      (e) => e.code === "TIDE_ROLE_MCP_TOOLS_WRONG_SERVER" && /tide-proposer/.test(e.error) && /fd-memory/.test(e.error),
    ),
    JSON.stringify(dupRes.errors),
  );

  // Part 3: park the leaf in fd-memory's ALLOWLIST and let NO role name it.
  // Before this half, the one-server rule only read role `mcpTools`, so this
  // shape read `ok=true errors=[]` on a real pack copy while the pack had
  // declared the leaf a home the server does not serve — R2 says "any
  // blueprint_* leaf appearing on another server" is WRONG_SERVER, and the
  // allowlist is where a leaf appears on a server. Runtime half first: nothing
  // is delivered here (no role narrows the server to that leaf), which is why
  // this shape is a declaration-layer defect and not a live channel — the
  // judgment must still name it, or the sentence overclaims what it judges.
  const parked = clone(rolesManifest);
  const fd3 = parked.mcpServers.find((m) => m.registryName === "fd-memory");
  fd3.allowTools = [...fd3.allowTools, "blueprint_drafts_list"];
  for (const agent of parked.agents) {
    assert.ok(
      !JSON.stringify(effectiveMcpTools(parked, agent)).includes("blueprint_drafts_list") ||
        agent.id === "tide-proposer",
      "runtime check: the parked leaf must not be delivered to a non-proposer role",
    );
  }
  const parkProposer = parked.agents.find((a) => a.id === "tide-proposer");
  assert.deepEqual(
    Object.keys(effectiveMcpTools(parked, parkProposer)).sort(),
    ["blueprint-author", "fd-memory"],
    "runtime check: the proposer's channel set is unchanged by the parked allowlist leaf",
  );
  assert.ok(
    !(effectiveMcpTools(parked, parkProposer)["fd-memory"] ?? []).includes("blueprint_drafts_list"),
    "runtime check: the parked leaf must not reach the proposer through fd-memory",
  );
  const parkRes = validateTideTopology({ rolesManifest: parked, fleetManifest });
  assert.equal(parkRes.ok, false, "a blueprint leaf parked on another server's allowlist must not pass");
  assert.ok(
    parkRes.errors.some(
      (e) =>
        e.code === "TIDE_ROLE_MCP_TOOLS_WRONG_SERVER" && /server 'fd-memory' allowlist/.test(e.error) && /blueprint_drafts_list/.test(e.error),
    ),
    JSON.stringify(parkRes.errors),
  );

  // Green half: the live pack puts the leaf on blueprint-author only.
  assert.equal(
    validateTideTopology({ rolesManifest, fleetManifest }).errors.filter((e) => e.code === "TIDE_ROLE_MCP_TOOLS_WRONG_SERVER").length,
    0,
    "the wrong-server judgment fires on the untouched live pack",
  );
});

// ── the blueprint face is EXACTLY one read-only leaf (openspec:
// blueprint-authoring-skills R1 / tide-proposer-recon RECON2) ───────────────
//
// The two cases above pin "only the proposer" and "only the home server", but a
// widening on the HOME server was exempt from both: the server-layer scan
// skipped `blueprint-author`, and the role check only asked for a home server
// match. Measured 2026-12-22 on real pack clones: widening the home allowlist
// and the proposer's mcpTools to `blueprint_save` together returned
// `ok=true errors=[]`, and the write face really materialized. The spec says
// the blueprint face is exactly `blueprint_drafts_list`; a third read leaf
// (blueprint_export) is the same hole. Each shape must red on both faces that
// carry it, and the live pack must stay green.
test("red: a SHADOWED duplicate server entry is still the pack's declaration — R2 judges the whole server list, not the surviving Map entry", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();

  // Both `validateTideTopology` and `effectiveMcpTools` fold `mcpServers` into
  // a last-wins Map. A bad entry placed BEFORE the clean one therefore has no
  // runtime effect — but it is still declared by the pack, and R2 bans the leaf
  // from every other server's list, not just the one that wins. Measured
  // 2026-12-23 before this case: both shapes below returned `ok=true codes=[]`.

  // Shape A: a shadowed fd-memory entry carries the blueprint leaf.
  const shadowedOther = clone(rolesManifest);
  shadowedOther.mcpServers = [
    {
      registryName: "fd-memory",
      allowTools: ["memory_query", "memory_read_page", "memory_write_page", "blueprint_drafts_list"],
    },
    ...shadowedOther.mcpServers,
  ];
  const otherProposer = shadowedOther.agents.find((a) => a.id === "tide-proposer");
  assert.ok(
    !(effectiveMcpTools(shadowedOther, otherProposer)["fd-memory"] ?? []).includes("blueprint_drafts_list"),
    "runtime check: the shadowed entry must not be the one that materializes",
  );
  const otherRes = validateTideTopology({ rolesManifest: shadowedOther, fleetManifest });
  assert.equal(otherRes.ok, false, "a shadowed fd-memory entry carrying the leaf must not pass");
  assert.ok(
    otherRes.errors.some(
      (e) =>
        e.code === "TIDE_ROLE_MCP_TOOLS_WRONG_SERVER" &&
        /server 'fd-memory' allowlist/.test(e.error) &&
        /blueprint_drafts_list/.test(e.error),
    ),
    JSON.stringify(otherRes.errors),
  );

  // Shape B: a shadowed home-server entry carries a write leaf.
  const shadowedHome = clone(rolesManifest);
  shadowedHome.mcpServers = [
    { registryName: "blueprint-author", allowTools: ["blueprint_drafts_list", "blueprint_save"] },
    ...shadowedHome.mcpServers,
  ];
  const homeProposer = shadowedHome.agents.find((a) => a.id === "tide-proposer");
  assert.deepEqual(
    effectiveMcpTools(shadowedHome, homeProposer)["blueprint-author"],
    ["blueprint_drafts_list"],
    "runtime check: the shadowed write leaf must not materialize",
  );
  const homeRes = validateTideTopology({ rolesManifest: shadowedHome, fleetManifest });
  assert.equal(homeRes.ok, false, "a shadowed home entry carrying a write leaf must not pass");
  assert.ok(
    homeRes.errors.some(
      (e) =>
        e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" &&
        /server 'blueprint-author' allowlist/.test(e.error) &&
        /blueprint_save/.test(e.error),
    ),
    JSON.stringify(homeRes.errors),
  );

  // Green half: the live pack declares each server once and stays clean.
  assert.equal(validateTideTopology({ rolesManifest, fleetManifest }).ok, true);
});

test("red: the blueprint face is exactly one read-only leaf — a write face or a third leaf reds on the home server too", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  const banned = ["blueprint_save", "blueprint_export"];
  for (const extra of banned) {
    // Shape A: the allowlist is widened ALONE. No role narrows it, so no role
    // row may be booked — the server layer is the only face that sees it.
    const allowlistOnly = clone(rolesManifest);
    allowlistOnly.mcpServers.find((m) => m.registryName === "blueprint-author").allowTools.push(extra);
    const allowlistRes = validateTideTopology({ rolesManifest: allowlistOnly, fleetManifest });
    assert.equal(allowlistRes.ok, false, `${extra}: a widened home allowlist must not pass`);
    assert.ok(
      allowlistRes.errors.some(
        (e) =>
          e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" &&
          /server 'blueprint-author' allowlist/.test(e.error) &&
          new RegExp(extra).test(e.error),
      ),
      `${extra}: ${JSON.stringify(allowlistRes.errors)}`,
    );
    assert.ok(
      !allowlistRes.errors.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /role '/.test(e.error)),
      `${extra}: a server-only widening must not invent a role row: ${JSON.stringify(allowlistRes.errors)}`,
    );

    // Shape B: every book agrees — home allowlist, proposer mcpTools, injected
    // duty table. The runtime really hands it over (otherwise the gate
    // assertion below would pin nothing), and both faces are named.
    const widened = clone(rolesManifest);
    widened.mcpServers.find((m) => m.registryName === "blueprint-author").allowTools.push(extra);
    const proposer = widened.agents.find((a) => a.id === "tide-proposer");
    proposer.resources.mcpTools["blueprint-author"].push(extra);
    assert.deepEqual(
      effectiveMcpTools(widened, proposer)["blueprint-author"],
      ["blueprint_drafts_list", extra],
      `${extra}: runtime check — the widened leaf must really materialize`,
    );
    const roleTools = {
      ...TIDE_ROLE_TOOLS,
      "tide-proposer": [...TIDE_ROLE_TOOLS["tide-proposer"], extra],
    };
    const widenedRes = validateTideTopology({ rolesManifest: widened, fleetManifest, roleTools });
    assert.equal(widenedRes.ok, false, `${extra}: all books agreeing must not pass`);
    assert.ok(
      widenedRes.errors.some(
        (e) =>
          e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" &&
          /role 'tide-proposer' declares blueprint tool/.test(e.error) &&
          new RegExp(extra).test(e.error),
      ),
      `${extra}: ${JSON.stringify(widenedRes.errors)}`,
    );
  }

  // Shape C: a non-proposer gains the home read leaf with all its books
  // agreeing. "Only the proposer" must hold on the delivery face, not only on
  // the duty table — this shape is otherwise the clean half of the reviewer
  // widening case above (server kept AND narrowed to the right leaf).
  const reviewerWidened = clone(rolesManifest);
  const reviewer = reviewerWidened.agents.find((a) => a.id === "tide-reviewer");
  reviewer.resources.mcpServers = [...reviewer.resources.mcpServers, "blueprint-author"];
  reviewer.resources.mcpTools["blueprint-author"] = ["blueprint_drafts_list"];
  const reviewerRoleTools = {
    ...TIDE_ROLE_TOOLS,
    "tide-reviewer": [...TIDE_ROLE_TOOLS["tide-reviewer"], "blueprint_drafts_list"],
  };
  assert.deepEqual(
    effectiveMcpTools(reviewerWidened, reviewer)["blueprint-author"],
    ["blueprint_drafts_list"],
    "runtime check: the reviewer really receives the blueprint leaf on this shape",
  );
  const reviewerRes = validateTideTopology({ rolesManifest: reviewerWidened, fleetManifest, roleTools: reviewerRoleTools });
  assert.equal(reviewerRes.ok, false, "a non-proposer receiving the read leaf must not pass even when every book agrees");
  assert.ok(
    reviewerRes.errors.some(
      (e) =>
        e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" &&
        /tide-reviewer/.test(e.error) &&
        /blueprint read leaf/.test(e.error) &&
        /only 'tide-proposer' holds it/.test(e.error),
    ),
    JSON.stringify(reviewerRes.errors),
  );

  // Green half: the live pack carries exactly the one read leaf on each face.
  const live = validateTideTopology({ rolesManifest, fleetManifest });
  assert.equal(live.ok, true, JSON.stringify(live.errors));
  assert.deepEqual(rolesManifest.mcpServers.find((m) => m.registryName === "blueprint-author").allowTools, ["blueprint_drafts_list"]);
});

// ── the proposer's face never gains browser automation (openspec:
// blueprint-authoring-skills / tide-proposer-recon "工具面不超范围") ─────────
//
// The contract says the proposer carries no browser-class tool. Before this
// case that sentence had no judge in this repo: a browser tool added ONLY to
// the injected duty table read green (nothing materializes, so every
// declaration check was satisfied), and so did a browser server whose allowlist,
// role declaration and duty table were all widened together. The invariant is
// judged on every face, and it is not inherited from the injected table.
test("red: the proposer's face carries no browser-class tool, even when the pack, the allowlist and the table agree", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();

  // Detector first, including the neutral server name. A browser-family
  // server may ship a leaf that does not start with a browser prefix; judging
  // only leaf names would let `playwright-mcp` / `snapshot` read green.
  assert.equal(proposerForbiddenServer("playwright-mcp"), "playwright");
  assert.equal(proposerForbiddenServer("ego-browser"), "ego");
  assert.equal(proposerForbiddenServer("fd-memory"), null);
  assert.equal(proposerForbiddenServer("websearch"), null);

  const tableOnly = {
    ...TIDE_ROLE_TOOLS,
    "tide-proposer": [...TIDE_ROLE_TOOLS["tide-proposer"], "playwright_navigate"],
  };
  const tableRes = validateTideTopology({ rolesManifest, fleetManifest, roleTools: tableOnly });
  assert.equal(tableRes.ok, false, "a table-only browser tool must not pass");
  assert.ok(
    tableRes.errors.some(
      (e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /tide-proposer/.test(e.error) && /playwright_navigate/.test(e.error),
    ),
    JSON.stringify(tableRes.errors),
  );

  // The three edit surfaces agree on a browser tool: the pack declares a
  // browser server whose allowlist carries the tool, the proposer keeps and
  // narrows to it, and the injected duty table grants it. Every subset check
  // is satisfied — only the post-level ban can judge this shape.
  const widened = clone(rolesManifest);
  widened.mcpServers.push({ registryName: "playwright-mcp", allowTools: ["browser_snapshot"] });
  const proposer = widened.agents.find((a) => a.id === "tide-proposer");
  proposer.resources.mcpServers = [...proposer.resources.mcpServers, "playwright-mcp"];
  proposer.resources.mcpTools["playwright-mcp"] = ["browser_snapshot"];
  const roleTools = {
    ...TIDE_ROLE_TOOLS,
    "tide-proposer": [...TIDE_ROLE_TOOLS["tide-proposer"], "browser_snapshot"],
  };
  const res = validateTideTopology({ rolesManifest: widened, fleetManifest, roleTools });
  assert.equal(res.ok, false, "a proposer browser tool must not pass even with all three books agreeing");
  assert.ok(
    res.errors.some(
      (e) =>
        e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" &&
        /tide-proposer/.test(e.error) &&
        /browser_snapshot/.test(e.error) &&
        /browser/.test(e.error),
    ),
    JSON.stringify(res.errors),
  );
  // The materialized face is the reason: the runtime would really be handed
  // this tool, so this is a delivered capability, not a declarative accident.
  assert.deepEqual(effectiveMcpTools(widened, proposer)["playwright-mcp"], ["browser_snapshot"]);

  // Neutral-leaf shape: the same browser server carries a leaf with no
  // browser prefix. Every leaf-prefix check is satisfied; only the server-name
  // judgment can see it. Measured 2026-12-22 before the server branch: this
  // exact shape returned `ok=true errors=[]` while the tool materialized.
  const neutral = clone(rolesManifest);
  neutral.mcpServers.push({ registryName: "playwright-mcp", allowTools: ["snapshot"] });
  const neutralProposer = neutral.agents.find((a) => a.id === "tide-proposer");
  neutralProposer.resources.mcpServers = [...neutralProposer.resources.mcpServers, "playwright-mcp"];
  neutralProposer.resources.mcpTools["playwright-mcp"] = ["snapshot"];
  const neutralTools = {
    ...TIDE_ROLE_TOOLS,
    "tide-proposer": [...TIDE_ROLE_TOOLS["tide-proposer"], "snapshot"],
  };
  assert.deepEqual(effectiveMcpTools(neutral, neutralProposer)["playwright-mcp"], ["snapshot"]);
  const neutralRes = validateTideTopology({ rolesManifest: neutral, fleetManifest, roleTools: neutralTools });
  assert.equal(neutralRes.ok, false, "a browser server with a neutral leaf must not pass");
  assert.ok(
    neutralRes.errors.some(
      (e) =>
        e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" &&
        /tide-proposer/.test(e.error) &&
        /playwright-mcp/.test(e.error) &&
        /\(playwright\)/.test(e.error),
    ),
    JSON.stringify(neutralRes.errors),
  );

  // Delivered-face-only shape: the proposer omits `resources.mcpServers`, so
  // no `mcpTools` key names the browser server; the pack default materializes
  // it whole. The declaration-face scan cannot see it, the delivered-face scan
  // must — otherwise that half of the branch is dead and only the WIDEN row
  // (about the omitted list) would remain.
  const inherited = clone(rolesManifest);
  inherited.mcpServers.push({ registryName: "playwright-mcp", allowTools: ["snapshot"] });
  delete inherited.agents.find((a) => a.id === "tide-proposer").resources.mcpServers;
  const inheritedProposer = inherited.agents.find((a) => a.id === "tide-proposer");
  assert.deepEqual(effectiveMcpTools(inherited, inheritedProposer)["playwright-mcp"], ["snapshot"]);
  const inheritedRes = validateTideTopology({ rolesManifest: inherited, fleetManifest });
  assert.equal(inheritedRes.ok, false, "an inherited browser server must not pass");
  assert.ok(
    inheritedRes.errors.some(
      (e) =>
        e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" &&
        /tide-proposer/.test(e.error) &&
        /delivered face server/.test(e.error) &&
        /playwright-mcp/.test(e.error),
    ),
    JSON.stringify(inheritedRes.errors),
  );

  // Green half on real data: the live proposer face has no browser-class tool
  // and the ban does not fire on the untouched pack.
  const live = validateTideTopology({ rolesManifest, fleetManifest });
  assert.equal(
    live.errors.filter((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN").length,
    0,
    "the browser ban fires on the untouched live pack",
  );
  assert.deepEqual(
    [...TIDE_ROLE_TOOLS["tide-proposer"], ...Object.values(rolesManifest.agents.find((a) => a.id === "tide-proposer").resources.mcpTools).flat()]
      .filter((t) => proposerForbiddenTool(t)),
    [],
  );
  assert.deepEqual(
    Object.keys(rolesManifest.agents.find((a) => a.id === "tide-proposer").resources.mcpTools).filter((s) => proposerForbiddenServer(s)),
    [],
  );
});

// The two post-level bans above both sat AFTER the missing-`mcpTools`
// `continue` in the role loop. A proposer whose `resources.mcpTools` was
// omitted therefore read `TIDE_ROLE_MCP_TOOLS_REQUIRED` only - while
// `effectiveMcpTools` really materialized the browser / search server from the
// pack and the role's keep-set. The omission is not a declaration branch to
// skip: it is one of the faces the capability can arrive on.
test("red: the proposer's post-level bans survive an omitted mcpTools narrowing", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  const proposerOf = (manifest) => manifest.agents.find((a) => a.id === "tide-proposer");

  // Browser half: the pack carries the server, the proposer keeps it, and the
  // duty table grants the neutral leaf. Only `mcpTools` is missing.
  const browser = clone(rolesManifest);
  browser.mcpServers.push({ registryName: "playwright-mcp", allowTools: ["snapshot"] });
  const browserProposer = proposerOf(browser);
  browserProposer.resources.mcpServers = [...browserProposer.resources.mcpServers, "playwright-mcp"];
  delete browserProposer.resources.mcpTools;
  const browserTools = {
    ...TIDE_ROLE_TOOLS,
    "tide-proposer": [...TIDE_ROLE_TOOLS["tide-proposer"], "snapshot"],
  };
  assert.deepEqual(
    effectiveMcpTools(browser, browserProposer)["playwright-mcp"],
    ["snapshot"],
    "runtime check: the browser server must really materialize when the narrowing is omitted",
  );
  const browserRes = validateTideTopology({ rolesManifest: browser, fleetManifest, roleTools: browserTools });
  assert.equal(browserRes.ok, false, "an omitted narrowing must not hide a live browser channel");
  assert.ok(
    browserRes.errors.some(
      (e) =>
        e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" &&
        /tide-proposer/.test(e.error) &&
        /playwright-mcp/.test(e.error) &&
        /\(playwright\)/.test(e.error),
    ),
    `a browser server delivered through an omitted narrowing must be booked FORBIDDEN: ${JSON.stringify(browserRes.errors)}`,
  );

  // Search half: same omission, a registry-search server whose leaf name is
  // neutral (`web_search`). Only the server family can identify it.
  const search = clone(rolesManifest);
  search.mcpServers.push({ registryName: "brave-search", allowTools: ["web_search"] });
  const searchProposer = proposerOf(search);
  searchProposer.resources.mcpServers = [...searchProposer.resources.mcpServers, "brave-search"];
  delete searchProposer.resources.mcpTools;
  const searchTools = {
    ...TIDE_ROLE_TOOLS,
    "tide-proposer": [...TIDE_ROLE_TOOLS["tide-proposer"], "web_search"],
  };
  assert.deepEqual(
    effectiveMcpTools(search, searchProposer)["brave-search"],
    ["web_search"],
    "runtime check: the search server must really materialize when the narrowing is omitted",
  );
  const searchRes = validateTideTopology({ rolesManifest: search, fleetManifest, roleTools: searchTools });
  assert.equal(searchRes.ok, false, "an omitted narrowing must not hide a live registry-search channel");
  assert.ok(
    searchRes.errors.some(
      (e) =>
        e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" &&
        /tide-proposer/.test(e.error) &&
        /brave-search/.test(e.error) &&
        /\(brave\)/.test(e.error),
    ),
    `a search server delivered through an omitted narrowing must be booked FORBIDDEN: ${JSON.stringify(searchRes.errors)}`,
  );

  // Green half: the untouched live pack still has no post-level ban.
  const live = validateTideTopology({ rolesManifest, fleetManifest });
  assert.equal(live.ok, true, JSON.stringify(live.errors));
});

// The contract's second clause — "需 registry 新注册的搜索 API（Tavily/Brave 等）"
// — had no judge either. A registry-search server added ONLY to the injected
// duty table read green (nothing materializes), and a server whose allowlist,
// role declaration and injected table all agreed read green too. The guard has
// to key on BOTH the server family and the family-prefixed leaf, never on the
// neutral `web_search` leaf: the platform's own bundled `websearch` MCP ships
// `web_search` / `web_read` and is not "newly registered", so a leaf-prefix-only
// scan would either miss a renamed search server or red a bundled capability.
test("red: the proposer's face carries no registry-search API, even when the pack, the allowlist and the table agree", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  const proposerOf = (manifest) => manifest.agents.find((a) => a.id === "tide-proposer");

  // Detector first, including the two shapes that must stay clean.
  assert.deepEqual([...TIDE_PROPOSER_SEARCH_FAMILIES].sort(), ["brave", "exa", "perplexity", "serpapi", "serper", "tavily"]);
  assert.equal(proposerForbiddenSearchServer("tavily-mcp"), "tavily");
  assert.equal(proposerForbiddenSearchServer("brave-search"), "brave");
  assert.equal(proposerForbiddenSearchServer("websearch"), null, "the bundled platform search server is not a registry-search family");
  assert.equal(proposerForbiddenSearchServer("exa-mcp"), "exa");
  assert.equal(proposerForbiddenSearchServer("exa-search-mcp"), "exa");
  assert.equal(proposerForbiddenSearchServer("example-mcp"), null, "a bare `exa` prefix must not swallow `example`");
  assert.equal(proposerForbiddenSearchTool("tavily_search"), "tavily");
  assert.equal(proposerForbiddenSearchTool("web_search"), null, "the bundled websearch leaf is not a registry-search leaf");

  // Shape (a): a search tool in the injected duty table only. Nothing
  // materializes, so every subset check is satisfied.
  const tableOnly = {
    ...TIDE_ROLE_TOOLS,
    "tide-proposer": [...TIDE_ROLE_TOOLS["tide-proposer"], "tavily_search"],
  };
  const tableRes = validateTideTopology({ rolesManifest, fleetManifest, roleTools: tableOnly });
  assert.equal(tableRes.ok, false, "a table-only search tool must not pass");
  assert.ok(
    tableRes.errors.some(
      (e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /tide-proposer/.test(e.error) && /tavily_search/.test(e.error),
    ),
    JSON.stringify(tableRes.errors),
  );

  // Shape (b): every edit surface agrees — pack server + allowlist + role
  // mcpServers/mcpTools + injected duty table. The leaf name is deliberately
  // neutral (`web_search`), so only the SERVER family can catch it.
  const widened = clone(rolesManifest);
  widened.mcpServers.push({ registryName: "brave-search", allowTools: ["web_search"] });
  const proposer = proposerOf(widened);
  proposer.resources.mcpServers = [...proposer.resources.mcpServers, "brave-search"];
  proposer.resources.mcpTools["brave-search"] = ["web_search"];
  const roleTools = {
    ...TIDE_ROLE_TOOLS,
    "tide-proposer": [...TIDE_ROLE_TOOLS["tide-proposer"], "web_search"],
  };
  const res = validateTideTopology({ rolesManifest: widened, fleetManifest, roleTools });
  assert.equal(res.ok, false, "a proposer registry-search server must not pass even with all four books agreeing");
  assert.ok(
    res.errors.some(
      (e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /tide-proposer/.test(e.error) && /brave-search/.test(e.error) && /\(brave\)/.test(e.error),
    ),
    JSON.stringify(res.errors),
  );
  // The materialized face is the reason: the runtime would really be handed it.
  assert.deepEqual(effectiveMcpTools(widened, proposer)["brave-search"], ["web_search"]);
  // Shapes (c)-(f): each of the four search faces is reachable on its own, so
  // a deleted branch cannot hide behind another branch producing the same row.
  // Every assertion pins the LABEL, which is emitted only by that face.
  const proposerWith = (manifest) => manifest.agents.find((a) => a.id === "tide-proposer");
  const forbiddenRows = (res, needle) =>
    res.errors.filter((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /registry-search/.test(e.error) && needle.test(e.error));
  // Each shape asserts the face label AND that the sibling faces stayed
  // silent — otherwise one over-broad branch could satisfy every shape.
  const assertOnly = (res, label, file) => {
    const rows = forbiddenRows(res, /registry-search/);
    assert.ok(rows.length > 0, `${label} shape produced no search row at all: ${file}`);
    assert.deepEqual(
      [...new Set(rows.map((e) => e.error.replace(/^role '[^']+' /, "").split(" carries ")[0]))],
      [label],
      `${label} shape was booked by the wrong face(s): ${file}`,
    );
  };

  // (c) declaration SERVER only: declared in mcpTools, not kept in
  //     mcpServers → nothing is delivered, so only the declaration face sees it.
  const declaredServer = clone(rolesManifest);
  declaredServer.mcpServers.push({ registryName: "serper-mcp", allowTools: ["search"] });
  const declaredServerProposer = proposerWith(declaredServer);
  declaredServerProposer.resources.mcpTools["serper-mcp"] = ["search"];
  const declaredServerRes = validateTideTopology({
    rolesManifest: declaredServer,
    fleetManifest,
    roleTools: { ...TIDE_ROLE_TOOLS, "tide-proposer": [...TIDE_ROLE_TOOLS["tide-proposer"], "search"] },
  });
  assert.equal(declaredServerRes.ok, false, "a search server declared but not delivered must red");
  assert.ok(
    forbiddenRows(declaredServerRes, /pack declaration server/).some((e) => /serper-mcp/.test(e.error) && /\(serper\)/.test(e.error)),
    JSON.stringify(declaredServerRes.errors),
  );
  assertOnly(declaredServerRes, "pack declaration server", JSON.stringify(declaredServerRes.errors));

  // (d) declaration LEAF only: a clean-named gateway serving a family-prefixed
  //     leaf, declared but not kept → again nothing is delivered.
  const declaredLeaf = clone(rolesManifest);
  declaredLeaf.mcpServers.push({ registryName: "search-gateway", allowTools: ["tavily_search"] });
  const declaredLeafProposer = proposerWith(declaredLeaf);
  declaredLeafProposer.resources.mcpTools["search-gateway"] = ["tavily_search"];
  // The duty face is left untouched on purpose: adding `tavily_search` there
  // would also fire the duty-face face, and this shape must isolate the
  // declaration-leaf one.
  const declaredLeafRes = validateTideTopology({ rolesManifest: declaredLeaf, fleetManifest });
  assert.equal(declaredLeafRes.ok, false, "a family-prefixed leaf declared but not delivered must red");
  assert.ok(
    forbiddenRows(declaredLeafRes, /pack declaration tool/).some((e) => /tavily_search/.test(e.error) && /\(tavily\)/.test(e.error)),
    JSON.stringify(declaredLeafRes.errors),
  );
  assertOnly(declaredLeafRes, "pack declaration tool", JSON.stringify(declaredLeafRes.errors));

  // (e) delivered SERVER only: the role keeps a family-named server with no
  //     mcpTools narrowing, so the pack allowlist applies whole. The pack
  //     declaration (`mcpTools`) never names the server — only delivery does.
  const deliveredServer = clone(rolesManifest);
  deliveredServer.mcpServers.push({ registryName: "serper-mcp", allowTools: ["search"] });
  proposerWith(deliveredServer).resources.mcpServers = [...proposerWith(deliveredServer).resources.mcpServers, "serper-mcp"];
  const deliveredServerRes = validateTideTopology({
    rolesManifest: deliveredServer,
    fleetManifest,
    roleTools: { ...TIDE_ROLE_TOOLS, "tide-proposer": [...TIDE_ROLE_TOOLS["tide-proposer"], "search"] },
  });
  assert.equal(deliveredServerRes.ok, false, "a kept search server with no narrowing must red");
  assert.ok(
    forbiddenRows(deliveredServerRes, /delivered face server/).some((e) => /serper-mcp/.test(e.error)),
    JSON.stringify(deliveredServerRes.errors),
  );
  assertOnly(deliveredServerRes, "delivered face server", JSON.stringify(deliveredServerRes.errors));

  // (f) delivered LEAF only: the kept gateway's whole allowlist materializes a
  //     family-prefixed leaf that the role's mcpTools never names.
  const deliveredLeaf = clone(rolesManifest);
  deliveredLeaf.mcpServers.push({ registryName: "search-gateway", allowTools: ["tavily_search"] });
  proposerWith(deliveredLeaf).resources.mcpServers = [...proposerWith(deliveredLeaf).resources.mcpServers, "search-gateway"];
  // Duty face untouched again: the leaf arrives through materialization (the
  // kept gateway's whole allowlist), which is exactly the face under test.
  const deliveredLeafRes = validateTideTopology({ rolesManifest: deliveredLeaf, fleetManifest });
  assert.equal(deliveredLeafRes.ok, false, "a materialized family-prefixed leaf must red");
  assert.ok(
    forbiddenRows(deliveredLeafRes, /delivered face tool/).some((e) => /tavily_search/.test(e.error)),
    JSON.stringify(deliveredLeafRes.errors),
  );
  assertOnly(deliveredLeafRes, "delivered face tool", JSON.stringify(deliveredLeafRes.errors));

  // Anti-false-positive on the same data: the bundled `websearch` leaf is not
  // judged, so the ban is about NEW registry entries, not about search in
  // general. The other three declaration checks still apply to it — this case
  // only asserts the search ban stays silent.
  const bundled = clone(rolesManifest);
  bundled.mcpServers.push({ registryName: "websearch", allowTools: ["web_search", "web_read"] });
  const bundledProposer = proposerOf(bundled);
  bundledProposer.resources.mcpServers = [...bundledProposer.resources.mcpServers, "websearch"];
  bundledProposer.resources.mcpTools["websearch"] = ["web_search"];
  const bundledRes = validateTideTopology({
    rolesManifest: bundled,
    fleetManifest,
    roleTools: { ...TIDE_ROLE_TOOLS, "tide-proposer": [...TIDE_ROLE_TOOLS["tide-proposer"], "web_search"] },
  });
  assert.equal(
    bundledRes.errors.filter((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /registry-search/.test(e.error)).length,
    0,
    `the bundled websearch server must not be booked as a registry-search family: ${JSON.stringify(bundledRes.errors)}`,
  );

  // Green half on real data: the live proposer face has no registry-search
  // capability and the ban does not fire on the untouched pack.
  const live = validateTideTopology({ rolesManifest, fleetManifest });
  assert.equal(
    live.errors.filter((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /registry-search/.test(e.error)).length,
    0,
    "the registry-search ban fires on the untouched live pack",
  );
  const liveProposer = proposerOf(rolesManifest);
  assert.deepEqual(
    [
      ...TIDE_ROLE_TOOLS["tide-proposer"],
      ...Object.keys(liveProposer.resources.mcpTools),
      ...Object.keys(effectiveMcpTools(rolesManifest, liveProposer)),
    ].filter((name) => proposerForbiddenSearchServer(name) || proposerForbiddenSearchTool(name)),
    [],
  );
});

// The ban names SIX families (`TIDE_PROPOSER_SEARCH_FAMILIES`), but the cases
// above only ever exercised tavily (duty face + a derived leaf), brave (server
// + neutral leaf), serper (declaration server / delivered server) and exa
// (detector). Measured 2026-12-23 with a one-rule-at-a-time mutation: blanking
// the TOOL rule for brave / serper / serpapi / perplexity / exa, or the SERVER
// rule for serpapi / perplexity, left the suite 41/41 and the probe 15/15 —
// five of six families were contract text with no judge behind them. A family
// table that is only judged for its first row is one rename away from
// silently accepting a capability the contract forbids. This case is
// table-driven over the WHOLE family list, so a new family cannot be added to
// the constant without a matching claim here.
test("red: every declared registry-search family is reachable by BOTH detectors (server name and family-prefixed leaf)", () => {
  // Each family's registry spellings. `exa` is the narrow one: a bare prefix
  // would swallow `example`, so its exact shapes are pinned instead.
  const spellings = {
    tavily: { servers: ["tavily-mcp", "tavily"], leaves: ["tavily_search"] },
    brave: { servers: ["brave-search", "brave"], leaves: ["brave_search"] },
    serper: { servers: ["serper-mcp", "serper"], leaves: ["serper_search"] },
    serpapi: { servers: ["serpapi-mcp", "serpapi"], leaves: ["serpapi_search"] },
    perplexity: { servers: ["perplexity-mcp", "perplexity"], leaves: ["perplexity_search"] },
    exa: { servers: ["exa-mcp", "exa-search-mcp", "exa-api"], leaves: ["exa_search", "exa_answer"] },
  };
  // Every family the contract declares must be covered here, so adding a
  // family to the constant reds until this table (and therefore a judge) grows.
  assert.deepEqual(
    Object.keys(spellings).sort(),
    [...TIDE_PROPOSER_SEARCH_FAMILIES].sort(),
    "the family table and this judge's spelling table must name the same families",
  );
  for (const family of TIDE_PROPOSER_SEARCH_FAMILIES) {
    const { servers, leaves } = spellings[family];
    for (const server of servers) {
      assert.equal(proposerForbiddenSearchServer(server), family, `server spelling '${server}' must resolve to family '${family}'`);
    }
    for (const leaf of leaves) {
      assert.equal(proposerForbiddenSearchTool(leaf), family, `leaf spelling '${leaf}' must resolve to family '${family}'`);
    }
  }
  // Anti-false-positive on the same table: near-misses must stay clean, or the
  // judge above could be satisfied by an over-broad prefix instead of by the
  // family it names.
  // Prefix spelling is intentional (`tavilyx` still resolves to tavily), so the
  // clean list names only shapes whose FAMILY is genuinely different.
  for (const clean of ["websearch", "example-mcp", "brasserie-mcp", "exactly-not-a-search"]) {
    assert.equal(proposerForbiddenSearchServer(clean), null, `'${clean}' must not be booked as a registry-search server`);
  }
  for (const clean of ["web_search", "web_read", "example_search", "search_tavily"]) {
    assert.equal(proposerForbiddenSearchTool(clean), null, `'${clean}' must not be booked as a registry-search leaf`);
  }
});

// The browser ban's families must stay reachable one at a time. Measured
// 2026-12-23: blanking the `ego` entry left the suite green, so the table got
// this driven case. Same measurement one round later on the family LIST: the
// platform's own starter registry (`market-starters.json`) files `puppeteer`
// under `category: "Browser"`, and the original three-prefix table did not
// match it — with the pack allowlist, the role `mcpServers` / `mcpTools`, and
// the injected duty table all agreeing, the validator returned
// `ok=true codes=[]` while `effectiveMcpTools` really delivered
// `{"puppeteer": ["snapshot"]}`. Keeping the spelling table equal to the
// constant is what makes a new family judge-able: adding a prefix reds here
// until its spellings and the clean list are re-argued.
test("red: every browser-class prefix is reachable, including the ego lane", () => {
  const spellings = {
    playwright: ["playwright", "playwright-mcp", "Playwright_MCP"],
    puppeteer: ["puppeteer", "puppeteer-mcp", "Puppeteer_MCP"],
    selenium: ["selenium", "selenium-mcp", "Selenium_Grid"],
    webdriver: ["webdriver", "webdriver-mcp", "webdriver_io"],
    chromium: ["chromium", "chromium-mcp"],
    chrome: ["chrome", "chrome-devtools", "Chrome_MCP"],
    browser: ["browser", "browser-use", "browser_snapshot"],
    ego: ["ego", "ego-browser", "ego_lite"],
  };
  assert.deepEqual(
    Object.keys(spellings).sort(),
    [...TIDE_PROPOSER_FORBIDDEN_PREFIXES].sort(),
    "the browser prefix table and this judge's spelling table must name the same families",
  );
  for (const family of TIDE_PROPOSER_FORBIDDEN_PREFIXES) {
    for (const name of spellings[family]) {
      assert.equal(proposerForbiddenTool(name), family, `'${name}' must resolve to browser family '${family}'`);
      assert.equal(proposerForbiddenServer(name), family, `server '${name}' must resolve to browser family '${family}'`);
    }
  }
  // `browserless-docs` is deliberately absent: it starts with the `browser`
  // prefix, and the contract books by PREFIX, so it is a hit by design. Same
  // for `chrome-tools` / `headless-chrome`: the ban is post-level, so a
  // chrome-shaped name is a hit whether or not the tool is "only" a devtools
  // helper — the clean list must not quietly excuse a family it now names.
  for (const clean of ["fd-memory", "websearch", "headless-docs", "example-mcp"]) {
    assert.equal(proposerForbiddenServer(clean), null, `'${clean}' must not be booked as a browser server`);
  }
});

// The browser family list is a hand-kept table, so nothing in the suite above
// would notice a browser product the platform ALREADY ships. Measured
// 2026-12-23: `market-starters.json` (tracked in this repo) files `puppeteer`
// under `category: "Browser"`, the original three-prefix table did not match
// it, and a four-book-consistent proposer face returned `ok=true codes=[]`
// while `effectiveMcpTools` really delivered `{"puppeteer": ["snapshot"]}`.
// This case anchors the family list to that registry: every Browser-category
// starter must be booked, and the registry-named one must red on a face where
// every book agrees.
test("red: every Browser-category starter in the platform registry is booked by the browser ban", () => {
  const starters = JSON.parse(fs.readFileSync(path.join(REPO, "market-starters.json"), "utf8"));
  const browserStarters = (starters?.mcpServers ?? []).filter((m) => m?.category === "Browser");
  assert.ok(
    browserStarters.length > 0,
    "market-starters.json names no Browser-category server — the registry anchor would be vacuous",
  );
  const unmatched = browserStarters.filter((m) => !proposerForbiddenServer(m.name) && !proposerForbiddenTool(m.name));
  assert.deepEqual(
    unmatched.map((m) => m.name),
    [],
    "every Browser-category starter must resolve to a browser family",
  );
});

// The registry anchor above is a table check; this half proves the ban reaches
// the validator on the registry-named family, with every book agreeing.
test("red: a registry-named browser starter still reds when all four books agree", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  const starters = JSON.parse(fs.readFileSync(path.join(REPO, "market-starters.json"), "utf8"));
  const registryName = (starters?.mcpServers ?? []).find((m) => m?.category === "Browser")?.name;
  assert.equal(typeof registryName, "string", "the starter registry names no Browser-category server");

  const planted = clone(rolesManifest);
  planted.mcpServers.push({ registryName, allowTools: ["snapshot"] });
  const proposer = planted.agents.find((a) => a.id === "tide-proposer");
  proposer.resources.mcpServers = [...proposer.resources.mcpServers, registryName];
  proposer.resources.mcpTools[registryName] = ["snapshot"];
  // Runtime half first: the leaf REALLY arrives, so the red below is about a
  // delivered capability, not a declaration the validator happens to see.
  assert.deepEqual(
    effectiveMcpTools(planted, proposer)[registryName],
    ["snapshot"],
    "runtime check: the registry-named browser starter must materialize",
  );
  const books = {
    ...TIDE_ROLE_TOOLS,
    "tide-proposer": [...TIDE_ROLE_TOOLS["tide-proposer"], "snapshot"],
  };
  const res = validateTideTopology({ rolesManifest: planted, fleetManifest, roleTools: books });
  assert.equal(res.ok, false, `a four-book-consistent '${registryName}' face must not pass`);
  assert.ok(
    res.errors.some(
      (e) =>
        e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" &&
        /tide-proposer/.test(e.error) &&
        new RegExp(registryName).test(e.error),
    ),
    `no FORBIDDEN naming the registry browser starter '${registryName}': ${JSON.stringify(res.errors)}`,
  );

  // Green half: the live pack carries no registry-named browser starter.
  assert.equal(validateTideTopology({ rolesManifest, fleetManifest }).ok, true);
});

// The browser ban has one face no case could see: a browser leaf DECLARED in
// `resources.mcpTools` on a clean-named server, where the role does not keep
// that server. Nothing materializes (so the delivered-face scan is silent) and
// the server name is neutral (so the declaration-SERVER scan is silent), but
// the pack has still promised the proposer a browser capability. Measured
// 2026-12-23: deleting the `["pack declaration", ...]` entry from the faces
// list left the suite 41/41 and the probe 15/15 green.
test("red: a browser leaf declared on a clean-named server is still the proposer's promise", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  const declared = clone(rolesManifest);
  declared.mcpServers.push({ registryName: "acme-gateway", allowTools: ["browser_snapshot"] });
  const proposer = declared.agents.find((a) => a.id === "tide-proposer");
  proposer.resources.mcpTools["acme-gateway"] = ["browser_snapshot"];
  // Runtime half: nothing is delivered on this shape, so the delivered face
  // cannot be the judge — the declaration is the whole promise.
  assert.equal(
    effectiveMcpTools(declared, proposer)["acme-gateway"],
    undefined,
    "runtime check: this shape must NOT materialize, otherwise it would be judging the delivered face",
  );
  const res = validateTideTopology({ rolesManifest: declared, fleetManifest });
  assert.equal(res.ok, false, "a declared browser leaf on a clean server must not pass");
  assert.ok(
    res.errors.some(
      (e) =>
        e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" &&
        /tide-proposer/.test(e.error) &&
        /pack declaration/.test(e.error) &&
        /browser_snapshot/.test(e.error) &&
        /\(browser\)/.test(e.error),
    ),
    `no declaration-face FORBIDDEN for the browser leaf: ${JSON.stringify(res.errors)}`,
  );

  // Search half: same shape, one family-prefixed leaf on a clean server.
  const searchDeclared = clone(rolesManifest);
  searchDeclared.mcpServers.push({ registryName: "acme-gateway", allowTools: ["perplexity_search"] });
  const searchProposer = searchDeclared.agents.find((a) => a.id === "tide-proposer");
  searchProposer.resources.mcpTools["acme-gateway"] = ["perplexity_search"];
  assert.equal(effectiveMcpTools(searchDeclared, searchProposer)["acme-gateway"], undefined);
  const searchRes = validateTideTopology({ rolesManifest: searchDeclared, fleetManifest });
  assert.equal(searchRes.ok, false, "a declared registry-search leaf on a clean server must not pass");
  assert.ok(
    searchRes.errors.some(
      (e) =>
        e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" &&
        /tide-proposer/.test(e.error) &&
        /pack declaration/.test(e.error) &&
        /perplexity_search/.test(e.error) &&
        /\(perplexity\)/.test(e.error),
    ),
    `no declaration-face FORBIDDEN for the search leaf: ${JSON.stringify(searchRes.errors)}`,
  );

  // Green half: the live pack declares neither.
  assert.equal(validateTideTopology({ rolesManifest, fleetManifest }).ok, true);
});

// The home server's allowlist is where a leaf first appears. The `blueprint_*`
// half of that scan is judged by "the blueprint face is exactly one read-only
// leaf", but the NEUTRAL half — a non-blueprint leaf (e.g. `memory_query`)
// riding the blueprint face — had no judge: measured 2026-12-23, deleting the
// non-blueprint branch left the suite 41/41 and the probe 15/15.
test("red: a non-blueprint leaf on the blueprint face is part of that face", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  const homeOf = (m) => m.mcpServers.find((s) => s.registryName === "blueprint-author");

  // Shape A: allowlist only. No role narrows it, so the server layer is the
  // only face that can see it.
  const allowlistOnly = clone(rolesManifest);
  homeOf(allowlistOnly).allowTools.push("memory_query");
  const allowlistRes = validateTideTopology({ rolesManifest: allowlistOnly, fleetManifest });
  assert.equal(allowlistRes.ok, false, "a neutral leaf on the home allowlist must not pass");
  assert.ok(
    allowlistRes.errors.some(
      (e) =>
        e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" &&
        /server 'blueprint-author' allowlist/.test(e.error) &&
        /non-blueprint tool 'memory_query'/.test(e.error),
    ),
    JSON.stringify(allowlistRes.errors),
  );
  assert.ok(
    !allowlistRes.errors.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /role '/.test(e.error)),
    `a server-only widening must not invent a role row: ${JSON.stringify(allowlistRes.errors)}`,
  );

  // Shape B: every book agrees — home allowlist, proposer narrowing, injected
  // duty table. The runtime really hands the neutral leaf over (otherwise the
  // judgment below would pin nothing).
  const widened = clone(rolesManifest);
  homeOf(widened).allowTools.push("memory_write_page");
  const proposer = widened.agents.find((a) => a.id === "tide-proposer");
  proposer.resources.mcpTools["blueprint-author"] = ["blueprint_drafts_list", "memory_write_page"];
  assert.deepEqual(
    effectiveMcpTools(widened, proposer)["blueprint-author"],
    ["blueprint_drafts_list", "memory_write_page"],
    "runtime check: the neutral leaf must really materialize on the blueprint face",
  );
  const widenedRes = validateTideTopology({ rolesManifest: widened, fleetManifest });
  assert.equal(widenedRes.ok, false, "a neutral leaf materialized on the blueprint face must not pass");
  assert.ok(
    widenedRes.errors.some(
      (e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /non-blueprint tool 'memory_write_page'/.test(e.error),
    ),
    JSON.stringify(widenedRes.errors),
  );

  // Green half: the live home allowlist carries exactly the one leaf.
  const live = validateTideTopology({ rolesManifest, fleetManifest });
  assert.equal(live.ok, true, JSON.stringify(live.errors));
  assert.deepEqual(homeOf(rolesManifest).allowTools, ["blueprint_drafts_list"]);
});

// The home server's allowlist is a NAME LIST only while it exists. A pack may
// declare `fullSurface: true` (schema-valid, requires a reason) or simply omit
// `allowTools`, and `effectiveMcpTools` then treats the server as unpinned —
// the role's narrowing decides. Measured 2026-12-23 on a clean export of the
// live pack: with `blueprint-author` unpinned and the proposer narrowing onto
// `["blueprint_drafts_list", "memory_query"]`, both leaves really materialized
// while the validator booked no server-layer row and no row for the neutral
// leaf — the "blueprint face is exactly one leaf" rule had no judge on the
// shape that removes the allowlist entirely. R2 bans the extra leaf from
// "pack 的 server 清单本身"; an unpinned entry is that list's strongest form.
test("red: an unpinned blueprint-author entry (fullSurface or no allowTools) is the same face", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  const homeOf = (m) => m.mcpServers.find((s) => s.registryName === "blueprint-author");
  const unpinned = [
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
  for (const [label, mutate] of unpinned) {
    // Shape A: the entry is unpinned but NO role keeps it. Nothing materializes,
    // so this is a declaration-layer defect: the judgment must still name it.
    const declared = clone(rolesManifest);
    mutate(homeOf(declared));
    const proposer = declared.agents.find((a) => a.id === "tide-proposer");
    proposer.resources.mcpServers = proposer.resources.mcpServers.filter((s) => s !== "blueprint-author");
    delete proposer.resources.mcpTools["blueprint-author"];
    for (const agent of declared.agents) {
      assert.ok(
        !JSON.stringify(effectiveMcpTools(declared, agent)).includes("blueprint_save"),
        `runtime check (${label}): no write face may materialize when nobody keeps the home server`,
      );
    }
    const declaredRes = validateTideTopology({ rolesManifest: declared, fleetManifest });
    assert.equal(declaredRes.ok, false, `${label}: an unpinned home entry must not pass even when undeclared by roles`);
    assert.ok(
      declaredRes.errors.some(
        (e) =>
          e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" &&
          /blueprint-author/.test(e.error) &&
          /unpinned/i.test(e.error),
      ),
      `${label}: no server-layer FORBIDDEN naming the unpinned home entry: ${JSON.stringify(declaredRes.errors)}`,
    );

    // Shape B: the same entry with the proposer's narrowing widened. The write
    // face and the neutral memory leaf really arrive; both must be booked.
    const widened = clone(rolesManifest);
    mutate(homeOf(widened));
    const widenedProposer = widened.agents.find((a) => a.id === "tide-proposer");
    widenedProposer.resources.mcpTools["blueprint-author"] = [
      "blueprint_drafts_list",
      "blueprint_save",
      "memory_query",
    ];
    assert.deepEqual(
      effectiveMcpTools(widened, widenedProposer)["blueprint-author"],
      ["blueprint_drafts_list", "blueprint_save", "memory_query"],
      `${label}: runtime check — the unpinned entry must really hand over every narrowed leaf`,
    );
    const widenedRes = validateTideTopology({ rolesManifest: widened, fleetManifest });
    assert.equal(widenedRes.ok, false, `${label}: an unpinned home entry widened by role must not pass`);
    assert.ok(
      widenedRes.errors.some(
        (e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /blueprint_save/.test(e.error),
      ),
      `${label}: the write leaf was not booked FORBIDDEN: ${JSON.stringify(widenedRes.errors)}`,
    );
    assert.ok(
      widenedRes.errors.some(
        (e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /memory_query/.test(e.error),
      ),
      `${label}: the neutral leaf was not booked FORBIDDEN: ${JSON.stringify(widenedRes.errors)}`,
    );

    // Shape C: a SHADOWED unpinned entry (declared before the clean one). The
    // runtime keeps the clean entry, so nothing materializes — but R2 judges
    // the pack's server list itself, and a shadowed unpinned entry promises
    // the whole face. The copy must be shallow-cloned, or mutating it would
    // also unpin the surviving entry.
    const shadowed = clone(rolesManifest);
    shadowed.mcpServers = [{ ...homeOf(shadowed) }, ...shadowed.mcpServers];
    mutate(shadowed.mcpServers[0]);
    const shadowProposer = shadowed.agents.find((a) => a.id === "tide-proposer");
    assert.deepEqual(
      effectiveMcpTools(shadowed, shadowProposer)["blueprint-author"],
      ["blueprint_drafts_list"],
      `${label}: runtime check — the shadowed entry must not be the one that wins`,
    );
    const shadowRes = validateTideTopology({ rolesManifest: shadowed, fleetManifest });
    assert.equal(shadowRes.ok, false, `${label}: a shadowed unpinned entry must not pass`);
    assert.ok(
      shadowRes.errors.some(
        (e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /blueprint-author/.test(e.error) && /unpinned/i.test(e.error),
      ),
      `${label}: no server-layer FORBIDDEN naming the shadowed unpinned entry: ${JSON.stringify(shadowRes.errors)}`,
    );
  }

  // Green half: the live home entry keeps the one-leaf allowlist, so the new
  // branch does not fire on the untouched pack.
  const live = validateTideTopology({ rolesManifest, fleetManifest });
  assert.equal(live.ok, true, JSON.stringify(live.errors));
  assert.deepEqual(homeOf(rolesManifest).allowTools, ["blueprint_drafts_list"]);
});

test("red: pipeline mode and undeclared harness are rejected", { skip: PACK_SKIP }, () => {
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

test("flotilla harness shapes are accepted at the DECLARATION gate; execute gate stays honest", { skip: PACK_SKIP }, () => {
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

test("red: an undeclared flotilla profile is rejected", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  const r = clone(rolesManifest);
  r.agents.find((a) => a.id === "tide-implementer").serving.harness = "flotilla:nonexistent-profile";
  const res = validateTideTopology({ rolesManifest: r, fleetManifest });
  assert.equal(res.ok, false);
  assert.ok(codes(res).includes("TIDE_HARNESS_NOT_DECLARED"), JSON.stringify(res.errors));
});

test("red: a role mapped into two runtime presets breaks the collapse", { skip: PACK_SKIP }, () => {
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

test("readTidePackInputs: the repo packs it reads are the ones the validator judges", { skip: PACK_SKIP }, () => {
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
const FACE_BY_ROLE = Object.freeze({
  "tide-dispatch": "orchestrate",
  "tide-proposer": "docs",
  "tide-implementer": "code",
  "tide-reviewer": "review",
  "tide-verifier": "verify",
  "tide-steward": "merge",
  // 第七岗（ops-break-glass-operator）：运维岗只读+诊断面，无产品代码写权。
  "tide-operator": "docs",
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
  // The reviewer's declared set IS its duty face: the verdict page needs one
  // write, and the topology grants exactly that — nowhere to silently inherit.
  const reviewer = roles.agents.find((a) => a.id === "tide-reviewer");
  assert.deepEqual(
    [...effectiveMcpTools(roles, reviewer)["fd-memory"]].sort(),
    [...TIDE_ROLE_TOOLS["tide-reviewer"]].sort(),
  );
});

test("pack: the proposer's blueprint face is one read-only leaf, and only the proposer has it", { skip: PACK_SKIP }, () => {
  const roles = JSON.parse(fs.readFileSync(ROLES, "utf8"));
  const proposer = roles.agents.find((a) => a.id === "tide-proposer");
  const effective = effectiveMcpTools(roles, proposer);
  assert.deepEqual(Object.keys(effective).sort(), ["blueprint-author", "fd-memory"]);
  assert.deepEqual(effective["blueprint-author"], ["blueprint_drafts_list"]);
  const proposerFace = TIDE_ROLE_TOOLS["tide-proposer"];
  assert.ok(proposerFace.includes("blueprint_drafts_list"));
  // 契约原文是「该岗的蓝图面 MUST 恰为这一条工具」——只断言 includes + 两个
  // 写面工具名会漏掉第三种 blueprint 叶（如 blueprint_export）：两书同时加它
  // 时 effective 那条会红，但判词只指 pack 面；只加 duty face 时更是只有粗判
  // `real tide packs validate` 的 TIDE_ROLE_MCP_TOOLS_REQUIRED 会红。把蓝图
  // 子集本身钉死成一条，判红能直接点名「多出来的那一条」。
  assert.deepEqual(
    proposerFace.filter((t) => t.startsWith("blueprint_")),
    ["blueprint_drafts_list"],
    "proposer duty face blueprint subset must be exactly the one read-only leaf",
  );
  // The duty face is the SECOND of the three faces this Requirement covers
  // (duty face / pack declaration / serialized grant). The serialized scan
  // below only sees the pack's materialized set, so a write leaf added to the
  // duty face alone would surface as the coarse `real tide packs validate` red
  // (TIDE_ROLE_MCP_TOOLS_REQUIRED) and nothing here — pin it at the face.
  for (const banned of ["blueprint_save", "blueprint_validate"]) {
    assert.ok(!proposerFace.includes(banned), `proposer duty face must not carry the write face ${banned}`);
  }
  assert.deepEqual([...effective["fd-memory"]].sort(), ["memory_query", "memory_read_page", "memory_write_page"]);
  // Filing a change reads a draft; it never saves or validates one.
  const serialized = JSON.stringify(effective);
  for (const banned of ["blueprint_save", "blueprint_validate"]) {
    assert.ok(!serialized.includes(banned), `proposer must not get the write face ${banned}`);
  }
  // Blueprint access is a proposer-only read face: EVERY other role — roster or
  // not — stays on the memory server alone (their duty faces never name
  // blueprint tools). Both halves are asserted — the duty face itself, not only
  // the pack's materialized declaration: a grant added to TIDE_ROLE_TOOLS for
  // another role must red here even before any pack declares it. A role outside
  // TIDE_PERMISSION_ROLES has no duty face to compare (the roster is red
  // elsewhere as TIDE_ROLE_MISSING), but it must still not be handed the leaf,
  // so that shape gets its own named assertion instead of a TypeError on an
  // undefined table entry.
  for (const agent of roles.agents.filter((a) => a.id !== "tide-proposer")) {
    const agentEffective = effectiveMcpTools(roles, agent);
    const roster = TIDE_PERMISSION_ROLES.includes(agent.id);
    if (roster) {
      assert.deepEqual(Object.keys(agentEffective), ["fd-memory"], agent.id);
      assert.deepEqual(
        [...TIDE_ROLE_TOOLS[agent.id]].sort(),
        ["memory_query", "memory_read_page", "memory_write_page"],
        `${agent.id} duty face gained a non-memory leaf`,
      );
    }
    assert.ok(
      !JSON.stringify(agentEffective).includes("blueprint_"),
      `${agent.id}${roster ? "" : " (outside TIDE_PERMISSION_ROLES)"} carries a blueprint leaf`,
    );
  }
});

// R1 S2's "every role, roster or not" half has a second face the role loop
// used to skip: any pack agent outside TIDE_PERMISSION_ROLES hit `continue`
// before the blueprint checks ran, so it was never judged for the leaf even
// when it really received it. Measured 2026-12-23 on the live pack: renaming
// `tide-verifier` to `tide-ghost` and narrowing it onto
// `blueprint-author: ["blueprint_drafts_list"]` delivered the leaf, and the
// validator returned only `TIDE_ROLE_MISSING` — a row about the absent
// verifier, not about who received the capability. Renaming the proposer
// itself behaves the same way. The spec says that half MUST NOT be skipped
// just because the role is outside the roster.
test("red: a non-roster role carrying a blueprint leaf is booked, not skipped", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();

  // Shape A: an unknown role takes the leaf on the live pack's home server.
  const planted = clone(rolesManifest);
  const ghost = planted.agents.find((a) => a.id === "tide-verifier");
  ghost.id = "tide-ghost";
  ghost.resources.mcpServers = ["fd-memory", "blueprint-author"];
  ghost.resources.mcpTools = {
    "fd-memory": ["memory_query", "memory_read_page", "memory_write_page"],
    "blueprint-author": ["blueprint_drafts_list"],
  };
  assert.deepEqual(
    effectiveMcpTools(planted, ghost)["blueprint-author"],
    ["blueprint_drafts_list"],
    "runtime check: the non-roster role really receives the leaf",
  );
  const plantedRes = validateTideTopology({ rolesManifest: planted, fleetManifest });
  assert.equal(plantedRes.ok, false, "a non-roster role carrying the leaf must not pass");
  assert.ok(
    plantedRes.errors.some(
      (e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /tide-ghost/.test(e.error) && /blueprint_drafts_list/.test(e.error),
    ),
    JSON.stringify(plantedRes.errors),
  );

  // Shape B: the proposer itself renamed. The roster then lacks a proposer
  // (TIDE_ROLE_MISSING), and the renamed role is the only holder of the leaf.
  // The exclusivity rule keys on the role id, so this shape must red on the
  // leaf too — the missing-role row alone says nothing about the delivery.
  const renamed = clone(rolesManifest);
  renamed.agents.find((a) => a.id === "tide-proposer").id = "tide-ghost";
  const ghostProposer = renamed.agents.find((a) => a.id === "tide-ghost");
  assert.deepEqual(
    effectiveMcpTools(renamed, ghostProposer)["blueprint-author"],
    ["blueprint_drafts_list"],
    "runtime check: the renamed proposer still receives the leaf",
  );
  const renamedRes = validateTideTopology({ rolesManifest: renamed, fleetManifest });
  assert.equal(renamedRes.ok, false, "a renamed proposer must still be judged by role id");
  assert.ok(
    renamedRes.errors.some(
      (e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /tide-ghost/.test(e.error) && /blueprint_drafts_list/.test(e.error),
    ),
    JSON.stringify(renamedRes.errors),
  );

  // Green half: the untouched live pack has no non-roster role at all.
  const live = validateTideTopology({ rolesManifest, fleetManifest });
  assert.equal(live.ok, true, JSON.stringify(live.errors));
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

// A validator that THROWS on its input books nothing: the caller records "could
// not judge", not "red", and every MCP row in the same verdict is lost with it.
// The post-level ban read `resources.toolFace` through the MATERIALIZER
// (`toolFaceRules`), which throws by design on an unknown name — so measured
// 2026-12-23, a proposer declaring `toolFace: "web-browser"` (or `"playwright"`)
// crashed `validateTideTopology` with `TOOL_FACE_UNKNOWN` instead of judging the
// built-in half of its face. The publish-time enum is a different gate on a
// different input; the validator is handed staged copies and raw manifests.
test("red: an unresolvable built-in tool face is booked, never thrown out of the validator", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();

  // Green half on real data: the live proposer's face resolves, so the new row
  // cannot be firing by accident.
  const live = validateTideTopology({ rolesManifest, fleetManifest });
  assert.equal(live.ok, true, JSON.stringify(live.errors));
  assert.ok(!live.errors.some((e) => e.code === "TIDE_ROLE_TOOL_FACE_UNKNOWN"), JSON.stringify(live.errors));
  assert.notEqual(resolveToolFace(rolesManifest.agents.find((a) => a.id === "tide-proposer").resources.toolFace), null);

  for (const face of ["web-browser", "playwright"]) {
    // The materializer still refuses the name — that is why the ban must resolve
    // the face instead of calling it directly.
    assert.throws(() => toolFaceRules(face), /unknown toolFace/);
    assert.equal(resolveToolFace(face), null, `${face}: the ban's resolver must not throw`);

    const m = clone(rolesManifest);
    m.agents.find((a) => a.id === "tide-proposer").resources.toolFace = face;
    let res = null;
    assert.doesNotThrow(() => {
      res = validateTideTopology({ rolesManifest: m, fleetManifest });
    }, `${face}: the validator must return a verdict, not throw`);
    assert.equal(res.ok, false, `${face}: an unresolvable built-in face must not read green`);
    assert.ok(
      res.errors.some(
        (e) =>
          e.code === "TIDE_ROLE_TOOL_FACE_UNKNOWN" &&
          /tide-proposer/.test(e.error) &&
          e.error.includes(`'${face}'`) &&
          /not one of/.test(e.error),
      ),
      `${face}: no row naming the unreadable built-in face: ${JSON.stringify(res.errors)}`,
    );
    // The rest of the verdict survives: an exception used to take every row with it.
    assert.ok(
      !res.errors.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN"),
      `${face}: the untouched MCP face must not be dragged red by this row: ${JSON.stringify(res.errors)}`,
    );
  }
});

// The sibling case above closes the STRING half: a face name the rules table
// cannot resolve used to throw (or, before the resolver, kill the verdict). The
// TYPE half was still open: the guard read `typeof toolFace === "string"`, so a
// non-string declaration was indistinguishable from "no face declared" and the
// verdict came back clean. Measured 2026-12-24 on the clean export of the live
// pack (`git archive HEAD`, manifest sha256 `90065df2b165`): `resources.toolFace
// = 42` on the proposer returned `ok=true codes=[]`. The publish gate books the
// shape (`lib/pack-manifest.js:2724`), but this validator is handed staged
// copies and raw manifests, and its own Scenario bans every value outside the six
// faces — not only the string ones.
test("red: a declared built-in tool face that is not a string is booked, never read as absent", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  const proposerOf = (m) => m.agents.find((a) => a.id === "tide-proposer");

  // Green half on real data: the live face is a resolvable string, so the rows
  // below cannot be firing by accident.
  assert.equal(typeof proposerOf(rolesManifest).resources.toolFace, "string");
  const live = validateTideTopology({ rolesManifest, fleetManifest });
  assert.equal(live.ok, true, JSON.stringify(live.errors));

  // Negative control: NOT declaring a face is a different axis and must stay
  // clean — otherwise this guard would red every role that simply has none.
  const absent = clone(rolesManifest);
  delete proposerOf(absent).resources.toolFace;
  const absentRes = validateTideTopology({ rolesManifest: absent, fleetManifest });
  assert.ok(
    !absentRes.errors.some((e) => e.code === "TIDE_ROLE_TOOL_FACE_UNKNOWN"),
    `an absent built-in face must not be booked: ${JSON.stringify(absentRes.errors)}`,
  );

  for (const [label, face] of [
    ["42", 42],
    ["{ name: 'docs' }", { name: "docs" }],
    ["['docs']", ["docs"]],
    ["''", ""],
  ]) {
    const m = clone(rolesManifest);
    proposerOf(m).resources.toolFace = face;
    let res = null;
    assert.doesNotThrow(() => {
      res = validateTideTopology({ rolesManifest: m, fleetManifest });
    }, `${label}: the validator must return a verdict, not throw`);
    assert.equal(res.ok, false, `${label}: an unreadable built-in face must not read green`);
    const row = res.errors.find((e) => e.code === "TIDE_ROLE_TOOL_FACE_UNKNOWN");
    assert.ok(row, `${label}: no TIDE_ROLE_TOOL_FACE_UNKNOWN row: ${JSON.stringify(res.errors)}`);
    assert.match(row.error, /tide-proposer/, `${label}: the row must name the role`);
    assert.match(row.error, /not one of (code|docs|merge|orchestrate|review|verify)/, `${label}: the row must name the legal faces`);
    // The MCP half of the same verdict must survive the malformed face.
    assert.ok(
      !res.errors.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN"),
      `${label}: the untouched MCP face must not be dragged red: ${JSON.stringify(res.errors)}`,
    );
  }
});

// The Scenario's third clause — "同一次判词里的其余行（MCP 面）不得被异常或该行吞掉" —
// had no judge. Measured 2026-12-24: replacing the `else` branch in
// `proposerFaceViolations` with `{ rows.push(...); return rows; }` (swallowing
// the browser / search scans that follow) left this suite 54/54 green, because
// every unreadable-face case declares no browser or search server and every
// browser case declares a resolvable face — the two halves were only ever judged
// in SEPARATE verdicts. A single verdict carrying both shapes is the only thing
// that can notice the swallow.
test("red: an unreadable built-in face must not swallow the rest of the same verdict", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  const m = clone(rolesManifest);
  // Shape A — the unreadable built-in face (the row that must not eat the rest).
  m.agents.find((a) => a.id === "tide-proposer").resources.toolFace = 42;
  // Shape B — a browser-class server on the DECLARATION face, the channel only
  // the post-level ban can see (nothing is delivered for it).
  m.mcpServers.push({ registryName: "playwright-mcp", allowTools: ["snapshot"] });
  m.agents.find((a) => a.id === "tide-proposer").resources.mcpTools["playwright-mcp"] = ["snapshot"];

  const res = validateTideTopology({ rolesManifest: m, fleetManifest });
  const codesSeen = res.errors.map((e) => e.code);
  assert.equal(res.ok, false, JSON.stringify(res.errors));
  assert.ok(
    res.errors.some((e) => e.code === "TIDE_ROLE_TOOL_FACE_UNKNOWN" && /tide-proposer/.test(e.error) && e.error.includes("42")),
    `the unreadable face lost its own row: ${JSON.stringify(codesSeen)}`,
  );
  assert.ok(
    res.errors.some(
      (e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /pack declaration server/.test(e.error) && /playwright-mcp/.test(e.error),
    ),
    `the unreadable face swallowed the browser row from the same verdict: ${JSON.stringify(codesSeen)}`,
  );

  // Green half: the same browser shape WITHOUT the malformed face still books
  // its row — this case must be firing on the swallow, not on the browser half.
  const clean = clone(m);
  delete clean.agents.find((a) => a.id === "tide-proposer").resources.toolFace;
  const cleanRes = validateTideTopology({ rolesManifest: clean, fleetManifest });
  assert.ok(
    !cleanRes.errors.some((e) => e.code === "TIDE_ROLE_TOOL_FACE_UNKNOWN"),
    `an absent face must stay clean: ${JSON.stringify(cleanRes.errors)}`,
  );
  assert.ok(
    cleanRes.errors.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /playwright-mcp/.test(e.error)),
    `the browser row must survive on its own: ${JSON.stringify(cleanRes.errors)}`,
  );
});

// The browser ban has three declaration faces and the delivered face. The
// delivered half and the declaration-plus-delivery half each have a case; the
// DECLARATION-ONLY half (the proposer's `mcpTools` names a browser server it
// does not keep) had none — measured 2026-12-23, deleting the declaration scan
// left the suite 50/50 green. It is a dead channel at runtime, so the row can
// only come from the declaration face, and nothing else proves it still does.
test("red: a browser server named only by the proposer's declaration is still booked", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  const m = clone(rolesManifest);
  m.mcpServers.push({ registryName: "playwright-mcp", allowTools: ["snapshot"] });
  const proposer = m.agents.find((a) => a.id === "tide-proposer");
  // Named in the narrowing, NOT kept in `resources.mcpServers`.
  proposer.resources.mcpTools["playwright-mcp"] = ["snapshot"];
  assert.ok(!proposer.resources.mcpServers.includes("playwright-mcp"));
  // Runtime check: nothing is delivered, so this row is the declaration face's
  // alone — a delivered-face scan (or the WIDEN/REQUIRED rows) cannot stand in.
  assert.equal(
    effectiveMcpTools(m, proposer)["playwright-mcp"],
    undefined,
    "runtime check: a narrowing the role does not keep delivers no tool",
  );
  const res = validateTideTopology({ rolesManifest: m, fleetManifest });
  assert.equal(res.ok, false);
  assert.ok(
    res.errors.some(
      (e) =>
        e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" &&
        /tide-proposer/.test(e.error) &&
        /pack declaration server/.test(e.error) &&
        /playwright-mcp/.test(e.error) &&
        /\(playwright\)/.test(e.error),
    ),
    JSON.stringify(res.errors),
  );
  assert.ok(
    !res.errors.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /delivered face server/.test(e.error)),
    `nothing is delivered, so no delivered-face row may be invented: ${JSON.stringify(res.errors)}`,
  );

  // Green half: the live proposer declaration names no browser-class server.
  const liveProposer = rolesManifest.agents.find((a) => a.id === "tide-proposer");
  assert.deepEqual(Object.keys(liveProposer.resources.mcpTools).filter((s) => proposerForbiddenServer(s)), []);
  const live = validateTideTopology({ rolesManifest, fleetManifest });
  assert.equal(live.ok, true, JSON.stringify(live.errors));
});

// ── CLI-verb duty: review-state / admit·merge·archive (merge-steward-lane 2.2/3.1)
//
// The verbs these two lanes gain are `tide` CLI verbs, not MCP leaves, so they
// are NOT in TIDE_ROLE_TOOLS (adding them there fires WIDEN + REQUIRED at once —
// the measured reason 2.2 first reported blocked). Their double book is
// TIDE_ROLE_CLI_VERBS (platform) x `resources.cliVerbs` (pack, cross-repo).
// Today the pack half is outstanding: the gate must SAY so (pending), never
// pretend it passed, and must go red the moment either side drifts.
const { TIDE_COMMANDS } = await import("../scripts/tide.mjs");
const { TIDE_ROLE_CLI_VERBS, validateRoleCliVerbs, packCliVerbsOf } = await import("./tide-topology.js");

const withCliVerbs = (roles, perRole) => {
  const r = clone(roles);
  for (const [id, verbs] of Object.entries(perRole)) {
    const agent = r.agents.find((a) => a.id === id);
    assert.ok(agent, `fixture is missing '${id}'`);
    agent.resources.cliVerbs = [...verbs];
  }
  return r;
};

test("cli verbs: the duty table names real tide commands, never MCP leaves", () => {
  const res = validateRoleCliVerbs({ tideCommands: TIDE_COMMANDS });
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.equal(res.checkedCommands, true, "判据必须真的过一遍命令表（不是空转）");
  for (const [role, verbs] of Object.entries(TIDE_ROLE_CLI_VERBS)) {
    for (const verb of verbs) {
      assert.ok(TIDE_COMMANDS.includes(verb), `${role}/${verb} 不是 tide 的动词`);
      assert.ok(!(TIDE_ROLE_TOOLS[role] ?? []).includes(verb), `${role}/${verb} 不许混进 MCP 叶表`);
    }
  }
  assert.deepEqual(TIDE_ROLE_CLI_VERBS["tide-reviewer"], ["review-state"]);
  // merge/archive 不是 tide 动词（git merge / openspec archive 是 steward 回合里的外部命令），
  // 平台只授予它真正需要的准入那一句。
  assert.deepEqual(TIDE_ROLE_CLI_VERBS["tide-steward"], ["admit"]);
});

test("cli verbs: pack declares dispatcher/proposer — undeclared lanes stay pending", { skip: PACK_SKIP }, () => {
  // 2026-12-13 (789b1f3, another lane): the dispatcher/proposer roles gained
  // their cliVerbs double-book, so "the pack declares none" stopped being true.
  // The invariant this test exists for is still the same: a lane whose pack
  // half is undeclared reads PENDING, never silently green.
  const { rolesManifest } = load();
  const res = validateTideTopology({ rolesManifest, fleetManifest: load().fleetManifest, tideCommands: TIDE_COMMANDS });
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.equal(res.cliVerbs.checkedCommands, true);
  assert.deepEqual(
    res.cliVerbs.pending.map((p) => p.role).sort(),
    ["tide-reviewer", "tide-steward"],
    "pack 侧 resources.cliVerbs 未声明的岗 → 挂 pending（跨仓另派）",
  );
  assert.deepEqual([...packCliVerbsOf(rolesManifest).keys()].sort(), ["tide-dispatch", "tide-operator", "tide-proposer"], "真 pack 已声明的 cliVerbs 恰好是这三岗");
});

test("cli verbs GREEN the day the pack declares the same set (both sides agree)", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  const r = withCliVerbs(rolesManifest, {
    "tide-reviewer": TIDE_ROLE_CLI_VERBS["tide-reviewer"],
    "tide-steward": TIDE_ROLE_CLI_VERBS["tide-steward"],
  });
  const res = validateTideTopology({ rolesManifest: r, fleetManifest, tideCommands: TIDE_COMMANDS });
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.deepEqual(res.cliVerbs.pending, [], "两侧都声明后 pending 必须清空");
  assert.equal(packCliVerbsOf(r).get("tide-steward").length, 1);
});

test("red: a pack declaring a verb the topology never grants is a widen", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  const r = withCliVerbs(rolesManifest, {
    "tide-implementer": ["admit"],
    "tide-reviewer": TIDE_ROLE_CLI_VERBS["tide-reviewer"],
    "tide-steward": TIDE_ROLE_CLI_VERBS["tide-steward"],
  });
  const res = validateTideTopology({ rolesManifest: r, fleetManifest, tideCommands: TIDE_COMMANDS });
  assert.equal(res.ok, false);
  assert.ok(
    res.errors.some((e) => e.code === "TIDE_ROLE_CLI_VERB_WIDEN" && /tide-implementer/.test(e.error) && /admit/.test(e.error)),
    JSON.stringify(res.errors),
  );
});

test("red: a pack that drops one granted verb is booked short (unbooked)", { skip: PACK_SKIP }, () => {
  const { rolesManifest, fleetManifest } = load();
  const r = withCliVerbs(rolesManifest, {
    "tide-reviewer": TIDE_ROLE_CLI_VERBS["tide-reviewer"],
    "tide-steward": [], // admit 丢了
  });
  const res = validateTideTopology({ rolesManifest: r, fleetManifest, tideCommands: TIDE_COMMANDS });
  assert.equal(res.ok, false);
  assert.ok(
    res.errors.some((e) => e.code === "TIDE_ROLE_CLI_VERB_UNBOOKED" && /tide-steward/.test(e.error) && /admit/.test(e.error)),
    JSON.stringify(res.errors),
  );
});

test("red: a CLI verb smuggled into TIDE_ROLE_TOOLS is refused by name", () => {
  const roleTools = { ...TIDE_ROLE_TOOLS, "tide-reviewer": [...TIDE_ROLE_TOOLS["tide-reviewer"], "review-state"] };
  const res = validateRoleCliVerbs({ roleTools, tideCommands: TIDE_COMMANDS });
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.code === "TIDE_ROLE_CLI_VERB_IS_MCP_LEAF" && /review-state/.test(e.error)), JSON.stringify(res.errors));
});

test("red: an invented verb and a two-lane verb are both refused", () => {
  const invented = validateRoleCliVerbs({
    cliVerbs: { "tide-steward": ["admit", "ship-it"] },
    tideCommands: TIDE_COMMANDS,
  });
  assert.equal(invented.ok, false);
  assert.ok(invented.errors.some((e) => e.code === "TIDE_ROLE_CLI_VERB_NOT_A_COMMAND" && /ship-it/.test(e.error)), JSON.stringify(invented.errors));
  const shared = validateRoleCliVerbs({
    cliVerbs: { "tide-reviewer": ["review-state"], "tide-verifier": ["review-state"] },
    tideCommands: TIDE_COMMANDS,
  });
  assert.equal(shared.ok, false);
  assert.ok(shared.errors.some((e) => e.code === "TIDE_ROLE_CLI_VERB_SHARED" && /review-state/.test(e.error)), JSON.stringify(shared.errors));
});

test("cli verbs: without an injected command table the judgement says so instead of passing silently", () => {
  const res = validateRoleCliVerbs({});
  assert.equal(res.checkedCommands, false, "没给命令表 → 命令存在性这一半没判，必须自报");
  assert.equal(res.ok, true, "结构面仍然判过（MCP 叶 / 共享动词）");
});

// ── synthetic pack: the blueprint judgement with no sibling tree (CI reader) ──
//
// 为什么要有这一段（2026-12-24，第七十四轮）：本文件的活 pack 用例全部要读
// `../fleet-packs`，在本机的工作区里能跑、在公开 CI 的单仓检出里跑不了。第七十三
// 轮之前整文件带 `// workspace-only:` 标记 ⇒ CI 一条都不跑；去掉标记后活 pack 那半
// 会转红。于是「本变更的判词有没有读者」在 CI 侧答案是零。
//
// 这一段把同一份契约在一个**内存里搭出来的完整 pack** 上判：7 个编制岗、两个 server
// （`fd-memory` 三件记忆工具 + `blueprint-author` 恰一条只读叶）、两个 skill（含运维
// playbook）、fleet 模板 supervisor 零 handoff。它不读磁盘、不读兄弟仓，所以在 CI 与
// 本机都是同一份判据。`synthetic pack: the fixture is clean…` 是负对照：夹具一旦漂
// 移成非绿，下面的红判据就不再是「怎么都会红」，而会先在这里断掉。
const SYNTH_MEMORY_TOOLS = ["memory_query", "memory_read_page", "memory_write_page"];
const synthSkill = (name) => ({ name, content: `---\nname: ${name}\ndescription: synthetic tide pack fixture\ntraits: []\n---\nbody\n` });

function syntheticTidePack() {
  return {
    skills: [synthSkill(TIDE_SKILL), synthSkill(TIDE_OPERATOR_PLAYBOOK)],
    mcpServers: [
      { registryName: TIDE_MEMORY_SERVER, allowTools: [...SYNTH_MEMORY_TOOLS] },
      { registryName: TIDE_BLUEPRINT_SERVER, allowTools: [TIDE_BLUEPRINT_LEAF] },
    ],
    agents: TIDE_PERMISSION_ROLES.map((id) => ({
      id,
      resources: {
        skills: id === TIDE_OPERATOR_ROLE ? [TIDE_SKILL, TIDE_OPERATOR_PLAYBOOK] : [TIDE_SKILL],
        mcpServers: id === "tide-proposer" ? [TIDE_MEMORY_SERVER, TIDE_BLUEPRINT_SERVER] : [TIDE_MEMORY_SERVER],
        mcpTools:
          id === "tide-proposer"
            ? { [TIDE_MEMORY_SERVER]: [...SYNTH_MEMORY_TOOLS], [TIDE_BLUEPRINT_SERVER]: [TIDE_BLUEPRINT_LEAF] }
            : { [TIDE_MEMORY_SERVER]: [...SYNTH_MEMORY_TOOLS] },
      },
      ...(id === "tide-implementer" ? { serving: { protocol: "a2a", harness: "claude-code" } } : {}),
    })),
  };
}

function syntheticFleet() {
  return {
    fleet: {
      members: TIDE_PERMISSION_ROLES.map((role) => ({ ref: role })),
      orchestration: { mode: "supervisor", edges: [] },
    },
  };
}

const synthAgent = (pack, id) => pack.agents.find((a) => a.id === id);

test("synthetic pack: the fixture is clean, and the blueprint leaf really materializes from it", () => {
  const pack = syntheticTidePack();
  const res = validateTideTopology({ rolesManifest: pack, fleetManifest: syntheticFleet() });
  // The negative control. Without it every red arm below could be green-by-accident
  // (a fixture that always reds would satisfy any "must be red" assertion).
  assert.equal(res.ok, true, `synthetic fixture drifted: ${JSON.stringify(res.errors)}`);
  // …and the clean arm must not be vacuous: the one read-only leaf has to arrive
  // through the delivery fold, which is the face R1 S2 says the ban lives on.
  const delivered = effectiveMcpTools(pack, synthAgent(pack, "tide-proposer"));
  assert.deepEqual(delivered[TIDE_BLUEPRINT_SERVER], [TIDE_BLUEPRINT_LEAF], JSON.stringify(delivered));
  assert.deepEqual(delivered[TIDE_MEMORY_SERVER], SYNTH_MEMORY_TOOLS, JSON.stringify(delivered));
  const reviewerFace = JSON.stringify(effectiveMcpTools(pack, synthAgent(pack, "tide-reviewer")));
  for (const banned of ["blueprint_save", "blueprint_validate", TIDE_BLUEPRINT_LEAF]) {
    assert.ok(!reviewerFace.includes(banned), `reviewer face must carry no '${banned}': ${reviewerFace}`);
  }
});

test("red: on a synthetic pack the blueprint and memory contracts fire without the sibling tree", () => {
  const judge = (mutate) => {
    const pack = syntheticTidePack();
    mutate(pack);
    return validateTideTopology({ rolesManifest: pack, fleetManifest: syntheticFleet() });
  };

  // ① 非提案岗收窄到只读叶 → 独占性判红，且运行时真的下发（判据不凭空）
  const reviewerPack = syntheticTidePack();
  const reviewer = synthAgent(reviewerPack, "tide-reviewer");
  reviewer.resources.mcpServers.push(TIDE_BLUEPRINT_SERVER);
  reviewer.resources.mcpTools[TIDE_BLUEPRINT_SERVER] = [TIDE_BLUEPRINT_LEAF];
  assert.deepEqual(
    effectiveMcpTools(reviewerPack, reviewer)[TIDE_BLUEPRINT_SERVER],
    [TIDE_BLUEPRINT_LEAF],
    "the fixture must really deliver the leaf to the reviewer before judging the ban",
  );
  const ownerItself = validateTideTopology({ rolesManifest: reviewerPack, fleetManifest: syntheticFleet() });
  // 这一行由 `else if (role !== "tide-proposer")` 分支发出：它按 server 与「read leaf」
  // 措辞点名，不带叶名本身（叶名在 server 层与 WRONG_SERVER 行里），所以断言点角色 +
  // server，不是点叶名 —— 点错词会让判据恒假。
  assert.ok(
    ownerItself.errors.some(
      (e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /tide-reviewer/.test(e.error) && e.error.includes(TIDE_BLUEPRINT_SERVER),
    ),
    JSON.stringify(ownerItself.errors),
  );

  // ② 只读叶搬到 `fd-memory`（同宽 allowlist）→ WRONG_SERVER，且真的物化在那台 server 上
  const movedPack = syntheticTidePack();
  movedPack.mcpServers.find((m) => m.registryName === TIDE_MEMORY_SERVER).allowTools.push(TIDE_BLUEPRINT_LEAF);
  const movedProposer = synthAgent(movedPack, "tide-proposer");
  movedProposer.resources.mcpTools = { [TIDE_MEMORY_SERVER]: [...SYNTH_MEMORY_TOOLS, TIDE_BLUEPRINT_LEAF] };
  movedProposer.resources.mcpServers = [TIDE_MEMORY_SERVER];
  assert.deepEqual(
    effectiveMcpTools(movedPack, movedProposer)[TIDE_MEMORY_SERVER],
    [...SYNTH_MEMORY_TOOLS, TIDE_BLUEPRINT_LEAF],
    "the moved leaf must materialize on fd-memory, else this shape is a dead declaration",
  );
  const moved = judge((pack) => {
    pack.mcpServers.find((m) => m.registryName === TIDE_MEMORY_SERVER).allowTools.push(TIDE_BLUEPRINT_LEAF);
    const proposer = synthAgent(pack, "tide-proposer");
    proposer.resources.mcpTools = { [TIDE_MEMORY_SERVER]: [...SYNTH_MEMORY_TOOLS, TIDE_BLUEPRINT_LEAF] };
    proposer.resources.mcpServers = [TIDE_MEMORY_SERVER];
  });
  assert.ok(
    moved.errors.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_WRONG_SERVER" && e.error.includes(TIDE_BLUEPRINT_LEAF)),
    JSON.stringify(moved.errors),
  );
  // 两面各自可达（否则一个分支静默后另一半替它答话，判据就只盯着其中一个面）：
  // server 层点名的是 `fd-memory` 的 allowlist，角色层点名的是「谁在哪台 server 上
  // 声明了这个叶」。第七十四轮实测：只断言「有一条 WRONG_SERVER」时，把角色层分支
  // 改恒假仍绿——server 层的同一行顶替了它。
  assert.ok(
    moved.errors.some(
      (e) =>
        e.code === "TIDE_ROLE_MCP_TOOLS_WRONG_SERVER" &&
        /server 'fd-memory' allowlist carries blueprint leaf/.test(e.error),
    ),
    `server-layer row missing: ${JSON.stringify(moved.errors)}`,
  );
  assert.ok(
    moved.errors.some(
      (e) =>
        e.code === "TIDE_ROLE_MCP_TOOLS_WRONG_SERVER" &&
        /role 'tide-proposer' declares blueprint leaf/.test(e.error) &&
        e.error.includes(TIDE_MEMORY_SERVER),
    ),
    `role-layer row missing: ${JSON.stringify(moved.errors)}`,
  );

  // ③ home server 的 allowlist 混进写面 → FORBIDDEN（server 层，不靠任何角色声明）
  const widened = judge((pack) => {
    pack.mcpServers.find((m) => m.registryName === TIDE_BLUEPRINT_SERVER).allowTools.push("blueprint_save");
  });
  assert.ok(
    widened.errors.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /blueprint_save/.test(e.error)),
    JSON.stringify(widened.errors),
  );

  // ④ 记忆义务只钉 `fd-memory`：第二 server 的叶不被要记忆工具（R3 S1 收窄的反向）
  const pinned = judge((pack) => {
    const proposer = synthAgent(pack, "tide-proposer");
    proposer.resources.mcpTools[TIDE_MEMORY_SERVER] = [...SYNTH_MEMORY_TOOLS];
    proposer.resources.mcpTools[TIDE_BLUEPRINT_SERVER] = [TIDE_BLUEPRINT_LEAF];
  });
  assert.deepEqual(
    pinned.errors.filter((e) => e.code === "TIDE_ROLE_MCP_TOOLS_REQUIRED"),
    [],
    `the second server must not be asked for memory tools: ${JSON.stringify(pinned.errors)}`,
  );

  // ⑤ home server 的写面 / 第三枚叶：**角色层**那一行各自可达（2026-12-24，第七十六轮）
  //
  // ③ 只断言「有一条点名 blueprint_save 的 FORBIDDEN 行」——那是 server 层
  // （`server/tide-topology.js` 的 `mcpEntries` 循环，按 `blueprint_` 前缀判）。角色层
  // 那一行来自 `blueprintFaceViolation()`（同文件唯一调用点即角色层分支），而把该函数
  // 改恒 `null` 时，紧邻的 `else if (tool !== TIDE_BLUEPRINT_LEAF)` 分支会用
  // 「non-blueprint tool」的措辞替它答话——③ 因为点的是叶名而不是分支措辞，仍绿。
  // 实测（单仓 CI 形状 `/tmp/ci-sim-r76/repo`，`git archive HEAD` 解出）：在
  // `blueprintFaceViolation` 首行插 `return null;`，`node --test
  // server/tide-topology.test.js` 仍是 `tests 57 / pass 12 / fail 0 / skipped 45`，
  // 而活 pack 形状同变异红 1 条——即 R1 S1 的「server 面与角色面各自可达」在 CI 侧
  // 只有 server 面有读者（`verification-chain-must-reach-the-judge`）。合成夹具不读
  // 兄弟仓，补在这里两半都能在 CI 判。
  const writeFacePack = syntheticTidePack();
  writeFacePack.mcpServers.find((m) => m.registryName === TIDE_BLUEPRINT_SERVER).allowTools.push("blueprint_save");
  const writeProposer = synthAgent(writeFacePack, "tide-proposer");
  writeProposer.resources.mcpTools[TIDE_BLUEPRINT_SERVER] = [TIDE_BLUEPRINT_LEAF, "blueprint_save"];
  assert.deepEqual(
    effectiveMcpTools(writeFacePack, writeProposer)[TIDE_BLUEPRINT_SERVER],
    [TIDE_BLUEPRINT_LEAF, "blueprint_save"],
    "the write leaf must materialize onto the proposer first, else these rows are about a dead declaration",
  );
  const writeFace = validateTideTopology({ rolesManifest: writeFacePack, fleetManifest: syntheticFleet() });
  assert.ok(
    writeFace.errors.some(
      (e) =>
        e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" &&
        /server 'blueprint-author' allowlist carries blueprint tool 'blueprint_save'/.test(e.error),
    ),
    `server-layer write-face row missing: ${JSON.stringify(writeFace.errors)}`,
  );
  // 这一行必须点 `blueprintFaceViolation()` 分支自己的措辞：同码的邻分支（non-blueprint
  // tool）在函数被静默后仍会写一条 FORBIDDEN，只断言 code 会让判据在变异下恒绿。
  assert.ok(
    writeFace.errors.some(
      (e) =>
        e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" &&
        /role 'tide-proposer' declares blueprint tool 'blueprint_save' on server 'blueprint-author'/.test(e.error),
    ),
    `role-layer write-face row missing: ${JSON.stringify(writeFace.errors)}`,
  );

  // 第三枚蓝图叶（既不是唯一读叶、也不在写面枚举的名单里）走同一条角色层分支：
  // 判的是 `blueprint_` 前缀而不是写面名单，换一个未来真会出现的叶名同样得判。
  const thirdLeaf = judge((pack) => {
    pack.mcpServers.find((m) => m.registryName === TIDE_BLUEPRINT_SERVER).allowTools.push("blueprint_export");
    synthAgent(pack, "tide-proposer").resources.mcpTools[TIDE_BLUEPRINT_SERVER] = [TIDE_BLUEPRINT_LEAF, "blueprint_export"];
  });
  assert.ok(
    thirdLeaf.errors.some(
      (e) =>
        e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" &&
        /role 'tide-proposer' declares blueprint tool 'blueprint_export' on server 'blueprint-author'/.test(e.error),
    ),
    `role-layer third-leaf row missing: ${JSON.stringify(thirdLeaf.errors)}`,
  );
});

// 2026-12-24, 第七十七轮 —— 单仓 CI 形状里剩下五个没有读者的分支。
//
// 同轮的 `red: on a synthetic pack the declaration-layer branches fire…`（下面）补掉了
// 声明层七个分支（未 pin / 中性叶 / 缺清单 / 畸形收窄 / 非工具名 / 记忆 server 掉工具 /
// 角色记忆收窄过短）；本块只补它没有覆盖的那一半：**下发面记账 + duty 下限 + post-level 面**。
//
// 本轮对 `server/tide-topology.js` 的 17 条蓝图 / 记忆 / 提案岗分支逐个静默化，在单仓 CI
// 形状（`/tmp/ci-sim-r77/repo` = `git archive HEAD` + 本轮两个文件，没有 `fleet-packs`
// 检出）上跑同一份文件。补齐前 **10 条活下来**（`tests 57 / pass 12 / fail 0 / skipped 45`）：
//
//   D home 未 pin              F 角色层中性叶        I 非工具名守卫
//   J 记忆 server allowlist    L 缺 mcpTools 下发面  M 畸形收窄下发面
//   N bookDeliveredBlueprint  O 缺 mcpServers 记账   P duty face 下限   Q post-level 面
//
// 两块补完后同一份变异表 **17/17 全杀**（每块都点分支自己的措辞，不用只认 code 的写法：
// 同码的邻行——WIDEN、缺声明——在目标分支被静默后仍会写一条，只认 code 会让判据恒绿，
// 第七十四、七十六轮各踩过一次）。需要「真的下发」才成立的形状，先证 `effectiveMcpTools`
// 的下发结果，再判红。CI 没有兄弟仓检出，`gates` 的探针只落 `NOT_JUDGED`，所以这些分支
// 在 CI 侧被静默就等于「判词消失而无人察觉」（`verification-chain-must-reach-the-judge`）。
test("red: the delivered-face, duty-floor and post-level branches answer on their own in the CI shape", () => {
  const ARMS = [
    {
      // 收窄对象里缺单个 server 键：WIDEN 点名声明缺口，下发面另判 FORBIDDEN（两条来自
      // 同一处记账，任意一边被静默都要红）。
      label: "a kept server with no mcpTools key is booked on the DELIVERED face too (bookDeliveredBlueprint)",
      mutate: (pack) => {
        const reviewer = synthAgent(pack, "tide-reviewer");
        reviewer.resources.mcpServers = [TIDE_MEMORY_SERVER, TIDE_BLUEPRINT_SERVER];
      },
      materialize: (pack) => {
        assert.deepEqual(
          effectiveMcpTools(pack, synthAgent(pack, "tide-reviewer"))[TIDE_BLUEPRINT_SERVER],
          [TIDE_BLUEPRINT_LEAF],
          "keeping the server without a key must really deliver the leaf",
        );
      },
      expects: [
        (e) =>
          e.code === "TIDE_ROLE_MCP_TOOLS_WIDEN" &&
          /role 'tide-reviewer' keeps 'blueprint-author' in resources.mcpServers without an mcpTools narrowing/.test(e.error),
        (e) =>
          e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" &&
          /role 'tide-reviewer' keeps 'blueprint-author' in resources.mcpServers without an mcpTools narrowing and receives blueprint tool/.test(
            e.error,
          ),
      ],
    },
    {
      // 整张 mcpServers 缺省 = 保留整包（而 mcpTools 仍在，所以不走「缺收窄」分支）：
      // 每个未收窄的 server 各记一条 widen，并且下发面同样要判。
      label: "an absent resources.mcpServers list is booked as a widen AND on the delivered face",
      mutate: (pack) => {
        delete synthAgent(pack, "tide-reviewer").resources.mcpServers;
      },
      materialize: (pack) => {
        assert.deepEqual(
          effectiveMcpTools(pack, synthAgent(pack, "tide-reviewer"))[TIDE_BLUEPRINT_SERVER],
          [TIDE_BLUEPRINT_LEAF],
          "an absent keep-set must really keep the whole pack before either row is asserted",
        );
      },
      expects: [
        (e) =>
          e.code === "TIDE_ROLE_MCP_TOOLS_WIDEN" &&
          /role 'tide-reviewer' omits resources.mcpServers, so it keeps 'blueprint-author' by default/.test(e.error),
        (e) =>
          e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" &&
          /role 'tide-reviewer' omits resources.mcpServers, so it keeps 'blueprint-author' by default without an mcpTools narrowing and receives blueprint tool/.test(
            e.error,
          ),
      ],
    },
    {
      // duty face 是下限：提案岗停止声明读叶 = 岗位做不了本职（R1 S1 的「恰为一条」隐含
      // 「有一条」）。这里刻意只删收窄对象里的 home 键、保留 `mcpServers`，让这一条成为
      // 唯一能判它的分支（缺清单分支会用另一条措辞答话）。
      label: "the duty face is a floor: the proposer dropping the read leaf is booked",
      mutate: (pack) => {
        delete synthAgent(pack, "tide-proposer").resources.mcpTools[TIDE_BLUEPRINT_SERVER];
      },
      expects: [
        (e) =>
          e.code === "TIDE_ROLE_MCP_TOOLS_REQUIRED" &&
          /role 'tide-proposer' must declare duty tool 'blueprint_drafts_list'/.test(e.error),
      ],
    },
    {
      // post-level 面：server 族命中，叶名中性也不算干净。把提案岗
      // 的 post-level 扫描块静默后，这个形状只剩 WIDEN（duty face）
      // 一行——post-level 行消失而无人察觉，所以要按族措辞断言。
      label: "the proposer's post-level face bans a browser-class server with a neutral leaf (CI shape)",
      mutate: (pack) => {
        pack.mcpServers.push({ registryName: "playwright-mcp", allowTools: ["snapshot"] });
        const proposer = synthAgent(pack, "tide-proposer");
        proposer.resources.mcpServers.push("playwright-mcp");
        proposer.resources.mcpTools["playwright-mcp"] = ["snapshot"];
      },
      materialize: (pack) => {
        assert.deepEqual(
          effectiveMcpTools(pack, synthAgent(pack, "tide-proposer"))["playwright-mcp"],
          ["snapshot"],
          "the browser capability must really be delivered before the ban is asserted",
        );
      },
      expects: [
        (e) =>
          e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" &&
          /carries browser-class server 'playwright-mcp' \(playwright\)/.test(e.error),
      ],
    },
    {
      // 同一 post-level 面的搜索族半边：`web_search` 叶名中性，只有 server 族能识别。
      label: "the proposer's post-level face bans a registry-search server with a neutral leaf (CI shape)",
      mutate: (pack) => {
        pack.mcpServers.push({ registryName: "brave-search", allowTools: ["web_search"] });
        const proposer = synthAgent(pack, "tide-proposer");
        proposer.resources.mcpServers.push("brave-search");
        proposer.resources.mcpTools["brave-search"] = ["web_search"];
      },
      materialize: (pack) => {
        assert.deepEqual(
          effectiveMcpTools(pack, synthAgent(pack, "tide-proposer"))["brave-search"],
          ["web_search"],
          "the search capability must really be delivered before the ban is asserted",
        );
      },
      expects: [
        (e) =>
          e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" &&
          /carries registry-search capability 'brave-search' \(brave\)/.test(e.error),
      ],
    },
  ];

  for (const { label, mutate, materialize, expects } of ARMS) {
    const pack = syntheticTidePack();
    mutate(pack);
    if (materialize) materialize(pack);
    // 变异只动这一个形状：校验器不得死在输入上（第七十一 / 七十二轮的同一类沿）。
    const res = validateTideTopology({ rolesManifest: pack, fleetManifest: syntheticFleet() });
    for (const expect of expects) {
      assert.ok(res.errors.some(expect), `${label}: its own row is missing. errors=${JSON.stringify(res.errors)}`);
    }
  }
});

// 声明层：七个分支在**没有兄弟仓**的 CI 形状里此前一个读者都没有
// （2026-12-24，第七十七轮）。
//
// 第七十六轮把「home 写面 / 第三枚叶的角色层行」逐条补进来时是一条一条找的。本轮改成
// 一次扫描，判据是「静默该分支后，四种读者面里是不是**全都**绿」：
//
//   套件(packs) · 套件(单仓 CI) · 探针(packs) · 探针(单仓 CI)
//
// 十二个变异里没有一个能同时骗过四种读者，但**七个分支在单仓 CI 形状下全绿**：套件里
// 对应的红判据都带 `{ skip: PACK_SKIP }`（要读活 pack），而探针在无 fleet-packs 检出时
// 退出 state 2（NOT_JUDGED，逐条点名跳过的块，不判）。于是这些契约在 CI 里既没跑也没红
// ——`verification-chain-must-reach-the-judge`：判据存在，但判事的那一环不在 CI 里。
//
// 七条都能在一个内存夹具上判（`syntheticTidePack()` 不读磁盘、不读兄弟仓），所以补在
// 这里，CI 与本机同判。每条断言点**该分支自己的措辞**：同码的邻行（WIDEN / 缺声明）在
// 分支被静默后仍会写一条同类行，只断言 code 会让判据在变异下恒绿（第七十四、七十六轮
// 各踩过一次）。每条也先证运行时真的下发/不下发，判据不凭空。
test("red: on a synthetic pack the declaration-layer branches fire without the sibling tree", () => {
  const homeEntry = (pack) => pack.mcpServers.find((m) => m.registryName === TIDE_BLUEPRINT_SERVER);
  const memoryEntry = (pack) => pack.mcpServers.find((m) => m.registryName === TIDE_MEMORY_SERVER);
  const forbids = (res, needle) =>
    res.errors.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && needle.test(e.error));
  const requires = (res, needle) =>
    res.errors.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_REQUIRED" && needle.test(e.error));

  // ① 未 pin 的 home 条目（`fullSurface` / 无 `allowTools`）：**没有任何角色引用它**时
  // 也必须点名。这是声明层最强形式，R2 S6 明写「不得因为『没有角色引用』读绿」。
  // 分支：`server/tide-topology.js` 的 `if (!Array.isArray(entry.allowTools))`。
  {
    const pack = syntheticTidePack();
    delete homeEntry(pack).allowTools;
    const proposer = synthAgent(pack, "tide-proposer");
    proposer.resources.mcpServers = [TIDE_MEMORY_SERVER];
    delete proposer.resources.mcpTools[TIDE_BLUEPRINT_SERVER];
    const res = validateTideTopology({ rolesManifest: pack, fleetManifest: syntheticFleet() });
    // 运行时面：没人保留该 server，物化面一个 blueprint 叶都不投放（判据不凭空）。
    assert.ok(
      !JSON.stringify(effectiveMcpTools(pack, proposer)).includes("blueprint_"),
      JSON.stringify(effectiveMcpTools(pack, proposer)),
    );
    assert.ok(
      forbids(res, /^server 'blueprint-author' entry is unpinned/),
      `unpinned home entry not booked: ${JSON.stringify(res.errors)}`,
    );
  }

  // ② 中性叶收窄到 home server（R2 S6 的「另一半边」）：未 pin 条目让 server 层扫描
  // 提前 `continue`，所以**角色层是唯一能判它的地方**——判的是「面恰为一个叶」而不是
  // `blueprint_` 前缀。分支：角色层的 `} else if (tool !== TIDE_BLUEPRINT_LEAF) {`。
  {
    const pack = syntheticTidePack();
    delete homeEntry(pack).allowTools;
    synthAgent(pack, "tide-proposer").resources.mcpTools[TIDE_BLUEPRINT_SERVER] = [TIDE_BLUEPRINT_LEAF, "memory_query"];
    const proposer = synthAgent(pack, "tide-proposer");
    assert.deepEqual(
      effectiveMcpTools(pack, proposer)[TIDE_BLUEPRINT_SERVER],
      [TIDE_BLUEPRINT_LEAF, "memory_query"],
      "the neutral leaf must really arrive on the blueprint face before it is judged",
    );
    const res = validateTideTopology({ rolesManifest: pack, fleetManifest: syntheticFleet() });
    assert.ok(
      forbids(res, /^role 'tide-proposer' declares non-blueprint tool 'memory_query' on server 'blueprint-author'/),
      `neutral-leaf row missing (the WIDEN rows must not answer for it): ${JSON.stringify(res.errors)}`,
    );
  }

  // ③ 非提案岗**两张清单都省去**：`effectiveMcpTools` 让整包 allowlist 贯穿，叶真的
  // 下发。R1 S2 把禁令落在生效面上，所以判的是下发结果。分支：缺 `mcpTools` 分支里的
  // `if (role !== "tide-proposer")` 循环。
  {
    const pack = syntheticTidePack();
    const reviewer = synthAgent(pack, "tide-reviewer");
    delete reviewer.resources.mcpTools;
    delete reviewer.resources.mcpServers;
    assert.deepEqual(
      effectiveMcpTools(pack, reviewer)[TIDE_BLUEPRINT_SERVER],
      [TIDE_BLUEPRINT_LEAF],
      "the reviewer must really receive the leaf before the delivered-face ban is judged",
    );
    const res = validateTideTopology({ rolesManifest: pack, fleetManifest: syntheticFleet() });
    assert.ok(
      forbids(res, /^role 'tide-reviewer' has no mcpTools narrowing and receives blueprint tool 'blueprint_drafts_list'/),
      `delivered-face row missing for an omitted narrowing: ${JSON.stringify(res.errors)}`,
    );
  }

  // ④ 非提案岗把 home server 的收窄写成**非数组**（合法 builder 之外的形状）：
  // `effectiveMcpTools` 把非数组读成「未收窄」，叶照样下发，必须按生效面判。
  // 分支：`if (!Array.isArray(list) || list.length === 0)` 里的第二个循环。
  {
    const pack = syntheticTidePack();
    const reviewer = synthAgent(pack, "tide-reviewer");
    reviewer.resources.mcpServers.push(TIDE_BLUEPRINT_SERVER);
    reviewer.resources.mcpTools[TIDE_BLUEPRINT_SERVER] = TIDE_BLUEPRINT_LEAF;
    assert.deepEqual(
      effectiveMcpTools(pack, reviewer)[TIDE_BLUEPRINT_SERVER],
      [TIDE_BLUEPRINT_LEAF],
      "a non-array narrowing must still deliver the leaf for the ban to have a subject",
    );
    const res = validateTideTopology({ rolesManifest: pack, fleetManifest: syntheticFleet() });
    assert.ok(
      forbids(res, /^role 'tide-reviewer' has a malformed mcpTools\['blueprint-author'\] narrowing and receives blueprint tool 'blueprint_drafts_list'/),
      `delivered-face row missing for a malformed narrowing: ${JSON.stringify(res.errors)}`,
    );
  }

  // ⑤ 收窄数组里出现非字符串条目（R1 S5）：判形状、**不得抛异常**，且非字符串不是
  // 工具（物化面不投放它）。分支：`if (typeof tool !== "string")`。把该守卫改恒假会让
  // `tool.startsWith` 抛 TypeError，整份判词消失——本断言正是拦这个的。
  {
    const pack = syntheticTidePack();
    synthAgent(pack, "tide-proposer").resources.mcpTools[TIDE_BLUEPRINT_SERVER] = [TIDE_BLUEPRINT_LEAF, null];
    assert.deepEqual(
      effectiveMcpTools(pack, synthAgent(pack, "tide-proposer"))[TIDE_BLUEPRINT_SERVER],
      [TIDE_BLUEPRINT_LEAF],
      "a non-string entry must not become a delivered tool",
    );
    const res = validateTideTopology({ rolesManifest: pack, fleetManifest: syntheticFleet() });
    assert.ok(
      requires(res, /mcpTools\['blueprint-author'\] entry null is not a tool name/),
      `non-string entry not booked as a shape defect: ${JSON.stringify(res.errors)}`,
    );
  }

  // ⑥ 记忆 server 自己的 allowlist 掉 `memory_query`（R3 S2 的 server 层半边）：角色
  // 的收窄仍写着三件，所以角色层读绿，只有 server 层能判。分支：`mcpEntries.filter(
  // registryName === fd-memory)` 的那个循环。
  {
    const pack = syntheticTidePack();
    memoryEntry(pack).allowTools = ["memory_read_page", "memory_write_page"];
    assert.ok(
      !JSON.stringify(effectiveMcpTools(pack, synthAgent(pack, "tide-proposer"))).includes('"memory_query"'),
      "the dropped duty tool must really be missing from the delivered face",
    );
    const res = validateTideTopology({ rolesManifest: pack, fleetManifest: syntheticFleet() });
    assert.ok(
      requires(res, /^server 'fd-memory' allowlist must keep 'memory_query'/),
      `memory server shortfall not booked at the server layer: ${JSON.stringify(res.errors)}`,
    );
  }

  // ⑦ 角色把记忆收窄写短一件（R3 S2 的角色层半边）：server 层 allowlist 完整，角色层
  // 才是唯一能判的地方。分支：`if (server === TIDE_MEMORY_SERVER)` 里的
  // `if (!list.includes(required))`。
  {
    const pack = syntheticTidePack();
    synthAgent(pack, "tide-reviewer").resources.mcpTools[TIDE_MEMORY_SERVER] = ["memory_query", "memory_write_page"];
    assert.ok(
      !JSON.stringify(effectiveMcpTools(pack, synthAgent(pack, "tide-reviewer"))).includes("memory_read_page"),
      "the role-level shortfall must be real on the delivered face, not only in the declaration",
    );
    const res = validateTideTopology({ rolesManifest: pack, fleetManifest: syntheticFleet() });
    assert.ok(
      requires(res, /^role 'tide-reviewer' must keep 'memory_read_page'/),
      `role-level memory shortfall not booked: ${JSON.stringify(res.errors)}`,
    );
  }
});

// 2026-12-24, 第七十八轮 —— 单仓 CI 形状里第二轮扫表：30 条分支 10 条没有读者。
//
// 同一张表在两种形状上各跑一遍（`server/tide-topology.js` 逐条静默化 → 每次 `cmp`
// 还原 → RESTORED_IDENTICAL）：
//   · 单仓 CI 形状（`/tmp/ci-sim-r78/repo` = `git archive HEAD` + 本文件，`FP_PACKS_ROOT`
//     指向不存在的目录）：29 杀的上一轮 17 条之后，新表 30 条里 **10 条活**；
//   · 活 pack 形状（`FP_PACKS_ROOT=/tmp/fp-clean-r76`，`fleet-packs` f7d0b81，manifest
//     sha256 前 12 位 `90065df2b165`）：同表 29/30 杀，唯一活口 M26
//     （`role keeps undeclared MCP server`）不属两份 delta 的任何 Scenario，登记不补。
//
// 10 条活口全对应 delta 已有 Scenario，且都在 CI 侧 `{ skip: PACK_SKIP }` 之外没有判据：
//
//   M02 浏览器族 **工具名**（`proposerFaceViolations` 的 tool 循环；此前只有 server 名有判）
//   M04 浏览器族 server 「声明面」行（`pack declaration server`）
//   M05 浏览器族 server 「物化面」行（`delivered face server`）
//   M07/M08/M09 搜索族四面（duty face tool / 声明 server+tool / 物化 server+tool）
//   M10 内置 `toolFace` 不可解析（字符串 `web-browser` 与非字符串 `42`）
//   M14 名册外角色收到蓝图叶（`outside TIDE_PERMISSION_ROLES`）
//   M15 省略 `mcpTools` 的提案岗仍须判 post-level 面
//   M25 `mcpTools` 声明了 server 但 `mcpServers` 不保留 → REQUIRED（死通道）
//
// 每条断言都钉**该分支自己的措辞**（`pack declaration server` / `delivered face server` /
// `duty face tool` 等标签只由对应面发出，同码邻行替不了它），需要「真的下发/不下发」才
// 成立的形状先证 `effectiveMcpTools` 的结果再判红（第七十四、七十六、七十七轮的同一纪律）。
test("red: the remaining face-layer branches answer on their own in the CI shape", () => {
  const judge = (pack, extra = {}) => validateTideTopology({ rolesManifest: pack, fleetManifest: syntheticFleet(), ...extra });
  const proposerOf = (pack) => synthAgent(pack, "tide-proposer");
  const forbids = (res, needle) => res.errors.filter((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && needle.test(e.error));

  // M02 —— 浏览器族 **工具名**：server 名中性（`sandbox-mcp`），只有叶名带族前缀。
  // 分支：`proposerFaceViolations` 的 `if (!family || booked.has(tool)) continue;`。
  {
    const pack = syntheticTidePack();
    pack.mcpServers.push({ registryName: "sandbox-mcp", allowTools: ["playwright_snapshot"] });
    const proposer = proposerOf(pack);
    proposer.resources.mcpServers.push("sandbox-mcp");
    proposer.resources.mcpTools["sandbox-mcp"] = ["playwright_snapshot"];
    assert.deepEqual(
      effectiveMcpTools(pack, proposer)["sandbox-mcp"],
      ["playwright_snapshot"],
      "the browser-class TOOL must really materialize before its row is asserted",
    );
    const res = judge(pack);
    assert.ok(
      forbids(res, /^role 'tide-proposer' pack declaration carries browser-class tool 'playwright_snapshot' \(playwright\)/).length > 0,
      `browser-class tool row missing (the server-name scans cannot answer for it): ${JSON.stringify(res.errors)}`,
    );
  }

  // M04 —— 浏览器族 server 的**声明面**单独可达：`mcpTools` 点名它但 `mcpServers`
  // 不保留 ⇒ 物化面不投放（死通道），只有声明面能判（RECON「工具面不超范围」：
  // 声明面单独算命中，不得由物化面或 WIDEN 行代判）。
  {
    const pack = syntheticTidePack();
    pack.mcpServers.push({ registryName: "playwright-mcp", allowTools: ["snapshot"] });
    const proposer = proposerOf(pack);
    proposer.resources.mcpTools["playwright-mcp"] = ["snapshot"];
    assert.equal(
      effectiveMcpTools(pack, proposer)["playwright-mcp"],
      undefined,
      "a server not kept in resources.mcpServers must not materialize — this shape has only the declaration face",
    );
    const res = judge(pack);
    const rows = forbids(res, /browser-class server 'playwright-mcp'/);
    assert.ok(
      rows.some((e) => /^role 'tide-proposer' pack declaration server carries browser-class server 'playwright-mcp' \(playwright\)/.test(e.error)),
      `declaration-face server row missing: ${JSON.stringify(res.errors)}`,
    );
    assert.ok(
      !rows.some((e) => /delivered face server/.test(e.error)),
      `nothing is delivered in this shape, so no delivered-face row: ${JSON.stringify(res.errors)}`,
    );
  }

  // M05 + M15 —— 省略 `mcpTools` 的提案岗仍须在**物化面**上判 post-level 面：
  // `resources.mcpServers` 保留浏览器族 server，`mcpTools` 整张缺省 ⇒ 整份 allowlist
  // 下发，声明面没有任何键可点名它。分支：缺 `mcpTools` 分支里的
  // `if (role === "tide-proposer") { … proposerFaceViolations … }`（continue 之前那次）
  // 与 `proposerFaceViolations` 的 `bookServer("delivered face server", …)`。
  {
    const pack = syntheticTidePack();
    pack.mcpServers.push({ registryName: "playwright-mcp", allowTools: ["snapshot"] });
    const proposer = proposerOf(pack);
    proposer.resources.mcpServers.push("playwright-mcp");
    delete proposer.resources.mcpTools;
    assert.deepEqual(
      effectiveMcpTools(pack, proposer)["playwright-mcp"],
      ["snapshot"],
      "an omitted mcpTools narrowing must really deliver the kept browser server",
    );
    const res = judge(pack);
    assert.ok(
      forbids(res, /^role 'tide-proposer' delivered face server carries browser-class server 'playwright-mcp' \(playwright\)/).length > 0,
      `delivered-face server row missing for an omitted mcpTools narrowing: ${JSON.stringify(res.errors)}`,
    );
    assert.ok(
      !forbids(res, /pack declaration server/).some((e) => /playwright-mcp/.test(e.error)),
      `there is no mcpTools declaration left to name: ${JSON.stringify(res.errors)}`,
    );
    assert.ok(
      res.errors.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_REQUIRED" && /role 'tide-proposer' must declare resources\.mcpTools/.test(e.error)),
      `the missing-declaration row must still be booked: ${JSON.stringify(res.errors)}`,
    );
  }

  // M25 —— `mcpTools` 声明了 home server 但 `mcpServers` 不保留：声明永远不到达
  // （死通道），必须判 `TIDE_ROLE_MCP_TOOLS_REQUIRED` 并点名角色与 server。
  // 分支：`if (!keptServers.includes(server)) {`。
  // 双书一致 Scenario「server 清单与 mcpTools 同面，两个单边各自判红」①。
  {
    const pack = syntheticTidePack();
    const reviewer = synthAgent(pack, "tide-reviewer");
    reviewer.resources.mcpTools[TIDE_BLUEPRINT_SERVER] = [TIDE_BLUEPRINT_LEAF];
    assert.equal(
      effectiveMcpTools(pack, reviewer)[TIDE_BLUEPRINT_SERVER],
      undefined,
      "a server the role does not keep must not deliver its leaves — the declaration is a dead channel",
    );
    const res = judge(pack);
    assert.ok(
      res.errors.some(
        (e) =>
          e.code === "TIDE_ROLE_MCP_TOOLS_REQUIRED" &&
          /^role 'tide-reviewer' declares mcpTools\['blueprint-author'\] but does not keep 'blueprint-author' in resources\.mcpServers/.test(e.error),
      ),
      `one-sided mcpTools declaration not booked REQUIRED: ${JSON.stringify(res.errors)}`,
    );
  }

  // M14 —— 名册外角色收到蓝图叶：R1「蓝图面只开给提案岗」MUST 自己判，不得因它不在
  // 名册而被跳过（判在生效面上）。分支：非名册分支里的
  // `for (const [server, tool] of deliveredBlueprintRows(…)`。
  {
    const pack = syntheticTidePack();
    const ghost = synthAgent(pack, "tide-verifier");
    ghost.id = "tide-ghost";
    ghost.resources.mcpServers.push(TIDE_BLUEPRINT_SERVER);
    ghost.resources.mcpTools[TIDE_BLUEPRINT_SERVER] = [TIDE_BLUEPRINT_LEAF];
    assert.deepEqual(
      effectiveMcpTools(pack, ghost)[TIDE_BLUEPRINT_SERVER],
      [TIDE_BLUEPRINT_LEAF],
      "the non-roster role must really receive the leaf before the ban is judged",
    );
    const res = judge(pack);
    assert.ok(
      res.errors.some(
        (e) =>
          e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" &&
          /^role 'tide-ghost' outside TIDE_PERMISSION_ROLES receives blueprint tool 'blueprint_drafts_list' from server 'blueprint-author'/.test(e.error),
      ),
      `non-roster blueprint leaf not booked: ${JSON.stringify(res.errors)}`,
    );
    assert.ok(
      res.errors.some((e) => e.code === "TIDE_ROLE_MISSING" && /tide-verifier/.test(e.error)),
      "the roster row is separate; this arm is about the blueprint ban not being skipped",
    );
  }

  // M10 —— 内置 `toolFace` 不可解析（字符串与非字符串两种半边）：判红不得抛异常，
  // 且与「未声明」（`undefined`/`null`，基线夹具已是干净负对照）分开判。
  // 分支：`if (toolFace !== undefined && toolFace !== null) {` 与其中的 `else rows.push(…)`。
  // RECON Scenario「内置工具面不可解析时判红，不得抛异常」。
  {
    for (const [value, shown] of [
      ["web-browser", "'web-browser'"],
      [42, "42"],
    ]) {
      const pack = syntheticTidePack();
      proposerOf(pack).resources.toolFace = value;
      let res = null;
      assert.doesNotThrow(() => {
        res = judge(pack);
      }, `an unreadable built-in face (${shown}) must be judged, never thrown out of the validator`);
      assert.equal(res.ok, false, `an unreadable built-in face (${shown}) must not read green`);
      assert.ok(
        res.errors.some(
          (e) =>
            e.code === "TIDE_ROLE_TOOL_FACE_UNKNOWN" &&
            /^role 'tide-proposer' declares built-in tool face /.test(e.error) &&
            e.error.includes(shown) &&
            e.error.includes(TOOL_FACE_NAMES.join("|")),
        ),
        `TIDE_ROLE_TOOL_FACE_UNKNOWN row missing for ${shown}: ${JSON.stringify(res.errors)}`,
      );
    }
  }

  // M07 —— 搜索族「注入 duty face」单面可达（叶名带族前缀，`tavily_search`）。
  // 分支：`proposerFaceViolations` 的 `bookSearch("duty face tool", …)` 循环。
  {
    const pack = syntheticTidePack();
    const tableOnly = { ...TIDE_ROLE_TOOLS, "tide-proposer": [...TIDE_ROLE_TOOLS["tide-proposer"], "tavily_search"] };
    const res = judge(pack, { roleTools: tableOnly });
    assert.ok(
      forbids(res, /^role 'tide-proposer' duty face tool carries registry-search capability 'tavily_search' \(tavily\)/).length > 0,
      `duty-face search row missing: ${JSON.stringify(res.errors)}`,
    );
  }

  // M08a —— 搜索族「声明 server」单面可达：`serper-mcp` 写进 `mcpTools` 但不在
  // `mcpServers` ⇒ 不投放，只有声明面点名它。分支：`bookSearch("pack declaration server", …)`。
  {
    const pack = syntheticTidePack();
    pack.mcpServers.push({ registryName: "serper-mcp", allowTools: ["search"] });
    proposerOf(pack).resources.mcpTools["serper-mcp"] = ["search"];
    assert.equal(effectiveMcpTools(pack, proposerOf(pack))["serper-mcp"], undefined, "declared but not kept: nothing is delivered");
    const res = judge(pack);
    const rows = res.errors.filter((e) => /registry-search/.test(e.error));
    assert.ok(
      rows.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /^role 'tide-proposer' pack declaration server carries registry-search capability 'serper-mcp' \(serper\)/.test(e.error)),
      `declaration-server search row missing: ${JSON.stringify(res.errors)}`,
    );
    assert.ok(rows.every((e) => /pack declaration server/.test(e.error)), `only the declaration-server face should speak here: ${JSON.stringify(res.errors)}`);
  }

  // M08b —— 搜索族「声明叶」单面可达：中性名 gateway 上挂族前缀叶 `tavily_search`，
  // 声明但不保留 ⇒ 不投放。分支：`bookSearch("pack declaration tool", …)`。
  {
    const pack = syntheticTidePack();
    pack.mcpServers.push({ registryName: "search-gateway", allowTools: ["tavily_search"] });
    proposerOf(pack).resources.mcpTools["search-gateway"] = ["tavily_search"];
    assert.equal(effectiveMcpTools(pack, proposerOf(pack))["search-gateway"], undefined, "declared but not kept: nothing is delivered");
    const res = judge(pack);
    const rows = res.errors.filter((e) => /registry-search/.test(e.error));
    assert.ok(
      rows.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /^role 'tide-proposer' pack declaration tool carries registry-search capability 'tavily_search' \(tavily\)/.test(e.error)),
      `declaration-tool search row missing: ${JSON.stringify(res.errors)}`,
    );
    assert.ok(rows.every((e) => /pack declaration tool/.test(e.error)), `only the declaration-tool face should speak here: ${JSON.stringify(res.errors)}`);
  }

  // M09a —— 搜索族「物化 server」单面可达：保留 `serper-mcp` 但 `mcpTools` 无该键 ⇒
  // 整份 allowlist 生效，只有物化面点名它。分支：`bookSearch("delivered face server", …)`。
  {
    const pack = syntheticTidePack();
    pack.mcpServers.push({ registryName: "serper-mcp", allowTools: ["search"] });
    proposerOf(pack).resources.mcpServers.push("serper-mcp");
    assert.deepEqual(
      effectiveMcpTools(pack, proposerOf(pack))["serper-mcp"],
      ["search"],
      "kept with no mcpTools key: the whole allowlist materializes",
    );
    const res = judge(pack);
    const rows = res.errors.filter((e) => /registry-search/.test(e.error));
    assert.ok(
      rows.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /^role 'tide-proposer' delivered face server carries registry-search capability 'serper-mcp' \(serper\)/.test(e.error)),
      `delivered-server search row missing: ${JSON.stringify(res.errors)}`,
    );
    assert.ok(rows.every((e) => /delivered face server/.test(e.error)), `only the delivered-server face should speak here: ${JSON.stringify(res.errors)}`);
  }

  // M09b —— 搜索族「物化叶」单面可达：保留中性名 gateway（无 `mcpTools` 键）⇒ 整份
  // allowlist 的 `tavily_search` 真的下发，声明的 `mcpTools` 从未点它的名。
  // 分支：`bookSearch("delivered face tool", …)`。
  {
    const pack = syntheticTidePack();
    pack.mcpServers.push({ registryName: "search-gateway", allowTools: ["tavily_search"] });
    proposerOf(pack).resources.mcpServers.push("search-gateway");
    assert.deepEqual(
      effectiveMcpTools(pack, proposerOf(pack))["search-gateway"],
      ["tavily_search"],
      "the family-prefixed leaf must really arrive through materialization",
    );
    const res = judge(pack);
    const rows = res.errors.filter((e) => /registry-search/.test(e.error));
    assert.ok(
      rows.some((e) => e.code === "TIDE_ROLE_MCP_TOOLS_FORBIDDEN" && /^role 'tide-proposer' delivered face tool carries registry-search capability 'tavily_search' \(tavily\)/.test(e.error)),
      `delivered-tool search row missing: ${JSON.stringify(res.errors)}`,
    );
    assert.ok(rows.every((e) => /delivered face tool/.test(e.error)), `only the delivered-tool face should speak here: ${JSON.stringify(res.errors)}`);
  }

  // 负对照：未加任何变异的夹具仍然全绿（否则上面的「转红」都可能是夹具自己红）。
  assert.equal(judge(syntheticTidePack()).ok, true, JSON.stringify(judge(syntheticTidePack()).errors));
});

