// ── pack-face-references contract tests (openspec: pack-face-references) ─────────
//
// Exercises the unified resolution (resolveMcpReference), publish gate errors
// (mcpReferenceErrors), and the index shape (kind + members + aliases). Stubbed
// registry index — never hits the network.
//
// Run: node --test scripts/test-pack-face-references.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveMcpReference, registryServerIndex } from "../registry-bridge.js";
import { mcpReferenceErrors, toolGateErrors } from "../lib/publish-tool-gate.js";

function idx(entries) {
  const m = new Map();
  for (const e of entries) m.set(e.name, e);
  return m;
}

const manifest = (mcpServers) => ({ name: "test", mcpServers, agents: [{ id: "a", name: "A", persona: "p" }] });

// ── resolveMcpReference ────────────────────────────────────────────────────────

test("resolveMcpReference: face:true hits face entry, returns face endpoint + alias list", () => {
  const index = idx([
    { name: "quant", kind: "server", toolList: ["t1"], commercialTools: ["t1"], surfaceCountsOnly: false, endpoint: "https://reg/quant/mcp" },
    { name: "virtual-quant", kind: "face", toolList: ["alias1", "alias2"], commercialTools: ["alias1", "alias2"], surfaceCountsOnly: false, endpoint: "https://reg/virtual/quant/mcp", members: ["fd-quant"], aliasCount: 2 },
  ]);
  const r = resolveMcpReference({ name: "quant", face: true }, { index, mode: "publish" });
  assert.equal(r.kind, "face");
  assert.equal(r.endpoint, "https://reg/virtual/quant/mcp");
  assert.deepEqual(r.toolFace, ["alias1", "alias2"]);
  assert.deepEqual(r.members, ["fd-quant"]);
});

test("resolveMcpReference: face:true with no face → unresolved", () => {
  const index = idx([
    { name: "quant", kind: "server", toolList: ["t1"], commercialTools: ["t1"], surfaceCountsOnly: false, endpoint: "https://reg/quant/mcp" },
  ]);
  const r = resolveMcpReference({ name: "quant", face: true }, { index, mode: "publish" });
  assert.equal(r.kind, "unresolved");
  assert.match(r.reason, /no enabled aggregated face named 'quant'/);
});

test("resolveMcpReference: no face flag, same-name face+server → ambiguous in publish mode", () => {
  const index = idx([
    { name: "quant", kind: "server", toolList: ["t1"], commercialTools: ["t1"], surfaceCountsOnly: false, endpoint: "https://reg/quant/mcp" },
    { name: "virtual-quant", kind: "face", toolList: ["a1"], commercialTools: ["a1"], surfaceCountsOnly: false, endpoint: "https://reg/virtual/quant/mcp", members: ["fd-quant"], aliasCount: 1 },
  ]);
  const r = resolveMcpReference({ name: "quant", face: false }, { index, mode: "publish" });
  assert.equal(r.kind, "ambiguous");
});

test("resolveMcpReference: no face flag, same-name face+server → server with warn in install mode", () => {
  const index = idx([
    { name: "quant", kind: "server", toolList: ["t1"], commercialTools: ["t1"], surfaceCountsOnly: false, endpoint: "https://reg/quant/mcp" },
    { name: "virtual-quant", kind: "face", toolList: ["a1"], commercialTools: ["a1"], surfaceCountsOnly: false, endpoint: "https://reg/virtual/quant/mcp", members: ["fd-quant"], aliasCount: 1 },
  ]);
  const r = resolveMcpReference({ name: "quant", face: false }, { index, mode: "install" });
  assert.equal(r.kind, "server");
  assert.equal(r.warn, true);
  assert.match(r.reason, /both a backend server and an aggregated face/);
});

