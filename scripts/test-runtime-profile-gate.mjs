#!/usr/bin/env node
// ── Runtime profile: two gate proofs before any other tier logic ─────────────
//
// (openspec: runtime-profile-tiers-and-subagents)
//
// A) WRITE-FACE REJECTION: an unknown `runtimeProfile` is refused structurally
//    at the deploy config write surface (400 + RUNTIME_PROFILE_UNKNOWN, available
//    tiers listed), and the rejection lands BEFORE the registry GET/PUT — the
//    stored deployment config is unchanged.
//
// B) STANDARD EQUIVALENCE: the default (no declared tier) materializes no
//    runtime-profile patch, and its ONE added overlay is the fork drop — the
//    service face exposes a single dispatch tool (task 6.1 / D5). Two standard
//    homes hash identical. A service-reception tier is the negative control: it
//    DOES write the runtime-profile patch, proving the writer is wired rather
//    than a silent no-op.
//
// Run: node --test scripts/test-runtime-profile-gate.mjs

import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { test } from "node:test";
import yaml from "js-yaml";

const tmpRoot = mkdtempSync(path.join(tmpdir(), "runtime-profile-gate-"));
test.after(() => rmSync(tmpRoot, { recursive: true, force: true }));

import { createPackRegistry, registerPackRoutes } from "../gateway/packs.js";

// ── Registry wire stub (same shape as test-deployment-secrets.mjs) ─────────────

function stubRegistryWire() {
  const agents = new Map();
  const calls = { skills: [], agents: [] };
  return {
    agents,
    calls,
    async fetch(rawUrl, init = {}) {
      const url = String(rawUrl).split("?")[0];
      const body = init.body ? JSON.parse(init.body) : null;
      let m = url.match(/^\/api\/agents\/(.+)\/toggle$/);
      if (m && init.method === "POST") {
        return { ok: true, status: 200, json: async () => ({ message: "ok", path: m[1], is_enabled: true }) };
      }
      if (url === "/api/agents" && !init.method) {
        return { ok: true, status: 200, json: async () => ({ agents: Array.from(agents.values()) }) };
      }
      m = url.match(/^\/api\/agents\/(.+)$/);
      if (m && !init.method) {
        if (agents.has(m[1])) return { ok: true, status: 200, json: async () => agents.get(m[1]) };
        return { ok: false, status: 404, json: async () => ({ detail: "not found" }) };
      }
      if (m && (init.method === "PUT" || init.method === "POST")) {
        calls.agents.push({ path: m[1], body });
        agents.set(m[1], body);
        return { ok: true, status: 200, json: async () => ({ path: m[1], ...body }) };
      }
      if (url === "/api/agents/register" && init.method === "POST") {
        calls.agents.push({ path: body.path, body });
        agents.set(body.path, body);
        return { ok: true, status: 201, json: async () => ({ path: body.path, ...body }) };
      }
      return { ok: false, status: 404, json: async () => ({ detail: `no stub route for ${init.method} ${url}` }) };
    },
  };
}

const MANIFEST = {
  name: "档位门测试包",
  description: "runtime profile gate e2e",
  skills: [{ name: "rp-skill", description: "d", content: "# c" }],
  mcpServers: [],
  agents: [{ id: "rp-agent", name: "RP", persona: "p", serving: { protocol: "a2a" } }],
};

async function harness() {
  const file = path.join(tmpRoot, `packs-${Math.random().toString(36).slice(2)}.db`);
  const registry = createPackRegistry({ file });
  const { id } = registry.publish({ email: "author@x", manifest: MANIFEST });
  const app = express();
  const wire = stubRegistryWire();
  registerPackRoutes(app, {
    registry,
    resolveUser: () => ({ email: "author@x", groups: ["creators"] }),
    rejectUnauthenticated: (_q, r) => r.status(401).json({ error: "auth" }),
    creatorGroups: ["creators"],
    adminGroups: ["admin"],
    deployConfig: {
      registryUrl: "https://mcp.example.test",
      token: "runner-svc-token",
      runnerBaseUrl: "http://runner:8790",
      packsPublicBase: "https://packs.example.test",
      fetchImpl: wire.fetch,
      sub2api: null,
    },
  });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    registry, packId: id, wire,
    close: () => new Promise((r) => server.close(r)),
    call: (method, p, body) =>
      fetch(base + p, {
        method,
        headers: body ? { "Content-Type": "application/json" } : {},
        body: body ? JSON.stringify(body) : undefined,
      }).then(async (res) => ({ status: res.status, body: await res.json().catch(() => ({})) })),
  };
}

