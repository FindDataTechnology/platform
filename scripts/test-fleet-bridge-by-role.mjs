#!/usr/bin/env node
// scope-fleet-bridge-by-role 1.1/1.2/2.1/2.2: per-role bridge rows.
//   node --test scripts/test-fleet-bridge-by-role.mjs
//
// The bridge mounts two satellites: `fleet` (report/escalate/dispatch/decision)
// and `fleet-architect` (fleet_apply/fleet_draft + architect reads). A row set
// that mounts both hands `fleet_apply` to every role. This file pins the three
// shapes that matter:
//   · a face (`allowedTools`) keeps only the servers it can reach — worker
//     loses `fleet-architect`, so fleet_apply is not even mounted;
//   · undefined keeps every server byte-identical (legacy composition);
//   · an empty face mounts nothing, and the trim is recorded as a readable fact.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_ROLE_TOOLS,
  FLEET_BRIDGE_SERVERS,
  FLEET_BRIDGE_SERVER_TOOLS,
  effectiveFleetAllowedTools,
  fleetBridgeAcpRows,
  fleetBridgeEndpoint,
  fleetBridgeMcpRows,
  roleNameFor,
  roleServerFilter,
  roleToolsFor,
} from "../agent-runner/fleet-bridge-rows.js";
import { recordBridgeTrim, bridgeTrimRecord } from "../agent-runner/fleet-bridge-rows.js";
import { fleetBridgeLastStatus, recordFleetBridgeStatus } from "../agent-runner/fleet-bridge.js";
import { composeDescriptor } from "../lib/agent-serving.js";
import { agentKeyFor, podKeyFor } from "../agent-runner/compose.js";
import { ChildManager } from "../agent-runner/manager.js";

const H = "http://127.0.0.1:12345";
const BASE = "http://gw.test:3100/api/runner-fleet";
const OPTS = { token: "tok", bridgeBase: BASE, owner: " Owner@Example.com ", hostToken: "ht", identity: { fleetId: "f1", memberId: "m1", persona: "p" } };

const serverNames = (rows, shape) => rows.map((r) => (shape === "dsh" ? r.config.serverName : r.name));

// ── (c) legacy: undefined keeps today's shape byte-identically ──────────────
test("legacy: no allowedTools keeps every server (byte-identical)", () => {
  assert.equal(roleServerFilter(undefined), null);
  assert.equal(roleServerFilter(null), null);

  const explicit = fleetBridgeEndpoint(H, { ...OPTS, allowedTools: undefined });
  const absent = fleetBridgeEndpoint(H, OPTS);
  assert.deepEqual(explicit, absent, "allowedTools:undefined is the same object shape as absent");
  assert.deepEqual(explicit.servers.map((s) => s.serverName), [...FLEET_BRIDGE_SERVERS]);

  // The whole row data — url and header record — must equal the pre-change
  // composition, not merely the server names.
  const expectedMcp = FLEET_BRIDGE_SERVERS.map((serverName) => ({
    id: `mcp-${serverName}`,
    name: "@deepseek-ai/dsh-mcp-client",
    config: {
      serverName,
      failOnStartupError: false,
      transport: "streamable-http",
      url: `${H}/${serverName}/mcp`,
      headers: explicit.servers.find((s) => s.serverName === serverName).headers,
    },
  }));
  assert.deepEqual(fleetBridgeMcpRows(H, OPTS), expectedMcp, "legacy dsh rows are byte-identical");
  assert.equal(fleetBridgeAcpRows(H, OPTS).length, FLEET_BRIDGE_SERVERS.length, "legacy ACP rows keep both servers");
});

// ── (a) conductor keeps both; worker keeps fleet only ───────────────────────
test("conductor keeps fleet + fleet-architect (the write face lives there)", () => {
  const keep = roleServerFilter(DEFAULT_ROLE_TOOLS.conductor);
  assert.ok(keep.has("fleet"));
  assert.ok(keep.has("fleet-architect"));

  const ep = fleetBridgeEndpoint(H, { ...OPTS, allowedTools: DEFAULT_ROLE_TOOLS.conductor });
  assert.deepEqual(ep.servers.map((s) => s.serverName), ["fleet", "fleet-architect"]);
});