test("resolveMcpReference: no face flag, name ONLY exists as face → unresolved with onlyFace=true", () => {
  const index = idx([
    { name: "quant", kind: "face", toolList: ["a1"], commercialTools: ["a1"], surfaceCountsOnly: false, endpoint: "https://reg/virtual/quant/mcp", members: ["fd-quant"], aliasCount: 1 },
  ]);
  const r = resolveMcpReference({ name: "quant", face: false }, { index, mode: "install" });
  assert.equal(r.kind, "unresolved");
  assert.equal(r.onlyFace, true);
  assert.match(r.reason, /exists only as an aggregated face/);
});

test("resolveMcpReference: no index entry at all → unresolved", () => {
  const index = idx([]);
  const r = resolveMcpReference({ name: "ghost", face: false }, { index, mode: "publish" });
  assert.equal(r.kind, "unresolved");
  assert.match(r.reason, /no registry server, aggregated face, or platform builtin named 'ghost'/);
});

test("resolveMcpReference: entry without kind treated as server", () => {
  const index = idx([
    { name: "quant", toolList: ["t1"], commercialTools: ["t1"], surfaceCountsOnly: false, endpoint: "https://reg/quant/mcp" }, // no kind
  ]);
  const r = resolveMcpReference({ name: "quant", face: false }, { index, mode: "publish" });
  assert.equal(r.kind, "server");
  assert.equal(r.endpoint, "https://reg/quant/mcp");
});

test("resolveMcpReference: face entry under bare name (no server conflict) resolves to face when face:true", () => {
  const index = idx([
    { name: "quant", kind: "face", toolList: ["a1", "a2"], commercialTools: ["a1", "a2"], surfaceCountsOnly: false, endpoint: "https://reg/virtual/quant/mcp", members: ["fd-quant"], aliasCount: 2 },
  ]);
  const r = resolveMcpReference({ name: "quant", face: true }, { index, mode: "publish" });
  assert.equal(r.kind, "face");
  assert.equal(r.endpoint, "https://reg/virtual/quant/mcp");
  assert.deepEqual(r.toolFace, ["a1", "a2"]);
});

// ── mcpReferenceErrors (publish gate) ──────────────────────────────────────────

test("mcpReferenceErrors: same-name face+server without face flag → mcp_face_ambiguous", () => {
  const index = idx([
    { name: "quant", kind: "server", toolList: ["t1"], commercialTools: ["t1"], surfaceCountsOnly: false, endpoint: "https://reg/quant/mcp" },
    { name: "virtual-quant", kind: "face", toolList: ["a1"], commercialTools: ["a1"], surfaceCountsOnly: false, endpoint: "https://reg/virtual/quant/mcp", members: ["fd-quant"], aliasCount: 1 },
  ]);
  const m = manifest([{ registryName: "quant" }]);
  const errs = mcpReferenceErrors(m, { index, mode: "publish" });
  assert.equal(errs.length, 1);
  assert.equal(errs[0].code, "mcp_face_ambiguous");
  assert.match(errs[0].error, /ambiguous/);
});

test("mcpReferenceErrors: face:true with no face → mcp_face_not_found", () => {
  const index = idx([
    { name: "quant", kind: "server", toolList: ["t1"], commercialTools: ["t1"], surfaceCountsOnly: false, endpoint: "https://reg/quant/mcp" },
  ]);
  const m = manifest([{ registryName: "quant", face: true }]);
  const errs = mcpReferenceErrors(m, { index, mode: "publish" });
  assert.equal(errs.length, 1);
  assert.equal(errs[0].code, "mcp_face_not_found");
});

test("mcpReferenceErrors: name only exists as face, no face flag → mcp_reference_unresolved", () => {
  const index = idx([
    { name: "quant", kind: "face", toolList: ["a1"], commercialTools: ["a1"], surfaceCountsOnly: false, endpoint: "https://reg/virtual/quant/mcp", members: ["fd-quant"], aliasCount: 1 },
  ]);
  const m = manifest([{ registryName: "quant" }]);
  const errs = mcpReferenceErrors(m, { index, mode: "publish" });
  assert.equal(errs.length, 1);
  assert.equal(errs[0].code, "mcp_reference_unresolved");
});

