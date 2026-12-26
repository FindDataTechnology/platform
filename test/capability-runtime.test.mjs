import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveCapabilitySet,
  validateCapabilityDeclarations,
  capabilityAtomsFromManifest,
} from "../packages/facet-kernel/src/capability-assembly.js";
import {
  buildRuntimeAssembly,
  verifyRuntimeAssembly,
  runtimeAssemblySummary,
  renderRuntimeAssemblyMarkdown,
  normalizeMemoryLayer,
} from "../lib/capability-runtime.js";

const CATALOG = [
  { id: "pack:skill-a", kind: "skill", ref: "skill-a", summary: "skill a", provides: ["skill-a"], triggers: ["goal"], roles: ["worker"], permissions: [] },
  { id: "pack:mcp-b", kind: "mcp", ref: "mcp-b", summary: "mcp b", provides: ["mcp-b"], triggers: ["goal"], permissions: [] },
  { id: "pack:api-c", kind: "api", ref: "GET /api/harness/runtime/assemblies", summary: "runtime api", binding: { method: "GET", path: "/api/harness/runtime/assemblies" }, permissions: ["api.read"] },
  { id: "pack:rbac-d", kind: "rbac", ref: "rbac:work.run", summary: "rbac action", binding: { resource: "work", action: "run" }, permissions: ["rbac.work.run"] },
  { id: "pack:knowledge-e", kind: "knowledge", ref: "docs/spec-driven-harness.md", summary: "knowledge e", triggers: ["goal"], permissions: [] },
  { id: "pack:tool-f", kind: "tool", ref: "verify-cli", summary: "tool f", triggers: ["goal"], permissions: [] },
];

function makeSet(permissions = ["api.read", "rbac.work.run"]) {
  return resolveCapabilitySet({
    goal: "goal runtime assembly",
    role: "worker",
    catalog: CATALOG,
    permissions,
    required: ["pack:mcp-b", "pack:api-c", "pack:rbac-d", "pack:knowledge-e", "pack:tool-f"],
  });
}

const MEMORY_PACK = {
  schema: "harness-memory-contract/1",
  version: "0123456789abcdef",
  address: { key: "hmem:default:finddata:project", scope: "project" },
  role: "worker",
  harness: { harness: "doubao-acp" },
  citations: [{ ref: "mem:entry-1", entryId: "entry-1" }, { ref: "mem:entry-2", entryId: "entry-2" }],
  narratives: [{ narrativeId: "n-1" }],
};

test("capability declarations accept api/rbac kinds with binding and reject malformed binding", () => {
  const manifest = {
    skills: [],
    mcpServers: [],
    capabilities: [
      { id: "api-x", kind: "api", ref: "POST /api/x", binding: { method: "POST", path: "/api/x" } },
      { id: "rbac-y", kind: "rbac", ref: "rbac:x.run", binding: { resource: "x", action: "run" } },
    ],
  };
  assert.deepEqual(validateCapabilityDeclarations(manifest.capabilities, { manifest }), []);
  const errs = validateCapabilityDeclarations([{ id: "api-z", kind: "api", ref: "x", binding: [] }], { manifest: { skills: [], mcpServers: [] } });
  assert.ok(errs.some((e) => e.code === "capability_binding_invalid"));
  const atoms = capabilityAtomsFromManifest(manifest, { pack: "demo" });
  assert.equal(atoms.find((a) => a.localId === "api-x").binding.method, "POST");
});