test("worker gets fleet, NOT fleet-architect (fleet_apply is unreachable)", () => {
  const keep = roleServerFilter(DEFAULT_ROLE_TOOLS.worker);
  assert.ok(keep.has("fleet"));
  assert.ok(!keep.has("fleet-architect"), "worker must not hold the composition write face");

  const ep = fleetBridgeEndpoint(H, { ...OPTS, allowedTools: DEFAULT_ROLE_TOOLS.worker });
  assert.deepEqual(ep.servers.map((s) => s.serverName), ["fleet"]);

  // Both row builders agree: no fleet-architect row on either lane.
  const dsh = fleetBridgeMcpRows(H, { ...OPTS, allowedTools: DEFAULT_ROLE_TOOLS.worker });
  assert.deepEqual(serverNames(dsh, "dsh"), ["fleet"]);
  const acp = fleetBridgeAcpRows(H, { ...OPTS, allowedTools: DEFAULT_ROLE_TOOLS.worker });
  assert.deepEqual(serverNames(acp, "acp"), ["fleet"]);
  assert.equal(dsh.some((r) => r.config.url.includes("fleet-architect")), false, "no architect URL leaks through a worker row");
  // Nothing on the retained row names fleet_apply either: the tool list is the
  // server's, and the server that serves it was never mounted.
  assert.equal(FLEET_BRIDGE_SERVER_TOOLS.fleet.includes("fleet_apply"), false);
});

// ── (b) empty face → zero rows ───────────────────────────────────────────────
test("empty allowedTools → zero servers → zero rows (both shapes)", () => {
  assert.equal(roleServerFilter([]).size, 0);
  const ep = fleetBridgeEndpoint(H, { ...OPTS, allowedTools: [] });
  assert.deepEqual(ep.servers, [], "an explicit empty face mounts nothing");
  assert.deepEqual(fleetBridgeMcpRows(H, { ...OPTS, allowedTools: [] }), []);
  assert.deepEqual(fleetBridgeAcpRows(H, { ...OPTS, allowedTools: [] }), []);
});

// ── (d) no non-conductor default reaches fleet_apply/fleet_draft ────────────
test("no non-conductor default set contains fleet_apply/fleet_draft", () => {
  for (const [role, tools] of Object.entries(DEFAULT_ROLE_TOOLS)) {
    if (role === "conductor") continue;
    assert.ok(!tools.includes("fleet_apply"), `${role} must not default fleet_apply`);
    assert.ok(!tools.includes("fleet_draft"), `${role} must not default fleet_draft`);
  }
  // Even the conductor's default enumerates READS, not the write verbs: it
  // keeps the architect row through fleet_list/spec_read/turns_read.
  assert.ok(!DEFAULT_ROLE_TOOLS.conductor.includes("fleet_apply"));
  assert.ok(!DEFAULT_ROLE_TOOLS.conductor.includes("fleet_draft"));
  assert.ok(DEFAULT_ROLE_TOOLS.conductor.includes("fleet_list"));
  // steward's extra decision lane is the decision family, not the architect.
  assert.ok(DEFAULT_ROLE_TOOLS.steward.includes("decision_queue"));
  assert.ok(!roleServerFilter(DEFAULT_ROLE_TOOLS.steward).has("fleet-architect"));
});

// ── families / aliases / tool faces ──────────────────────────────────────────
test("tool families keep the server their leaves serve", () => {
  const keepFleet = roleServerFilter(["report", "escalate", "dispatch", "decision"]);
  assert.deepEqual([...keepFleet], ["fleet"], "family words resolve to their leaves, fleet-only");
  const keepArchitect = roleServerFilter(["fleet_list"]);
  assert.deepEqual([...keepArchitect], ["fleet-architect"], "a read leaf keeps the architect face alone");
});

