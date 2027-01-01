#!/usr/bin/env node
// ── facet-steward-team tests (add-facet-steward-team 1.1) ────────────────────
//
// Pins the 主理人团队 starter seed and its sequence entry:
//   - the seed passes the SAME shared template parser every official seed
//     clears (placeholder fill → parseFleetTemplate), with agents[] ↔
//     pack-preset posts 1:1 and NO cadence anywhere (five passive posts —
//     the team wakes when called, never on a timer);
//   - orchestration narrative: dispatch×4 (steward→four) + report×4
//     (four→steward), and every report edge follows the org tree;
//   - the STARTER_TEAMS entry is the single `steward` slot, leads the
//     sequence (design D1), and is SAME-SOURCED with the seed: the entry's
//     oneLine names every member title the seed declares, so a card can
//     never say N posts while the seed ships M.
//
// Run: node --test scripts/test-facet-steward-team.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const SEED_FILE = "facet-steward-team.seed.json";
const SEED_PATH = path.join(root, "docs/fleet-templates", SEED_FILE);

const { parseFleetTemplate } = await import("../server/fleet-template.js");
const { STARTER_TEAMS } = await import("../web/src/lib/packGuides.ts").catch(async () => {
  // Same plain-TS fallback the starter-sequence test uses (type stripping).
  const src = fs.readFileSync(path.join(root, "web/src/lib/packGuides.ts"), "utf8");
  const js = src
    .replace(/export interface[\s\S]*?\n}\n/g, "")
    .replace(/: PackGuide\b/g, "")
    .replace(/: StarterTeam\[\]/g, "")
    .replace(/: "steward" \| "preferred" \| "secondary" \| "advanced" \| "builder"/g, "")
    .replace(/: "preferred" \| "secondary" \| "advanced"/g, "")
    .replace(/: string;/g, ";")
    .replace(/: \[PackGuideStep, PackGuideStep, PackGuideStep\];/g, ";")
    .replace(/: PackPromptCard\[\];/g, ";");
  return import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);
});

const raw = JSON.parse(fs.readFileSync(SEED_PATH, "utf8"));
// The seed carries {{PACK_ID}} for the casting step to substitute — the same
// benign fill every official seed gets in the seed-library test.
const filled = JSON.parse(JSON.stringify(raw).replace(/\{\{([A-Z_]+)\}\}/g, (_, key) => (key === "PACK_ID" ? "pack_seed" : `${key.toLowerCase()}-ref`)));

test("seed passes the shared parser: five pack-preset posts, 1:1 agents, all passive", () => {
  const parsed = parseFleetTemplate(filled);
  assert.equal(parsed.ok, true, parsed.error);
  const members = parsed.template.members;
  assert.equal(members.length, 5, "five posts (主理人/寻队官/计划官/军师/书记)");

  // agents[] ↔ pack-preset posts 1:1 — every self-carried preset is bound by
  // exactly one post, no orphans.
  const boundPresetIds = members
    .filter((m) => m.target.kind === "pack-preset")
    .map((m) => m.target.presetId);
  assert.equal(boundPresetIds.length, members.length, "every post binds a self-carried pack-preset");
  assert.deepEqual([...boundPresetIds].sort(), raw.agents.map((a) => a.id).sort(), "agents[] 1:1 with posts");

  // All passive: no cadence posts — the steward team is called, not scheduled.
  assert.equal(members.filter((m) => m.cadence).length, 0, "five passive posts, zero cadence");
});

test("orchestration narrative: dispatch×4 steward→four, report×4 four→steward (tree-following)", () => {
  const parsed = parseFleetTemplate(filled);
  assert.equal(parsed.ok, true, parsed.error);
  const edges = parsed.template.orchestration?.edges ?? [];
  const dispatch = edges.filter((e) => e.kind === "dispatch");
  const report = edges.filter((e) => e.kind === "report");
  assert.ok(dispatch.length >= 4, `dispatch ≥ 4, found ${dispatch.length}`);
  assert.ok(report.length >= 4, `report ≥ 4, found ${report.length}`);
  for (const e of dispatch) assert.equal(e.from, "steward", `dispatch ${e.from}→${e.to} starts at the steward`);
  for (const e of report) {
    assert.equal(e.to, "steward", `report ${e.from}→${e.to} reports up to the steward`);
    // A report edge must follow the org tree (same rule the live validator pins).
    const child = parsed.template.members.find((m) => m.ref === e.from);
    assert.equal(child?.parentRef, "steward", `${e.from} is parented to the steward`);
  }
});