test("A) unknown runtimeProfile is rejected at the write face; stored config unchanged", async () => {
  const h = await harness();
  try {
    // A deployment row exists (the deploy route's billing/mint lane is out of
    // scope for this gate; recordDeployment is the same bookkeeping row it writes).
    h.registry.recordDeployment({
      packId: h.packId,
      agentId: "rp-agent",
      version: 1,
      agentPath: `/packs/${h.packId}/rp-agent`,
      skillPaths: [],
      email: "author@x",
    });
    const row = h.registry.deployments(h.packId)[0];
    assert.ok(row, "a deployment row exists");

    // Seed the live registry entry with an existing override + effective model,
    // the state a rejected write must leave untouched.
    const entryPath = row.agentPath.replace(/^\/+/, "");
    h.wire.agents.set(entryPath, {
      path: row.agentPath,
      metadata: { config_overrides: { model: "m-in" }, effective_model: "m-in" },
    });
    const putCountBefore = h.wire.calls.agents.length;

    // Unknown tier → structured 400, tiers listed, before any registry write.
    const bad = await h.call("PUT", `/api/packs/${h.packId}/deployments/${row.agentId}/config`, { runtimeProfile: "turbo-tier" });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, "RUNTIME_PROFILE_UNKNOWN");
    assert.match(bad.body.error, /standard, service-minimal, service-reception/);

    // The rejected write landed NO registry PUT; the stored entry is intact.
    const putCountAfter = h.wire.calls.agents.length;
    assert.equal(putCountAfter, putCountBefore, "rejected write must not persist a registry entry");
    const stored = h.wire.agents.get(entryPath);
    assert.deepEqual(stored.metadata.config_overrides, { model: "m-in" });
    assert.equal(stored.metadata.effective_model, "m-in");
    assert.equal(stored.metadata.effective_runtime_profile, undefined, "no tier metadata leaked on rejection");

    // A non-string tier value is refused the same way.
    const badShape = await h.call("PUT", `/api/packs/${h.packId}/deployments/${row.agentId}/config`, { runtimeProfile: 42 });
    assert.equal(badShape.status, 400);
    assert.equal(badShape.body.code, "RUNTIME_PROFILE_UNKNOWN");
  } finally {
    await h.close();
  }
});

// ── B) standard materialization equivalence ────────────────────────────────────

const { materializeAgentHome, agentKeyFor, mcpEntry } = await import("../agent-runner/compose.js");

const BASE_ENTRY = {
  path: "/packs/pk-abc/pack-fingpt",
  supported_protocol: "a2a",
  is_enabled: true,
  name: "FingPt Analyst",
  description: "Financial analysis over A2A",
  version: "3",
  capabilities: { streaming: true },
  skills: [],
  tags: ["金融"],
  metadata: {
    protocol: "a2a",
    packId: "pk-abc",
    packVersion: 3,
    agentId: "pack-fingpt",
    agentName: "FingPt 分析师",
    persona: "你是严谨的金融分析师。",
    skills: ["packs/pk-abc/fin-statement-analysis"],
    mcpServers: ["fd-open-data-mcp"],
  },
};

// Text patches embed the absolute home root (skills root, bridge copy targets).
// Normalize that prefix to `<home>` before hashing so two homes in different
// temp dirs compare on content, not on the scratch path.
function snapshot(dir) {
  const out = {};
  const walk = (rel) => {
    const abs = path.join(dir, rel);
    for (const ent of readdirSync(abs, { withFileTypes: true })) {
      const relPath = rel ? path.join(rel, ent.name) : ent.name;
      if (ent.isDirectory()) walk(relPath);
      else {
        const buf = readFileSync(path.join(abs, ent.name));
        const text = buf.toString("utf8").replaceAll(dir, "<home>");
        out[relPath] = crypto.createHash("sha256").update(text).digest("hex");
      }
    }
  };
  walk("");
  return out;
}

async function composeHome(tag, entry) {
  const homeRoot = path.join(tmpRoot, tag);
  const spec = await materializeAgentHome({
    homeRoot,
    agentKey: agentKeyFor(entry),
    entry,
    skillContents: { "packs/pk-abc/fin-statement-analysis": "# 财报分析\nstep 1" },
    mcpServers: [mcpEntry("fd-open-data-mcp", { url: "https://mcp.example.test/fd-open-data-mcp/mcp", token: "tok" })],
  });
  return spec;
}