test("toolFace resolves through its lane role (orchestrate→conductor, code→worker)", () => {
  const orchestrate = fleetBridgeEndpoint(H, { ...OPTS, toolFace: "orchestrate" });
  assert.deepEqual(orchestrate.servers.map((s) => s.serverName), ["fleet", "fleet-architect"]);
  const code = fleetBridgeEndpoint(H, { ...OPTS, toolFace: "code" });
  assert.deepEqual(code.servers.map((s) => s.serverName), ["fleet"]);
  // Unknown face = no opinion → legacy, never a silent empty face.
  const unknown = fleetBridgeEndpoint(H, { ...OPTS, toolFace: "no-such-face" });
  assert.deepEqual(unknown.servers.map((s) => s.serverName), [...FLEET_BRIDGE_SERVERS]);
});

test("roleNameFor/roleToolsFor resolve presets and composed ids; unknown is null", () => {
  assert.equal(roleNameFor("tide-dispatch"), "conductor");
  assert.equal(roleNameFor("tide-implementer"), "worker");
  assert.equal(roleNameFor("tide-reviewer"), "reviewer");
  assert.equal(roleNameFor("tide-verifier"), "verifier");
  assert.equal(roleNameFor("tide-steward"), "steward");
  assert.equal(roleNameFor("gate"), "verifier");
  assert.equal(roleNameFor("fleet-architect"), "conductor");
  assert.equal(roleNameFor("srv-pk1-tide-verifier"), "verifier", "composed preset ids resolve by their role token");
  assert.equal(roleNameFor("analyst"), null);
  assert.equal(roleNameFor("product-architect"), null, "'architect' alone is not conduction");
  assert.equal(roleToolsFor("analyst"), null);
  assert.deepEqual(roleToolsFor("tide-verifier"), [...DEFAULT_ROLE_TOOLS.verifier]);
});

// ── effective face for one descriptor (task 2.1) ────────────────────────────
test("effectiveFleetAllowedTools: declared bridge face wins, else role default, else legacy", () => {
  // Declared bridge keys are exact — including an empty array ("none").
  assert.deepEqual(effectiveFleetAllowedTools({ agentId: "worker", mcpTools: { fleet: [] } }), []);
  assert.deepEqual(
    effectiveFleetAllowedTools({ agentId: "worker", mcpTools: { "fleet-architect": ["fleet_list", "fleet_spec_read"] } }),
    ["fleet_list", "fleet_spec_read"],
  );
  // A face of unrelated tools is no statement about the bridge → role default.
  assert.deepEqual(
    effectiveFleetAllowedTools({ agentId: "tide-dispatch", mcpTools: { memory: ["memory_query"] } }),
    [...DEFAULT_ROLE_TOOLS.conductor],
  );
  // Unknown role + unrelated declared face → undefined = legacy all-servers.
  assert.equal(effectiveFleetAllowedTools({ agentId: "analyst", mcpTools: { memory: ["memory_query"] } }), undefined);
  assert.equal(effectiveFleetAllowedTools({ agentId: "analyst" }), undefined);
  // The post/preset names the role too (fleet_post.persona is what the fleet
  // route writes); an explicit descriptor.role wins over both.
  assert.deepEqual(effectiveFleetAllowedTools({ agentId: "a1", fleet_post: { persona: "tide-implementer" } }), [...DEFAULT_ROLE_TOOLS.worker]);
  assert.deepEqual(effectiveFleetAllowedTools({ role: "steward", agentId: "tide-implementer" }), [...DEFAULT_ROLE_TOOLS.steward]);
});

test("trim record: {trimmed, reason:'not_in_face'} is readable and clearable", () => {
  const stored = recordBridgeTrim({ trimmed: ["fleet-architect"], reason: "not_in_face" });
  assert.deepEqual(stored, { trimmed: ["fleet-architect"], reason: "not_in_face" });
  assert.deepEqual(bridgeTrimRecord(), { trimmed: ["fleet-architect"], reason: "not_in_face" });
  // Copies: a reader cannot mutate the runner's record.
  bridgeTrimRecord().trimmed.push("fleet");
  assert.deepEqual(bridgeTrimRecord().trimmed, ["fleet-architect"]);
  recordBridgeTrim(null);
  assert.equal(bridgeTrimRecord(), null);
  // Empty trim is "nothing cut" — not a record with an empty list.
  assert.equal(recordBridgeTrim({ trimmed: [] }), null);
});