test("starter sequence: exactly one 自带 entry, leads the sequence, same-sourced with the seed", () => {
  const stewards = STARTER_TEAMS.filter((t) => t.role === "steward");
  assert.equal(stewards.length, 1, "exactly one steward slot");
  const entry = stewards[0];
  assert.equal(STARTER_TEAMS[0], entry, "自带球队 leads the sequence (design D1: 自带 → 首选 → 造队 → …)");
  assert.equal(entry.seedFile, SEED_FILE);
  assert.equal(entry.name, raw.fleet.name, "card name === seed fleet name");
  assert.ok(fs.existsSync(path.join(root, "docs/fleet-templates", entry.seedFile)), `${entry.seedFile} exists`);

  // Same source: the card's oneLine must name every member title the seed
  // declares — no "卡说 N 岗实为 M 岗" drift.
  const titles = raw.fleet.members.map((m) => m.title);
  assert.equal(titles.length, 5);
  for (const title of titles) {
    assert.ok(entry.oneLine.includes(title), `card oneLine names the seed post '${title}'`);
  }
});

// ── 团队记忆与知库声明（steward-team-memory-wiring 1.1）──────────────────────
//
// The pack declares a team `memory` block and the two MCP references its five
// posts run on. These tests pin three things the runtime cannot check by itself:
//   - the declaration is LEGAL (the shared validators accept it with zero
//     errors — a pack that names an address or a key outside the closed
//     vocabulary must be refused, not silently ignored);
//   - every post's reference RESOLVES to a declared registryName, and the
//     memory declaration names the SAME server the ACP obligation gate mounts;
//   - manifest and seed are the SAME declaration (two files, one source).
// Plus a red-direction test: each broken variant must actually be refused,
// proving the gate has teeth on the real file shape (not just on a happy path).

const MANIFEST_PATH = path.join(root, "packs/facet-steward-team/manifest.json");
const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));

const { validateMemoryBlock, READ_SCOPES, STORE_HOMES, WRITE_AUTHORITIES } = await import("../lib/pack-memory.js");
const { validatePackManifest } = await import("../lib/pack-manifest.js");
const { MEMORY_OBLIGATION_NAME } = await import("../facet/cli/acp-obligations.mjs");

const MEMORY_EXPECTED = {
  store: { home: "member" },
  read: { scope: "own+shared", budget: 1200 },
  write: { authority: "private" },
  process: { distill: "on" },
};
// The tool leaves each post actually gets. fd-memory carries read AND write
// (the duty round recalls before the round and records after it); library and
// zhiyu-manager are the team's lookup and collaboration toolkits.
const MCP_EXPECTED = {
  "fd-memory": ["memory_query", "memory_recent", "memory_read_page", "memory_overview", "memory_handoff_list", "memory_write_page", "memory_handoff_begin", "memory_handoff_accept"],
  "library": ["list_library", "search_library", "read_document", "fetch_document_file"],
  "zhiyu-manager": ["zhiyu_rooms_read", "zhiyu_room_read", "zhiyu_notices_read", "zhiyu_propose_create_room", "zhiyu_propose_invite", "zhiyu_propose_update_room", "zhiyu_propose_end_room"],
  "fleet": ["report_status", "escalate", "dispatch_post", "decision_queue", "decision_resolve", "decision_escalate_to_owner"],
  "steward": ["steward_profile_read", "steward_remember", "steward_market_search"],
};
const TOOLKITS_EXPECTED = {
  memory: ["fd-memory"],
  library: ["library"],
  zhiyu: ["zhiyu-manager"],
  fleet: ["fleet"],
  steward: ["steward"],
};
const AGENT_TOOLKITS_EXPECTED = {
  steward: ["memory", "library", "zhiyu", "fleet", "steward"],
  scout: ["memory", "library", "zhiyu", "steward"],
  planner: ["memory", "library", "zhiyu"],
  strategist: ["memory", "library", "zhiyu"],
  scribe: ["memory", "library", "zhiyu"],
};

const codesOf = (errors) => errors.map((e) => e.code).filter(Boolean);
const filledManifest = () => JSON.parse(JSON.stringify(manifest));

test("team memory declaration: legal five axes on both manifest and seed", () => {
  for (const [label, doc] of [["manifest", manifest], ["seed", filled]]) {
    assert.deepEqual(doc.memory, MEMORY_EXPECTED, `${label} declares the four axes + process block verbatim`);
    assert.deepEqual(validateMemoryBlock(doc.memory, "memory"), [], `${label} memory block validates with zero errors`);
    // The closed vocabularies the declaration's values come from — asserted by
    // membership so a renamed enum fails here with a readable message.
    assert.ok(STORE_HOMES.includes(doc.memory.store.home));
    assert.ok(READ_SCOPES.includes(doc.memory.read.scope));
    assert.ok(WRITE_AUTHORITIES.includes(doc.memory.write.authority));
  }
});