test("runtime assembly mounts capability kinds into an ephemeral sandbox and keeps capability+memory persistent", () => {
  const set = makeSet();
  assert.ok(set.selected.some((s) => s.kind === "api"));
  assert.ok(set.selected.some((s) => s.kind === "rbac"));
  const assembly = buildRuntimeAssembly({
    goal: set.goal,
    role: "worker",
    capabilitySet: set,
    catalog: CATALOG,
    memoryPack: MEMORY_PACK,
    permissions: ["api.read", "rbac.work.run"],
    session: { key: "goal:g-1", maxAttempts: 7 },
    tenantId: "t1",
    projectId: "finddata",
  });
  assert.equal(assembly.schema, "runtime-assembly/1");
  assert.match(assembly.assemblyId, /^asm:[0-9a-f]{16}$/);
  assert.equal(assembly.runtime.mode, "ephemeral-sandbox");
  assert.equal(assembly.runtime.boundary.workspaceWrites, "task-cwd-only");
  assert.equal(assembly.runtime.boundary.hostWrites, "forbidden");
  assert.deepEqual(assembly.runtime.boundary.persistentState, ["capability", "memory"]);
  assert.equal(assembly.runtime.session.key, "goal:g-1");
  assert.equal(assembly.runtime.session.resumable, true);
  assert.equal(assembly.runtime.session.maxAttempts, 7);
  assert.equal(assembly.runtime.mounted.apis.length, 1);
  assert.equal(assembly.runtime.mounted.apis[0].binding.path, "/api/harness/runtime/assemblies");
  assert.deepEqual(assembly.runtime.mounted.rbac[0].permissions, ["rbac.work.run"]);
  assert.equal(assembly.runtime.mounted.skills.length, 1);
  assert.equal(assembly.runtime.mounted.mcp.length, 1);
  assert.equal(assembly.runtime.mounted.knowledge.length, 1);
  assert.equal(assembly.runtime.mounted.tools.length, 1);
  assert.equal(assembly.persistentLayers.capability.persistent, true);
  assert.equal(assembly.persistentLayers.capability.digest, set.digest);
  assert.equal(assembly.persistentLayers.memory.persistent, true);
  assert.equal(assembly.persistentLayers.memory.attached, true);
  assert.equal(assembly.persistentLayers.memory.address, "hmem:default:finddata:project");
  assert.deepEqual(assembly.persistentLayers.memory.entryIds, ["entry-1", "entry-2"]);
  assert.deepEqual(assembly.persistentLayers.memory.narrativeIds, ["n-1"]);
  assert.deepEqual(verifyRuntimeAssembly(assembly), { ok: true, errors: [] });
  const summary = runtimeAssemblySummary(assembly);
  assert.equal(summary.capabilityCount, 6);
  assert.deepEqual(summary.mountedCounts, { skills: 1, mcp: 1, apis: 1, rbac: 1, knowledge: 1, tools: 1 });
  assert.equal(summary.memoryEntries, 2);
  assert.equal(summary.resumable, true);
  const md = renderRuntimeAssemblyMarkdown(assembly);
  assert.match(md, /运行时装配/);
  assert.match(md, /持久层 capability：6 项/);
  assert.match(md, /持久层 memory：地址 hmem:default:finddata:project · 2 条记忆/);
  assert.match(md, /mode=ephemeral-sandbox/);
  assert.match(md, /可恢复会话：key=goal:g-1/);
});

test("runtime assembly is deterministic and verification catches tampering", () => {
  const set = makeSet();
  const a = buildRuntimeAssembly({ goal: set.goal, role: "worker", capabilitySet: set, catalog: CATALOG, permissions: ["api.read", "rbac.work.run"] });
  const b = buildRuntimeAssembly({ goal: set.goal, role: "worker", capabilitySet: set, catalog: CATALOG, permissions: ["api.read", "rbac.work.run"] });
  assert.equal(a.digest, b.digest);
  assert.equal(a.assemblyId, b.assemblyId);
  assert.equal(a.persistentLayers.memory.attached, false);
  assert.equal(a.persistentLayers.memory.note, "no_memory_attached");
  const tampered = { ...a, goal: "tampered goal" };
  const res = verifyRuntimeAssembly(tampered);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => /digest/.test(e) || /goal/.test(e)));
});

test("runtime assembly fails closed on missing capability permissions and goal mismatch", () => {
  const set = makeSet();
  assert.throws(
    () => buildRuntimeAssembly({ goal: set.goal, capabilitySet: set, catalog: CATALOG, permissions: [] }),
    (err) => err.code === "RUNTIME_PERMISSION_DENIED" && /api\.read/.test(err.message),
  );
  assert.throws(
    () => buildRuntimeAssembly({ goal: "different goal", capabilitySet: set }),
    (err) => err.code === "RUNTIME_GOAL_MISMATCH",
  );
  assert.throws(
    () => buildRuntimeAssembly({ goal: set.goal, capabilitySet: null }),
    (err) => err.code === "CAPABILITY_SET_REQUIRED",
  );
});

test("normalizeMemoryLayer handles raw memory entries and empty packs", () => {
  const empty = normalizeMemoryLayer(MEMORY_PACK);
  assert.equal(empty.attached, true);
  assert.equal(empty.packVersion, "0123456789abcdef");
  const raw = normalizeMemoryLayer({ addressKey: "hmem:t:p:task:1", scope: "task:1", entries: [{ entryId: "e1" }, { id: "e2" }], version: "v2" });
  assert.deepEqual(raw.entryIds, ["e1", "e2"]);
  assert.equal(raw.address, "hmem:t:p:task:1");
  assert.equal(normalizeMemoryLayer(null).attached, false);
});