// ── (2.1) the real spawn path: solo dsh + ACP ───────────────────────────────
const fakeClient = () => ({
  start: () => {},
  initialize: async () => ({ serverInfo: { name: "stub", version: "0" } }),
  subscribe: () => ({ next: () => new Promise(() => {}) }),
  stop: () => {},
});

const spawnRows = async ({ agentId, harness, fleetBridge, publicFacing = false }) => {
  const homeRoot = mkdtempSync(join(tmpdir(), "fbr-role-"));
  let captured = null;
  const registry = {
    names: () => ["dsh", "acp-claude-code"],
    kindOf: (n) => (n === "dsh" ? "dsh" : "acp"),
    canonicalName: (n) => n,
    create: (_name, opts) => {
      captured = { spec: opts.spawnSpec };
      return { start: async () => {}, stop: async () => {}, turn: async () => ({}) };
    },
  };
  const manager = new ChildManager({
    config: {
      homeRoot,
      cwd: "/srv/app",
      maxChildren: 4,
      turnTimeoutMs: 180_000,
      inputRequestMcpUrl: "http://127.0.0.1:9/input",
      inputRequestMcpToken: "irt",
      inputRequestMcpOwner: "deployer@example.com",
    },
    registryClient: {},
    harnessRegistry: registry,
    clientFactory: (spec) => {
      captured = { spec };
      return () => fakeClient();
    },
    log: { log: () => {}, warn: () => {}, error: () => {} },
  });
  if (fleetBridge) manager.fleetBridge = fleetBridge;
  const descriptor = composeDescriptor({
    packId: "pk",
    version: 1,
    manifest: { name: "pack", agents: [] },
    agent: { id: agentId, name: agentId, persona: "p", serving: { protocol: "a2a" } },
    skillPaths: [],
  });
  if (harness) descriptor.harness = harness;
  if (publicFacing) descriptor.public_facing = true;
  const entry = { path: `/packs/pk/${agentId}`, name: agentId, metadata: descriptor };
  await manager.acquire(entry);
  let rows;
  if (harness) {
    rows = captured.spec.acpMcpServers;
  } else {
    // The dsh spawn spec carries the patch list; the MCP rows live in the
    // materialized home's mcp.patch.yml (mcp.patch.yml is pushed into it).
    const patch = (captured.spec.patchPaths ?? []).find((p) => p.endsWith("mcp.patch.yml"));
    const text = patch && existsSync(patch) ? readFileSync(patch, "utf8") : "";
    const names = [];
    if (/serverName:\s*fleet(?!-)/.test(text)) names.push("fleet");
    if (/serverName:\s*fleet-architect\b/.test(text)) names.push("fleet-architect");
    rows = names.map((name) => ({ name }));
  }
  return { homeRoot, rows };
};

const cleanup = ({ homeRoot }) => rmSync(homeRoot, { recursive: true, force: true });
const fleetRowNames = (rows) => rows.filter((r) => FLEET_BRIDGE_SERVERS.includes(r.name ?? r.config?.serverName)).map((r) => r.name ?? r.config.serverName);

const BRIDGE = { origin: H, token: "tok", base: BASE, hostToken: "ht" };

await test("spawn: a worker's dsh home mounts only the fleet row (trim recorded)", async () => {
  const out = await spawnRows({ agentId: "worker", fleetBridge: BRIDGE });
  assert.deepEqual(fleetRowNames(out.rows), ["fleet"], "worker must not get a fleet-architect row");
  assert.deepEqual(bridgeTrimRecord(), { trimmed: ["fleet-architect"], reason: "not_in_face" });
  // The read face shows the cut on top of the boot verdict.
  recordFleetBridgeStatus(out.homeRoot, { state: "ok", origin: H }, { log() {}, warn() {} });
  assert.deepEqual(fleetBridgeLastStatus().trim, { trimmed: ["fleet-architect"], reason: "not_in_face" });
  cleanup(out);
});

await test("spawn: an ACP worker gets the same trimmed rows as dsh", async () => {
  const out = await spawnRows({ agentId: "worker", harness: "acp-claude-code", fleetBridge: BRIDGE });
  assert.deepEqual(fleetRowNames(out.rows), ["fleet"]);
  assert.deepEqual(bridgeTrimRecord(), { trimmed: ["fleet-architect"], reason: "not_in_face" });
  cleanup(out);
});