test("B1) standard (no declared tier) writes no runtime-profile patch; the tool-face patch carries ONLY the fork drop", async () => {
  const spec = await composeHome("std", BASE_ENTRY);
  const profileDir = path.join(spec.home, "profiles", "platform");
  const files = readdirSync(profileDir);
  // Runtime-profile overlay stays absent for standard (byte-identical tier axes).
  assert.ok(!files.includes("runtime-profile.patch.yml"), "standard must not write a runtime-profile patch");
  // Contract change (runtime-profile-tiers-and-subagents 6.1 / D5): the service
  // face exposes one dispatch tool. The face overlay now lands even for the
  // standard `full` face, disabling fork and nothing else.
  assert.ok(files.includes("tool-face.patch.yml"), "standard writes the fork-drop face overlay");
  const face = yaml.load(readFileSync(path.join(profileDir, "tool-face.patch.yml"), "utf8"));
  assert.deepEqual(face, [{ id: "tool-subagent-fork", disabled: true }]);
  // The legacy patch count grows by exactly that one overlay (pre-change five).
  assert.equal(spec.patchPaths.length, 6, `patch set: ${spec.patchPaths.map((p) => path.basename(p)).join(", ")}`);
  assert.equal(spec.patchPaths.at(-1), path.join(profileDir, "tool-face.patch.yml"), "the face overlay composes last");
});

test("B2) two standard homes hash identical (deterministic, no tier-derived drift)", async () => {
  const first = await composeHome("std-a", BASE_ENTRY);
  const second = await composeHome("std-b", BASE_ENTRY);
  assert.deepEqual(snapshot(first.home), snapshot(second.home));
});

test("B3) negative control: a service-reception tier DOES write the runtime-profile patch", async () => {
  const reception = { ...BASE_ENTRY, metadata: { ...BASE_ENTRY.metadata, runtime_profile: "service-reception" } };
  const spec = await composeHome("reception", reception);
  const profileDir = path.join(spec.home, "profiles", "platform");
  assert.ok(existsSync(path.join(profileDir, "runtime-profile.patch.yml")), "non-standard tier must write its profile patch");
  const patch = readFileSync(path.join(profileDir, "runtime-profile.patch.yml"), "utf8");
  // Reception narrows the subagent pool to 0 and disables the shell/fs/web rows.
  assert.match(patch, /id: "?subagent"?[\s\S]*maxActiveSubagents: 0/);
  assert.match(patch, /tool-bash/);
});

// ── C) Group 4 materialization axes ──────────────────────────────────────────

import {
  subagentToolRows,
  toolFaceDropRows,
  filterCoreStartupMcp,
  resolveRuntimeProfile,
  upstreamCompositionRowIds,
  splitUnknownDisabledRows,
  composeRuntimeProfilePatch,
} from "../dsh-profile.js";
import { tierRequiredKnobs } from "../lib/pack-manifest.js";
import { runtimeKnobsFor } from "../lib/harness-catalog.js";

test("C1) subagent rows derive from one list; lane closes at slot 0, opens above, fork always off", () => {
  const rows = subagentToolRows();
  assert.equal(rows.length, 3, "three dispatch/control rows (fork is its own forced drop)");
  assert.ok(!rows.includes("tool-subagent-fork"), "fork is not part of the openable lane");
  const fullZero = toolFaceDropRows("full", { subagentMax: 0 });
  for (const r of rows) assert.ok(fullZero.includes(r), `full/0 drops ${r}`);
  const fullOpen = toolFaceDropRows("full", { subagentMax: 2 });
  for (const r of rows) assert.ok(!fullOpen.includes(r), `full/2 keeps ${r}`);
  // Fork is dropped on every face and every slot (D5: one dispatch tool).
  for (const face of ["full", "chat"]) {
    for (const subagentMax of [0, 2]) {
      assert.ok(toolFaceDropRows(face, { subagentMax }).includes("tool-subagent-fork"), `${face}/${subagentMax} drops fork`);
    }
  }
  // chat face strips the subagent rows regardless of the slot.
  for (const r of rows) assert.ok(toolFaceDropRows("chat", { subagentMax: 2 }).includes(r));
});

test("C1b) exactly one subagent row-name list lives in the materialization source", () => {
  const src = readFileSync(path.join(import.meta.dirname, "..", "dsh-profile.js"), "utf8");
  const forkHits = src.match(/tool-subagent-fork/g) ?? [];
  assert.equal(forkHits.length, 1, `fork row appears once, got ${forkHits.length} hits`);
});