test("mcpServers and toolkits: five posts reference only declared servers/toolkits", () => {
  for (const [label, doc] of [["manifest", manifest], ["seed", filled]]) {
    const declared = new Map((doc.mcpServers ?? []).map((m) => [m.registryName, m]));
    assert.deepEqual([...declared.keys()].sort(), Object.keys(MCP_EXPECTED).sort(), `${label} declares exactly the five servers`);
    for (const [name, tools] of Object.entries(MCP_EXPECTED)) {
      assert.deepEqual(declared.get(name).allowTools, tools, `${label} ${name} narrows to its tool leaves`);
    }
    // Same server the ACP obligation gate mounts into every ACP session — if
    // these two names drifted, the declaration would point at nothing.
    assert.ok(declared.has(MEMORY_OBLIGATION_NAME), `${label} declares the server the obligation gate mounts (${MEMORY_OBLIGATION_NAME})`);

    const toolkits = new Map((doc.toolkits ?? []).map((t) => [t.id, t]));
    assert.deepEqual([...toolkits.keys()].sort(), Object.keys(TOOLKITS_EXPECTED).sort(), `${label} declares the expected toolkits`);
    for (const [id, servers] of Object.entries(TOOLKITS_EXPECTED)) {
      assert.deepEqual(toolkits.get(id).mcpServers, servers, `${label} toolkit ${id} narrows to ${servers.join(",")}`);
      for (const ref of servers) assert.ok(declared.has(ref), `${label} toolkit ${id} reference '${ref}' resolves to a declared registryName`);
    }

    for (const agent of doc.agents) {
      assert.deepEqual(agent.resources.toolkits, AGENT_TOOLKITS_EXPECTED[agent.id], `${label} ${agent.id} carries the declared toolkits`);
      for (const ref of agent.resources.toolkits) {
        assert.ok(toolkits.has(ref), `${label} ${agent.id} toolkit reference '${ref}' resolves to a declared toolkit`);
      }
    }
    assert.equal(doc.agents.length, 5, `${label} still has five posts`);
  }
});

test("manifest and seed are ONE declaration: memory, mcpServers, toolkits and per-agent refs agree", () => {
  assert.deepEqual(manifest.memory, filled.memory, "memory block identical");
  assert.deepEqual(manifest.mcpServers, filled.mcpServers, "mcpServers identical");
  assert.deepEqual(manifest.toolkits, filled.toolkits, "toolkits identical");
  assert.deepEqual(
    manifest.agents.map((a) => [a.id, a.resources?.toolkits]),
    filled.agents.map((a) => [a.id, a.resources?.toolkits]),
    "per-agent toolkit lists identical",
  );
});

test("negative: a broken declaration is refused by the shared gate (criterion has teeth)", () => {
  // Each case is a real way a pack could get this wrong; each must produce an
  // error the validator names, on the real manifest shape. Memory failures carry
  // explicit codes; the reference check derives its code from the message, so
  // those two are matched on the message instead of pinning a derived slug.
  const cases = [
    ["store.home names an address instead of a store", (m) => { m.memory.store.home = "/var/lib/fd-memory"; }, { code: "store_home_addressed" }],
    ["read.scope is a value no reader executes", (m) => { m.memory.read.scope = "own"; }, { code: "read_scope_unexecutable" }],
    ["read.budget is out of range", (m) => { m.memory.read.budget = 5000; }, { code: "read_budget_invalid" }],
    ["schema.key_by is outside the closed vocabulary", (m) => { m.memory.schema = { key_by: "task" }; }, { code: "schema_key_by_invalid" }],
    ["process.distill is not a known switch", (m) => { m.memory.process.distill = "sometimes"; }, { code: "process_distill_invalid" }],
    [
      "a post references a toolkit the pack does not declare",
      (m) => { m.agents[0].resources.toolkits = ["fd-unknown"]; },
      { message: /declares toolkit 'fd-unknown' in resources\.toolkits/ },
    ],
    [
      "the declared server is dropped while a toolkit still references it",
      (m) => { m.mcpServers = m.mcpServers.filter((s) => s.registryName !== "fd-memory"); },
      { message: /toolkits\[0\]\.mcpServers\[0\] references 'fd-memory'/ },
    ],
  ];
  for (const [what, mutate, expect] of cases) {
    const broken = filledManifest();
    mutate(broken);
    const errors = validatePackManifest(broken);
    const hit = expect.code
      ? codesOf(errors).includes(expect.code)
      : errors.some((e) => expect.message.test(e.error));
    assert.ok(hit, `${what} → expected ${expect.code ?? expect.message}, got ${JSON.stringify(errors.map((e) => [e.code, e.error]))}`);
  }
  // The unbroken declaration stays clean — the reds above are caused by the
  // mutation, not by the file already being broken.
  assert.deepEqual(validatePackManifest(filledManifest()), [], "unmutated manifest validates clean");
});