await test("spawn: a conductor keeps both bridge rows (no trim recorded)", async () => {
  const out = await spawnRows({ agentId: "tide-dispatch", harness: "acp-claude-code", fleetBridge: BRIDGE });
  assert.deepEqual(fleetRowNames(out.rows).sort(), ["fleet", "fleet-architect"]);
  assert.equal(bridgeTrimRecord(), null, "nothing cut → no trim fact");
  cleanup(out);
});

await test("spawn: public-facing exclusion runs first — a conductor face still mounts nothing", async () => {
  const out = await spawnRows({ agentId: "tide-dispatch", harness: "acp-claude-code", fleetBridge: BRIDGE, publicFacing: true });
  assert.deepEqual(fleetRowNames(out.rows), [], "public-facing wins before any face is applied");
  assert.equal(bridgeTrimRecord(), null, "a public exclusion is not a 'trimmed' story");
  cleanup(out);
});

// ── (2.1) the POD branch: one shared patch, so the face is the members' UNION ─
//
// A pod is ONE mcp.patch.yml for N homes: rows cannot be per-member. The union
// is the only honest face — a member's capability may never be cut because a
// co-hosted member is narrower. The per-member exact face stays the pod
// tool-filter's job (byPreset), which composition already writes.
const spawnPodRows = async ({ packId, agentIds }) => {
  const homeRoot = mkdtempSync(join(tmpdir(), `fbr-pod-${packId}-`));
  let captured = null;
  const registry = {
    names: () => ["dsh", "acp-claude-code"],
    kindOf: (n) => (n === "dsh" ? "dsh" : "acp"),
    canonicalName: (n) => n,
    create: (_name, opts) => {
      captured = { spec: opts.spawnSpec };
      return {
        start: async () => {},
        stop: async () => {},
        turn: async () => ({}),
        // The pod path probes these live methods before serving; without them
        // #spawnRouted silently falls back to SOLO — and a solo-only test would
        // prove nothing about the shared patch.
        request: async (method) =>
          method === "platform/capabilities"
            ? { methods: ["preset/set", "model/set", "session/cancel"] }
            : {},
      };
    },
  };
  const manager = new ChildManager({
    // podMode + the routes #groupEntries would have built: the same two maps
    // the real reconcile fills, so this drives the production #spawnPod path.
    config: { podMode: true, homeRoot, cwd: "/srv/app", maxChildren: 4, turnTimeoutMs: 180_000 },
    registryClient: {},
    harnessRegistry: registry,
    clientFactory: (spec) => {
      captured = { spec };
      return () => fakeClient();
    },
    log: { log: () => {}, warn: () => {}, error: () => {} },
  });
  manager.fleetBridge = BRIDGE;
  const entries = agentIds.map((agentId) => {
    const descriptor = composeDescriptor({
      packId,
      version: 1,
      manifest: { name: "pack", agents: [] },
      agent: { id: agentId, name: agentId, persona: `${agentId} persona`, serving: { protocol: "a2a" } },
      skillPaths: [],
    });
    return { path: `/packs/${packId}/${agentId}`, name: agentId, metadata: descriptor };
  });
  const childKey = podKeyFor(packId);
  manager.entries = new Map(entries.map((e) => [agentKeyFor(e), e]));
  manager.groups = new Map(entries.map((e) => [agentKeyFor(e), { childKey, pod: true }]));
  await manager.acquire(entries[0]);
  // Anti-vacuity: a fallback to solo would write <homeRoot>/<agentKey> instead.
  // Without this the test could pass twice over on the solo path and never
  // touch the shared-patch branch it exists for.
  assert.ok(existsSync(join(homeRoot, childKey)), `pod home ${childKey} must exist (the spawn must not have degraded to solo)`);
  // The pod home's shared MCP patch is what every member boots from.
  const patch = (captured.spec?.patchPaths ?? []).find((p) => p.endsWith("mcp.patch.yml"))
    ?? join(homeRoot, childKey, "profiles", "platform", "mcp.patch.yml");
  const text = existsSync(patch) ? readFileSync(patch, "utf8") : "";
  const names = [];
  if (/serverName:\s*fleet(?!-)/.test(text)) names.push("fleet");
  if (/serverName:\s*fleet-architect\b/.test(text)) names.push("fleet-architect");
  return { homeRoot, rows: names.map((name) => ({ name })) };
};

