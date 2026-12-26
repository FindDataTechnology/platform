// Real PG + Express HTTP + CLI smoke for runtime-assembly/1
// (persistent capability + memory layers → ephemeral runtime sandbox).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import pg from "pg";
import { registerHarnessRoutes } from "../facet/harness-routes.js";
import { createHarnessLayerStore } from "../lib/harness-layer-store.js";
import { resolveWorkNarrativePgUrl } from "../lib/work-narrative-store.js";
import { resolveCapabilitySet } from "../packages/facet-kernel/src/capability-assembly.js";
import { verifyRuntimeAssembly } from "../lib/capability-runtime.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const FACET_CLI = path.join(ROOT, "facet", "cli", "facet.js");
const pgUrl = resolveWorkNarrativePgUrl({ env: process.env });
const skip = !process.env.TIDE_ALLOW_PG_IN_TESTS || !pgUrl ? "TIDE_ALLOW_PG_IN_TESTS=1 + shared PG required" : false;
const T0 = Date.UTC(2026, 11, 26, 13, 0, 0);

const CATALOG = [
  { id: "pack:skill-a", kind: "skill", ref: "skill-a", summary: "skill", roles: ["worker"], triggers: ["runtime"], permissions: [] },
  { id: "pack:mcp-b", kind: "mcp", ref: "mcp-b", summary: "mcp", triggers: ["runtime"], permissions: [] },
  { id: "pack:api-c", kind: "api", ref: "GET /api/harness/runtime/assemblies", summary: "api", binding: { method: "GET", path: "/api/harness/runtime/assemblies" }, permissions: ["api.read"] },
  { id: "pack:rbac-d", kind: "rbac", ref: "rbac:work.run", summary: "rbac", binding: { resource: "work", action: "run" }, permissions: ["rbac.work.run"] },
  { id: "pack:knowledge-e", kind: "knowledge", ref: "docs/capability-runtime.md", summary: "knowledge", triggers: ["runtime"], permissions: [] },
];

function makeInput(goal = "runtime assembly pg smoke") {
  const capabilitySet = resolveCapabilitySet({
    goal,
    role: "worker",
    catalog: CATALOG,
    permissions: ["api.read", "rbac.work.run"],
    required: ["pack:mcp-b", "pack:api-c", "pack:rbac-d", "pack:knowledge-e"],
  });
  return {
    goal,
    role: "worker",
    capabilitySet,
    catalog: CATALOG,
    permissions: ["api.read", "rbac.work.run"],
    memoryPack: {
      schema: "harness-memory-contract/1",
      version: "feedfacecafebeef",
      address: { key: "hmem:default:finddata:project", scope: "project" },
      role: "worker",
      harness: { harness: "doubao-acp" },
      citations: [{ ref: "mem:e1", entryId: "e1" }],
      narratives: [{ narrativeId: "n-runtime" }],
    },
    session: { key: `goal:cli-${Date.now()}`, maxAttempts: 7 },
  };
}

function runSpec(args) {
  const res = spawnSync(process.execPath, [FACET_CLI, "spec", ...args], {
    cwd: ROOT,
    env: { ...process.env, FACET_NARRATIVE_DATABASE_URL: pgUrl, TIDE_ALLOW_PG_IN_TESTS: "1" },
    encoding: "utf8",
    timeout: 120_000,
  });
  assert.equal(res.status, 0, `facet spec ${args.join(" ")}\nstdout=${res.stdout}\nstderr=${res.stderr}`);
  const line = String(res.stdout ?? "").trim().split("\n").filter(Boolean).pop();
  return JSON.parse(line);
}