test("mcpReferenceErrors: legacy manifest without face declaration on a name WITHOUT face collision → no errors (regression)", () => {
  const index = idx([
    { name: "quant", kind: "server", toolList: ["t1", "t2"], commercialTools: ["t1", "t2"], surfaceCountsOnly: false, endpoint: "https://reg/quant/mcp" },
    // NO face for "quant" — the collision case is handled separately
  ]);
  const m = manifest([{ registryName: "quant", allowTools: ["t1"] }]);
  const errs = mcpReferenceErrors(m, { index, mode: "publish" });
  assert.equal(errs.length, 0, "manifest without face flag on a name without face collision must not error");
});

test("mcpReferenceErrors: manifest without face flag on same-name face+server → mcp_face_ambiguous (NEW intended behavior)", () => {
  const index = idx([
    { name: "quant", kind: "server", toolList: ["t1", "t2"], commercialTools: ["t1", "t2"], surfaceCountsOnly: false, endpoint: "https://reg/quant/mcp" },
    { name: "virtual-quant", kind: "face", toolList: ["a1"], commercialTools: ["a1"], surfaceCountsOnly: false, endpoint: "https://reg/virtual/quant/mcp", members: ["fd-quant"], aliasCount: 1 },
  ]);
  const m = manifest([{ registryName: "quant", allowTools: ["t1"] }]);
  const errs = mcpReferenceErrors(m, { index, mode: "publish" });
  assert.equal(errs.length, 1);
  assert.equal(errs[0].code, "mcp_face_ambiguous");
});

// ── pack-manifest validation: face non-boolean rejected ────────────────────────

test("pack-manifest: face: 'true' string rejected", async () => {
  const { validatePackManifest } = await import("../lib/pack-manifest.js");
  const m = manifest([{ registryName: "quant", face: "true" }]);
  const errs = validatePackManifest(m);
  const faceErr = errs.find((e) => e.code === "mcp_face_not_boolean");
  assert.ok(faceErr, "must reject non-boolean face");
});

// ── toolGateErrors validates face reference against face alias set ────────────

test("toolGateErrors: face reference tool must be in face alias set", async () => {
  const index = idx([
    { name: "quant", kind: "face", toolList: ["alias1", "alias2"], commercialTools: ["alias1", "alias2"], surfaceCountsOnly: false, endpoint: "https://reg/virtual/quant/mcp", members: ["fd-quant"], aliasCount: 2 },
  ]);
  const m = manifest([{ registryName: "quant", face: true, allowTools: ["alias1", "ghost"] }]);
  const r = await toolGateErrors(m, (n) => resolveMcpReference({ name: n, face: true }, { index, mode: "publish" }).entry ?? null, { probe: null });
  const joined = r.errors.map((e) => e.error).join("\n");
  assert.match(joined, /ghost/);
});

test("toolGateErrors: face reference with tool in alias set passes", async () => {
  const index = idx([
    { name: "quant", kind: "face", toolList: ["alias1", "alias2"], commercialTools: ["alias1", "alias2"], surfaceCountsOnly: false, endpoint: "https://reg/virtual/quant/mcp", members: ["fd-quant"], aliasCount: 2 },
  ]);
  const m = manifest([{ registryName: "quant", face: true, allowTools: ["alias1", "alias2"] }]);
  const r = await toolGateErrors(m, (n) => resolveMcpReference({ name: n, face: true }, { index, mode: "publish" }).entry ?? null, { probe: null });
  assert.equal(r.errors.length, 0);
});