await test("spawn: a pod of workers mounts only the fleet row", async () => {
  const out = await spawnPodRows({ packId: "pkpod1", agentIds: ["tide-implementer", "tide-verifier"] });
  try {
    assert.deepEqual(fleetRowNames(out.rows), ["fleet"], "no conductor in the pod → no architect row for anyone");
    assert.deepEqual(bridgeTrimRecord(), { trimmed: ["fleet-architect"], reason: "not_in_face" });
  } finally {
    cleanup(out);
  }
});

await test("spawn: a mixed pod keeps the union (conductor's architect row survives)", async () => {
  const out = await spawnPodRows({ packId: "pkpod2", agentIds: ["tide-dispatch", "tide-implementer"] });
  try {
    assert.deepEqual(fleetRowNames(out.rows).sort(), ["fleet", "fleet-architect"], "the union keeps the conductor's face");
    assert.equal(bridgeTrimRecord(), null, "nothing cut → no trim fact");
  } finally {
    cleanup(out);
  }
});

// ── pack-driven (tide-v2-task-lease-acp-workers 5.7) ────────────────────────
//
// Everything above proves the FILTER is right. This block proves the tide roles
// pack is what drives it: the pack declares `resources.toolFace` per permission
// label (acp-readonly-role-tool-face's field), and the bridge face follows that
// declaration rather than `DEFAULT_ROLE_TOOLS` under it.
//
// Why not `resources.mcpTools['fleet']`: `fleet`/`fleet-architect` are
// runner-injected rows, not pack connections — declaring them in the pack's
// `mcpServers` would claim a connection the pack does not own (and the install
// path would then mount the satellite twice). `toolFace` is the declared
// channel, and `effectiveFleetAllowedTools` reads it before any name default.
//
// The descriptors below are name-BLIND on purpose (`agentId:"anon"`,
// `agentName:"anon"`): the only signal left is the pack's face, so a pass
// cannot come from the role alias table.
const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const PACKS_ROOT = process.env.FP_PACKS_ROOT || join(REPO, "..", "fleet-packs");
const ROLES_MANIFEST = join(PACKS_ROOT, "tide", "tide-coding-roles", "manifest.json");
const packSkip = existsSync(ROLES_MANIFEST) ? false : `fleet-packs checkout not found at ${PACKS_ROOT}`;

// The duty matrix (notes/role-tooling-research.md §三 + design D10). One row per
// role the pack declares; the point of the matrix is that the labels are NOT
// collapsed into three at the bridge either. tide-operator (运维岗, added to
// fleet-packs after the first six) shares the proposer's "docs" face, and like
// every non-conductor role gets only report_status + escalate at the bridge.
const TIDE_FACES = {
  "tide-dispatch": "orchestrate",
  "tide-proposer": "docs",
  "tide-implementer": "code",
  "tide-reviewer": "review",
  "tide-verifier": "verify",
  "tide-steward": "merge",
  "tide-operator": "docs",
};
const TIDE_BRIDGE = {
  "tide-dispatch": [
    "report_status", "escalate", "dispatch_post",
    "decision_queue", "decision_resolve", "decision_escalate_to_owner",
    "fleet_list", "fleet_spec_read", "fleet_turns_read",
  ],
  "tide-proposer": ["report_status", "escalate"],
  "tide-implementer": ["report_status", "escalate"],
  "tide-reviewer": ["report_status", "escalate"],
  "tide-verifier": ["report_status", "escalate"],
  "tide-steward": ["report_status", "escalate", "decision_queue", "decision_resolve", "decision_escalate_to_owner"],
  "tide-operator": ["report_status", "escalate"],
};
const HEAD_ONLY = ["fleet_list", "fleet_spec_read", "fleet_turns_read"];

const tidePack = () => JSON.parse(readFileSync(ROLES_MANIFEST, "utf8"));