test("C2) every minimal disable row exists upstream; injected unknown row warns and drops", () => {
  const upstream = upstreamCompositionRowIds();
  for (const id of ["service-minimal", "service-reception"]) {
    const tier = resolveRuntimeProfile(id);
    const { keep, missing } = splitUnknownDisabledRows(tier.disabledRows, upstream);
    assert.deepEqual(missing, [], `${id}: no unknown rows`);
    assert.ok(keep.length > 0, `${id}: rows actually disabled`);
  }
  // Drop one real upstream row out of the allowed set: it must be named in a
  // warn and skipped from the composed patch.
  const keptRow = resolveRuntimeProfile("service-reception").disabledRows[0];
  const slimUpstream = upstream.filter((id) => id !== keptRow);
  const warnLines = [];
  const rows = composeRuntimeProfilePatch("service-reception", {
    upstreamRowIds: slimUpstream,
    warn: (m) => warnLines.push(m),
  });
  assert.ok(warnLines.some((m) => m.includes(keptRow)), `warn names ${keptRow}`);
  assert.ok(!rows.some((r) => r.id === keptRow), `unknown row ${keptRow} not written`);
});

test("C3) core startup narrows to the deployment-configured core MCP set", () => {
  const entries = [
    { id: "core-a", config: { serverName: "core-a" } },
    { id: "deferred-b", config: { serverName: "deferred-b" } },
  ];
  const kept = filterCoreStartupMcp(entries, { MCP_STARTUP_CORE: "core-a" });
  assert.deepEqual(kept.map((e) => e.id), ["core-a"]);
  // id fallback when config.serverName is absent.
  const byId = filterCoreStartupMcp([{ id: "core-a" }], { MCP_STARTUP_CORE: "core-a" });
  assert.equal(byId.length, 1);
});

test("C4) subagent slots: standard 8 (no patch row), minimal/reception 0", () => {
  assert.equal(resolveRuntimeProfile("standard").subagents.max, 8);
  assert.equal(composeRuntimeProfilePatch("standard", {}), null, "standard writes no profile patch");
  for (const id of ["service-minimal", "service-reception"]) {
    assert.equal(resolveRuntimeProfile(id).subagents.max, 0);
    const rows = composeRuntimeProfilePatch(id, { upstreamRowIds: upstreamCompositionRowIds() });
    const slotRow = rows.find((r) => r.id === "subagent");
    assert.deepEqual(slotRow.config, { maxActiveSubagents: 0, maxDepth: 1 });
  }
});

test("D) read face presents effective tier + source; deploy override wins and is reflected", async () => {
  const h = await harness();
  try {
    h.registry.recordDeployment({
      packId: h.packId,
      agentId: "rp-agent",
      version: 1,
      agentPath: `/packs/${h.packId}/rp-agent`,
      skillPaths: [],
      email: "author@x",
    });
    const row = h.registry.deployments(h.packId)[0];
    const entryPath = row.agentPath.replace(/^\/+/, "");

    // No declaration, no override → standard, source standard, no override pin.
    h.wire.agents.set(entryPath, { path: row.agentPath, metadata: { config_overrides: {} } });
    let read = await h.call("GET", `/api/packs/${h.packId}/deployments/${row.agentId}/config`);
    assert.equal(read.status, 200);
    assert.equal(read.body.config.runtimeProfile.effective, "standard");
    assert.equal(read.body.config.runtimeProfile.source, "standard");
    assert.equal(read.body.config.runtimeProfile.declared, null);
    assert.equal(read.body.config.runtimeProfile.override, null);

    // A deploy override pins the tier; read face shows effective + source + pin.
    h.wire.agents.set(entryPath, {
      path: row.agentPath,
      metadata: { config_overrides: { runtimeProfile: "service-reception" } },
    });
    read = await h.call("GET", `/api/packs/${h.packId}/deployments/${row.agentId}/config`);
    assert.equal(read.status, 200);
    assert.equal(read.body.config.runtimeProfile.effective, "service-reception");
    assert.equal(read.body.config.runtimeProfile.source, "deploy");
    assert.equal(read.body.config.runtimeProfile.override, "service-reception");
  } finally {
    await h.close();
  }
});

test("C5) ACP descriptor + minimal tier: missing harness knobs named per axis, no failure", () => {
  const needed = tierRequiredKnobs("service-minimal");
  const knobs = runtimeKnobsFor("claude-code");
  assert.deepEqual(knobs, ["mcpStartup"]);
  const missing = needed.filter((k) => !knobs.includes(k));
  assert.deepEqual([...missing].sort(), ["composition", "subagents", "toolFace"].sort());
});