test("registryServerIndex: face entry has kind=face, members, aliasCount", async () => {
  const docs = {
    "/api/servers?limit=500": { servers: [{ path: "/fd-quant", tool_list: ["read", "search"] }] },
    "/api/virtual-servers": {
      virtual_servers: [{ path: "/virtual/quant", server_name: "quant", is_enabled: true }],
    },
    "/api/virtual-servers/virtual/quant": {
      path: "/virtual/quant",
      tool_mappings: [
        { tool_name: "read", alias: "read", backend_server_path: "/fd-quant" },
        { tool_name: "search", alias: "search", backend_server_path: "/fd-quant" },
        { tool_name: "write", alias: "write", backend_server_path: "/fd-quant" },
      ],
    },
  };
  const fetchImpl = async (endpoint) => {
    if (!(endpoint in docs)) throw new Error(`unexpected endpoint ${endpoint}`);
    return docs[endpoint];
  };
  const index = await registryServerIndex({ fetchImpl, maxAgeMs: 0 });
  const faceEntry = index.get("virtual-quant") ?? index.get("quant");
  assert.ok(faceEntry, "face should be indexed");
  assert.equal(faceEntry.kind, "face");
  assert.deepEqual(faceEntry.toolList.sort(), ["read", "search", "write"]);
  assert.deepEqual(faceEntry.members, ["/fd-quant"]);
  assert.equal(faceEntry.aliasCount, 3);
  assert.match(faceEntry.endpoint, /\/virtual\/quant\/mcp$/);
});
test("registryServerIndex: retries a transient registry timeout then succeeds", async () => {
  let listCalls = 0;
  const fetchImpl = async (endpoint) => {
    if (endpoint === "/api/servers?limit=500") {
      listCalls += 1;
      if (listCalls === 1) {
        const err = new Error("The operation was aborted due to timeout");
        err.name = "TimeoutError";
        throw err;
      }
      return { servers: [{ path: "/fd-open-data-mcp", tool_list: ["source_manifests"] }] };
    }
    if (endpoint === "/api/virtual-servers") return { virtual_servers: [] };
    throw new Error(`unexpected endpoint ${endpoint}`);
  };
  const index = await registryServerIndex({ fetchImpl, maxAgeMs: 0, retryDelayMs: 0 });
  assert.equal(listCalls, 2);
  const entry = index.get("fd-open-data-mcp");
  assert.ok(entry, "server should be indexed after retry");
  assert.deepEqual(entry.toolList, ["source_manifests"]);
  assert.match(entry.endpoint, /\/fd-open-data-mcp\/mcp$/);
});

test("registryServerIndex: surfaces the last error after exhausting retries", async () => {
  let listCalls = 0;
  const fetchImpl = async (endpoint) => {
    if (endpoint === "/api/servers?limit=500") {
      listCalls += 1;
      throw new Error("registry down");
    }
    if (endpoint === "/api/virtual-servers") return { virtual_servers: [] };
    throw new Error(`unexpected endpoint ${endpoint}`);
  };
  await assert.rejects(
    () => registryServerIndex({ fetchImpl, maxAgeMs: 0, attempts: 2, retryDelayMs: 0 }),
    /registry down/,
  );
  assert.equal(listCalls, 2);
});

// Regression guard (found on CI run 47503770551): a legacy manifest that
// declares NO tools and NO face refs used to bypass the publish tool gate
// entirely, so an unreachable registry could not turn it into a 503. Adding
// `face` must not change that — the ambiguity check may still fire on a real
// name collision, but the plain legacy publish stays a no-registry-round-trip.
test("publish gate: legacy manifest (no tools, no face) keeps the offline bypass", async () => {
  const { collectPublishVerdict } = await import("../gateway/pack-publish-gates.js");
  const _old = process.env.MARKET_REGISTRY_URL;
  // Point at an unresolvable registry so any round-trip would throw.
  process.env.MARKET_REGISTRY_URL = "http://127.0.0.1:9/never";
  try {
    const m = { name: "legacy-pack", version: "1.0.0", description: "d", skills: [], mcpServers: [{ registryName: "acme-tools" }] };
    const items = await collectPublishVerdict(m, { shortCircuit: false });
    const toolItems = items.filter((i) => i.gate === "tools");
    assert.equal(toolItems.length, 0, "a legacy reference-only manifest must not consult the registry");
  } finally {
    if (_old === undefined) delete process.env.MARKET_REGISTRY_URL; else process.env.MARKET_REGISTRY_URL = _old;
  }
});