await test("pack: every permission label declares the duty matrix's toolFace", { skip: packSkip }, () => {
  const roles = tidePack();
  // Roster equality, both ways: a pack role with no duty-matrix row (new role
  // not yet ruled on) and a stale row with no pack role both fail here.
  assert.deepEqual(roles.agents.map((a) => a.id).sort(), Object.keys(TIDE_FACES).sort(), "pack roster == duty matrix roster");
  for (const [id, face] of Object.entries(TIDE_FACES)) {
    const agent = roles.agents.find((a) => a.id === id);
    assert.ok(agent, `pack is missing ${id}`);
    assert.equal(agent.resources?.toolFace, face, `${id} must declare resources.toolFace='${face}'`);
  }
});

await test("pack: the declared face — not the role name — decides the bridge face", { skip: packSkip }, () => {
  const roles = tidePack();
  for (const agent of roles.agents) {
    const descriptor = {
      agentId: "anon",
      agentName: "anon",
      toolFace: agent.resources.toolFace,
      mcpTools: agent.resources.mcpTools,
    };
    const face = effectiveFleetAllowedTools(descriptor);
    assert.deepEqual([...face].sort(), [...TIDE_BRIDGE[agent.id]].sort(), `${agent.id}: ${JSON.stringify(face)}`);
  }
  // Anti-vacuity: the same descriptor WITHOUT the face falls to the name path,
  // and the name is anonymous — so the equality above cannot be the alias table
  // answering. (A pack that dropped toolFace would land here.)
  assert.equal(effectiveFleetAllowedTools({ agentId: "anon", agentName: "anon", mcpTools: {} }), undefined);
});

await test("pack: worker mounts fleet only — fleet_apply is not reachable", { skip: packSkip }, () => {
  const roles = tidePack();
  const worker = roles.agents.find((a) => a.id === "tide-implementer");
  const face = effectiveFleetAllowedTools({ toolFace: worker.resources.toolFace, mcpTools: worker.resources.mcpTools });
  const keep = roleServerFilter(face);
  assert.ok(keep.has("fleet"), "worker keeps the reporting lane");
  assert.ok(!keep.has("fleet-architect"), "worker must not mount the composition write face");
  assert.deepEqual(fleetBridgeAcpRows(H, { ...OPTS, allowedTools: face }).map((r) => r.name), ["fleet"]);
  // The dead tool is a real one on the satellite the worker no longer gets.
  assert.ok(FLEET_BRIDGE_SERVER_TOOLS["fleet-architect"].includes("fleet_apply"));
  assert.ok(!face.includes("fleet_apply") && !face.includes("fleet_draft"), "no write face for an implementer");
});

await test("pack: every non-conductor label is free of fleet_apply/fleet_draft", { skip: packSkip }, () => {
  const roles = tidePack();
  for (const agent of roles.agents.filter((a) => a.id !== "tide-dispatch")) {
    const face = effectiveFleetAllowedTools({ toolFace: agent.resources.toolFace, mcpTools: agent.resources.mcpTools });
    for (const write of ["fleet_apply", "fleet_draft"]) {
      assert.ok(!face.includes(write), `${agent.id} must not reach ${write}`);
    }
    assert.ok(!roleServerFilter(face).has("fleet-architect"), `${agent.id} must not mount fleet-architect`);
  }
});

await test("pack: conductor keeps exactly the read-only architect three", { skip: packSkip }, () => {
  const roles = tidePack();
  const conductor = roles.agents.find((a) => a.id === "tide-dispatch");
  const face = effectiveFleetAllowedTools({ toolFace: conductor.resources.toolFace, mcpTools: conductor.resources.mcpTools });
  const architect = face.filter((t) => FLEET_BRIDGE_SERVER_TOOLS["fleet-architect"].includes(t));
  assert.deepEqual([...architect].sort(), [...HEAD_ONLY].sort());
  assert.ok(roleServerFilter(face).has("fleet-architect"));
  const rows = fleetBridgeAcpRows(H, { ...OPTS, allowedTools: face }).map((r) => r.name);
  assert.deepEqual([...rows].sort(), ["fleet", "fleet-architect"]);
});

console.log("# fleet-bridge-by-role: all assertions executed");