async function startApp(tenantId) {
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  const resolveUser = (req) => {
    if (!req.headers["x-test-user"]) return null;
    return { email: req.headers["x-test-user"], tenantId: String(req.headers["x-test-tenant"] || tenantId) };
  };
  registerHarnessRoutes(app, {
    resolveUser,
    env: { ...process.env, FACET_WORKSPACE_ROOT: ROOT },
    contractRoot: ROOT,
    now: () => T0 + 60_000,
  });
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

test("runtime assemblies: PG store, HTTP API, overview and CLI (real PG 5432)", { skip }, async () => {
  const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
  const tenantId = `rta${stamp}`;
  const projectId = "finddata";
  const input = makeInput();
  const pool = new pg.Pool({ connectionString: pgUrl, max: 2 });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-runtime-"));
  let server = null;
  let store = null;
  try {
    store = createHarnessLayerStore({ env: process.env, now: () => T0 });
    const app = await startApp(tenantId);
    server = app.server;
    const headers = { "content-type": "application/json", "x-test-user": "runtime-test@local", "x-test-tenant": tenantId };

    // Anonymous → 401.
    assert.equal((await fetch(`${app.base}/api/harness/runtime/assemblies`)).status, 401);

    // Cross-tenant write → 403.
    const cross = await fetch(`${app.base}/api/harness/runtime/assemblies`, {
      method: "POST", headers, body: JSON.stringify({ ...input, projectId, tenantId: "other-tenant" }),
    });
    assert.equal(cross.status, 403);
    assert.equal((await cross.json()).error, "HARNESS_CROSS_TENANT");

    // POST → assemble + persist.
    const post = await fetch(`${app.base}/api/harness/runtime/assemblies`, {
      method: "POST", headers, body: JSON.stringify({ ...input, projectId, tenantId }),
    });
    assert.equal(post.status, 201, await post.clone().text());
    const created = await post.json();
    assert.equal(created.ok, true);
    assert.equal(created.saved, true);
    assert.equal(created.summary.mode, "ephemeral-sandbox");
    assert.equal(created.summary.capabilityCount, 5);
    assert.deepEqual(created.summary.mountedCounts, { skills: 1, mcp: 1, apis: 1, rbac: 1, knowledge: 1, tools: 0 });
    assert.equal(created.summary.memoryEntries, 1);
    assert.equal(created.summary.sessionKey, input.session.key);
    assert.equal(created.summary.resumable, true);
    assert.equal(created.assembly.runtime.mounted.apis[0].binding.path, "/api/harness/runtime/assemblies");
    assert.deepEqual(created.assembly.runtime.boundary.persistentState, ["capability", "memory"]);
    assert.deepEqual(verifyRuntimeAssembly(created.assembly), { ok: true, errors: [] });
    const assemblyId = created.assembly.assemblyId;
    assert.match(assemblyId, /^asm:[0-9a-f]{16}$/);

    // Second POST same input is idempotent (same digest/assemblyId, one row).
    const post2 = await fetch(`${app.base}/api/harness/runtime/assemblies`, {
      method: "POST", headers, body: JSON.stringify({ ...input, projectId, tenantId }),
    });
    assert.equal(post2.status, 201);
    assert.equal((await post2.json()).assembly.assemblyId, assemblyId);

    // GET list sees it, scoped to tenant/project.
    const list = await (await fetch(`${app.base}/api/harness/runtime/assemblies?projectId=${projectId}&tenantId=${tenantId}`, { headers })).json();
    assert.equal(list.ok, true);
    assert.equal(list.count, 1);
    assert.equal(list.assemblies[0].assemblyId, assemblyId);
    assert.equal(list.assemblies[0].verification.ok, true);
    assert.equal(list.assemblies[0].persistentLayers.memory.address, "hmem:default:finddata:project");

    // GET detail + verify; other project → 404.
    const detail = await (await fetch(`${app.base}/api/harness/runtime/assemblies/${encodeURIComponent(assemblyId)}?projectId=${projectId}&tenantId=${tenantId}`, { headers })).json();
    assert.equal(detail.ok, true);
    assert.equal(detail.assembly.digest, created.assembly.digest);
    assert.equal(detail.verification.ok, true);
    const missing = await fetch(`${app.base}/api/harness/runtime/assemblies/${encodeURIComponent(assemblyId)}?projectId=other&tenantId=${tenantId}`, { headers });
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).error, "RUNTIME_ASSEMBLY_NOT_FOUND");

    // Overview exposes runtime assemblies for the board.
    const ov = await (await fetch(`${app.base}/api/harness/overview?projectId=${projectId}&tenantId=${tenantId}`, { headers })).json();
    assert.equal(ov.ok, true);
    assert.equal(ov.runtimeAssemblies.total, 1);
    assert.equal(ov.runtimeAssemblies.recent[0].assemblyId, assemblyId);
    assert.equal(ov.runtimeAssemblies.recent[0].persistentLayers.memory.address, "hmem:default:finddata:project");

    // Tampered capability snapshot → 400 (fail closed), no row written.
    const bad = JSON.parse(JSON.stringify(input));
    bad.capabilitySet.selected[0].ref = "tampered";
    const badRes = await fetch(`${app.base}/api/harness/runtime/assemblies`, {
      method: "POST", headers, body: JSON.stringify({ ...bad, projectId, tenantId }),
    });
    assert.equal(badRes.status, 400);
    assert.equal((await badRes.json()).error, "CAPABILITY_SET_INVALID");

    // Store tenant isolation: another tenant cannot read it.
    assert.equal(await store.getRuntimeAssembly(assemblyId, { tenantId: "other-tenant", projectId }), null);

    // CLI: assemble with a fresh goal/session, show + list.
    const cliInput = makeInput(`cli runtime ${stamp}`);
    cliInput.session = { key: `goal:cli-${stamp}`, maxAttempts: 7 };
    const inputFile = path.join(tmp, "assembly-input.json");
    fs.writeFileSync(inputFile, JSON.stringify(cliInput));
    const cliTenant = `rtc${stamp}`;
    const assembled = runSpec(["runtime", "assemble", "--file", inputFile, "--tenant", cliTenant, "--project", projectId]);
    assert.equal(assembled.ok, true);
    assert.equal(assembled.verification.ok, true);
    assert.equal(assembled.summary.capabilityCount, 5);
    assert.equal(assembled.summary.sessionKey, `goal:cli-${stamp}`);
    const cliId = assembled.assembly.assemblyId;
    const shown = runSpec(["runtime", "show", "--id", cliId, "--tenant", cliTenant, "--project", projectId]);
    assert.equal(shown.ok, true);
    assert.equal(shown.assembly.goal, `cli runtime ${stamp}`);
    assert.equal(shown.verification.ok, true);
    const listed = runSpec(["runtime", "list", "--tenant", cliTenant, "--project", projectId]);
    assert.equal(listed.count, 1);
    assert.equal(listed.assemblies[0].assemblyId, cliId);
    assert.equal(listed.assemblies[0].memoryAddress, "hmem:default:finddata:project");
  } finally {
    try { if (server) await new Promise((resolve) => server.close(resolve)); } catch { /* ignore */ }
    try { await store?.close?.(); } catch { /* ignore */ }
    try { await pool.query("DELETE FROM harness_runtime_assemblies WHERE tenant_id = ANY($1::text[])", [[tenantId, `rtc${stamp}`]]); } catch { /* ignore */ }
    try { await pool.end(); } catch { /* ignore */ }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});