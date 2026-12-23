#!/usr/bin/env node
// ── Data workspace volume (facet-mcp-foundation-v1 3.1) ─────────────────────
//
// Descriptor declaration → registry metadata, materialized <home>/data/,
// AGENT_DATA_DIR env wiring, quota guardrail, and the DSH_HOME-persistence
// rule: re-materialization (the upgrade path) and the session reap never
// touch data/. No test framework in this repo — plain node:assert.
//
// Run: node agent-runner/test/workspace.test.mjs

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { composeDescriptor } from "../../lib/agent-serving.js";
import { validatePackManifest } from "../../lib/pack-manifest.js";
import { materializeAgentHome, materializePackHome, workspaceChildEnv } from "../compose.js";
import { ChildManager } from "../manager.js";

const tmpRoots = [];
const tmpDir = (label) => {
  const dir = mkdtempSync(path.join(tmpdir(), `ws-test-${label}-`));
  tmpRoots.push(dir);
  return dir;
};

let passed = 0;
let failed = 0;
const test = async (name, fn) => {
  try {
    await fn();
    passed += 1;
    console.log(`ok - ${name}`);
  } catch (e) {
    failed += 1;
    console.error(`FAIL - ${name}`);
    console.error(`  ${e?.stack || e}`);
    process.exitCode = 1;
  }
};

const agentWithServing = (workspace) => ({
  id: "analyst",
  name: "分析师",
  persona: "p",
  serving: { protocol: "a2a", ...(workspace ? { workspace } : {}) },
});
const descriptorOf = (workspace) =>
  composeDescriptor({ packId: "p", version: 1, manifest: { name: "pack", agents: [] }, agent: agentWithServing(workspace), skillPaths: [] });

// ── Descriptor (composeDescriptor → registry metadata) ──────────────────────

await test("descriptor: no workspace declaration → field absent (legacy metadata byte-identical)", () => {
  const d = descriptorOf(undefined);
  assert.equal(d.workspace, undefined);
  assert.equal(d.protocol, "a2a");
  assert.equal(d.agentId, "analyst");
});

await test("descriptor: enabled + quotaMb → { enabled, quotaMb }", () => {
  assert.deepEqual(descriptorOf({ enabled: true, quotaMb: 2048 }).workspace, { enabled: true, quotaMb: 2048 });
});

await test("descriptor: enabled without quotaMb → { enabled } only", () => {
  assert.deepEqual(descriptorOf({ enabled: true }).workspace, { enabled: true });
});

await test("descriptor: enabled:false → field absent (zero-change deployment)", () => {
  assert.equal(descriptorOf({ enabled: false, quotaMb: 10 }).workspace, undefined);
});

await test("descriptor: malformed quotaMb dropped, enabled kept (runner re-checks anyway)", () => {
  assert.deepEqual(descriptorOf({ enabled: true, quotaMb: "big" }).workspace, { enabled: true });
});

// ── Pack manifest gate (validatePackManifest, publish + install) ────────────

const manifestWith = (workspace) => ({
  name: "p",
  agents: [{ id: "a1", name: "A", persona: "x", serving: { protocol: "a2a", ...(workspace ? { workspace } : {}) } }],
});
const wsErrors = (manifest) => validatePackManifest(manifest).filter((e) => String(e.error).includes("workspace"));

await test("manifest: valid workspace declaration passes the gate", () => {
  assert.equal(wsErrors(manifestWith({ enabled: true, quotaMb: 1024 })).length, 0);
  assert.equal(wsErrors(manifestWith({ enabled: true })).length, 0);
  assert.equal(wsErrors(manifestWith(undefined)).length, 0);
});

await test("manifest: quotaMb out of bounds rejected (0 / negative / float / string / over cap)", () => {
  for (const quotaMb of [0, -1, 1.5, "big", 512 * 1024 + 1]) {
    const errs = wsErrors(manifestWith({ enabled: true, quotaMb }));
    assert.equal(errs.length, 1, `quotaMb=${quotaMb}`);
    assert.match(errs[0].error, /quotaMb/);
  }
});

await test("manifest: non-boolean enabled rejected", () => {
  assert.equal(wsErrors(manifestWith({ enabled: "yes" })).length, 1);
});

await test("manifest: runtime configuration cannot be smuggled into workspace (unknown key)", () => {
  const errs = wsErrors(manifestWith({ enabled: true, path: "/etc" }));
  assert.equal(errs.length, 1);
  assert.match(errs[0].error, /unknown key 'path'/);
});

// The delta's own agent-level field must survive the SAME gate the install /
// publish path runs. `serving.workspace.shared` is what composeDescriptor
// consumes (resolveSharedWorkspace), so a manifest that declares it must not be
// rejected as an "unknown key" — otherwise "agent 单独声明照旧生效" can only be
// reached by hand-writing a registry entry, never by publishing a pack.
await test("manifest: agent-level serving.workspace.shared passes the gate (it is the field compose consumes)", () => {
  const shared = { root: "/srv/shared", tenant: "owner@example.com" };
  for (const workspace of [
    { enabled: true, shared },
    { enabled: true, quotaMb: 1024, shared },
    // Older entries may carry `unit` (an internal lease key, never a declaration
    // field) — the gate must not be the reason a compatible entry cannot install.
    { enabled: true, shared: { ...shared, unit: "legacy-hand-written-unit" } },
  ]) {
    assert.equal(wsErrors(manifestWith(workspace)).length, 0, JSON.stringify(workspace));
  }

  // The gate still refuses shapes the consumers drop: a blank / non-object root
  // is not a declaration, and an unknown key remains an error (it is neither the
  // legacy volume request nor the shared-disk declaration).
  for (const shared of [{ root: "" }, { root: "   " }, { root: 42 }, {}, "not-an-object", null]) {
    const errs = wsErrors(manifestWith({ enabled: true, shared }));
    assert.equal(errs.length, 1, `shared=${JSON.stringify(shared)}`);
    assert.match(errs[0].error, /shared/);
  }
  assert.equal(wsErrors(manifestWith({ enabled: true, shared: { root: "/srv/x", tenant: 42 } })).length, 1);
  assert.equal(wsErrors(manifestWith({ enabled: true, shared: { root: "/srv/x", unknownKey: 1 } })).length, 1);
});

// ── Materialization (compose.materializeAgentHome) ───────────────────────────

await test("materialize: enabled → <home>/data created; UPGRADE (re-materialize) preserves its content", async () => {
  const homeRoot = tmpDir("upgrade");
  const skillPath = "packs/p/analyst-report";
  const entry = {
    path: "/packs/p/analyst",
    name: "分析师",
    metadata: composeDescriptor({ packId: "p", version: 1, manifest: { name: "pack", agents: [] }, agent: agentWithServing({ enabled: true, quotaMb: 2048 }), skillPaths: [skillPath] }),
  };
  const skillContents = { [skillPath]: "---\nname: analyst-report\n---\nbody" };
  const spec = await materializeAgentHome({ homeRoot, agentKey: "packs-p-analyst", entry, skillContents, mcpServers: [] });
  assert.equal(spec.dataDir, path.join(homeRoot, "packs-p-analyst", "data"));
  assert.equal(spec.dataQuotaMb, 2048);
  assert.ok(existsSync(spec.dataDir));
  writeFileSync(path.join(spec.dataDir, "report.db"), Buffer.alloc(64 * 1024, 7));

  // In-place upgrade = materializeAgentHome again over the same home: skills
  // are recomposed (rmSync scope), the data volume must not lose a byte.
  const spec2 = await materializeAgentHome({ homeRoot, agentKey: "packs-p-analyst", entry, skillContents, mcpServers: [] });
  assert.equal(spec2.dataDir, spec.dataDir);
  assert.ok(existsSync(path.join(spec2.dataDir, "report.db")), "data/report.db survived re-materialization");
  assert.ok(existsSync(path.join(spec2.skillsRoot, "analyst-report", "SKILL.md")), "skillsRoot recomposed");
});

await test("materialize: enabled later turned off → existing data dir still never deleted", async () => {
  const homeRoot = tmpDir("off");
  const entry = { path: "/packs/p/analyst", metadata: descriptorOf({ enabled: true }) };
  const spec = await materializeAgentHome({ homeRoot, agentKey: "packs-p-analyst", entry, skillContents: {}, mcpServers: [] });
  writeFileSync(path.join(spec.dataDir, "keep.db"), "x");
  await materializeAgentHome({ homeRoot, agentKey: "packs-p-analyst", entry: { ...entry, metadata: descriptorOf(undefined) }, skillContents: {}, mcpServers: [] });
  assert.ok(existsSync(path.join(homeRoot, "packs-p-analyst", "data", "keep.db")));
});

await test("materialize: no declaration → zero change: no data dir, null spec fields", async () => {
  const homeRoot = tmpDir("legacy");
  const entry = { path: "/packs/p/analyst", metadata: descriptorOf(undefined) };
  const spec = await materializeAgentHome({ homeRoot, agentKey: "packs-p-analyst", entry, skillContents: {}, mcpServers: [] });
  assert.equal(spec.dataDir, null);
  assert.equal(spec.dataQuotaMb, null);
  assert.ok(!existsSync(path.join(homeRoot, "packs-p-analyst", "data")));
  assert.ok(existsSync(spec.home), "legacy composition still materializes");
});

await test("workspaceChildEnv: enabled → AGENT_DATA_DIR (+ AGENT_DATA_QUOTA_MB) alongside scrubbed env", () => {
  const env = workspaceChildEnv({ dataDir: "/h/k/data", dataQuotaMb: 2048 }, { LLM_API_KEY: "x" });
  assert.equal(env.AGENT_DATA_DIR, "/h/k/data");
  assert.equal(env.AGENT_DATA_QUOTA_MB, "2048");
  assert.equal(env.LLM_API_KEY, "x");
  const noQuota = workspaceChildEnv({ dataDir: "/h/k/data", dataQuotaMb: null }, {});
  assert.equal(noQuota.AGENT_DATA_QUOTA_MB, undefined);
  const legacy = { LLM_API_KEY: "x" };
  assert.equal(workspaceChildEnv({ dataDir: null }, legacy), legacy, "legacy env passes through untouched");
});

// ── Shared workspace (openspec: shared-agent-workspace) ─────────────────────
await test("workspaceChildEnv: shared workspace adds FD_WORKSPACE_TENANT/UNIT only when a service is configured", () => {
  const spec = { dataDir: "/shared/root", sharedWorkspace: { root: "/shared/root", tenant: "alice", unit: "u1" } };
  // contract env name (WORKSPACE_SERVICE_URL) also arms the member env
  const withContract = workspaceChildEnv(spec, { WORKSPACE_SERVICE_URL: "http://h:1" });
  assert.equal(withContract.FD_WORKSPACE_TENANT, "alice");
  assert.equal(withContract.FD_WORKSPACE_UNIT, "u1");
  // legacy FD_ alias still works (BYO deployments)
  const withSvc = workspaceChildEnv(spec, { FD_WORKSPACE_SERVICE: "http://h:1" });
  assert.equal(withSvc.AGENT_DATA_DIR, "/shared/root");
  assert.equal(withSvc.FD_WORKSPACE_TENANT, "alice");
  assert.equal(withSvc.FD_WORKSPACE_UNIT, "u1");
  // no service → no workspace keys (private-data deployments unchanged)
  const noSvc = workspaceChildEnv(spec, { LLM_API_KEY: "x" });
  assert.equal(noSvc.FD_WORKSPACE_TENANT, undefined);
  assert.equal(noSvc.AGENT_DATA_DIR, "/shared/root");
});

await test("composeDescriptor: shared workspace points dataDir at the shared root, not <home>/data", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "fdws-shared-"));
  try {
    const home = path.join(root, "home", "alice__bot");
    mkdirSync(home, { recursive: true });
    const sharedRoot = path.join(root, "shared");
    mkdirSync(sharedRoot, { recursive: true });
    const spec = await materializeAgentHome({
      homeRoot: path.join(root, "home"),
      agentKey: "alice__bot",
      entry: {
        metadata: {
          workspace: { enabled: true, quotaMb: 0, shared: { root: sharedRoot, tenant: "alice", unit: "u1" } },
        },
        persona: "x",
      },
      skillContents: {},
      mcpServers: [],
    });
    assert.equal(spec.dataDir, sharedRoot, "shared dataDir is the common root");
    assert.deepEqual(spec.sharedWorkspace, { root: sharedRoot, tenant: "alice", unit: "u1" });
    assert.equal(existsSync(path.join(home, "data")), false, "no private data/ dir is created for a shared workspace");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

await test("materializePackHome: a shared-declaring member points the pod dataDir at the shared root", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "fdws-pod-"));
  try {
    const homeRoot = path.join(root, "home");
    mkdirSync(homeRoot, { recursive: true });
    const sharedRoot = path.join(root, "shared");
    mkdirSync(sharedRoot, { recursive: true });
    const memberSpecs = [
      {
        entry: {
          metadata: {
            packId: "p1", agentId: "m1", persona: "x",
            workspace: { enabled: true, shared: { root: sharedRoot, tenant: "alice", unit: "pod-unit" } },
          },
        },
      },
      { entry: { metadata: { packId: "p1", agentId: "m2", persona: "y" } } },
    ];
    const spec = await materializePackHome({
      homeRoot, packId: "p1", memberSpecs, mcpServers: [], seedHome: null,
    });
    assert.equal(spec.dataDir, sharedRoot, "pod writes to the shared root");
    assert.deepEqual(spec.sharedWorkspace, { root: sharedRoot, tenant: "alice", unit: "pod-unit" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── Sandbox writable root (spawn cwd = data dir) ────────────────────────────
// fix-agent-data-workspace-writes: dsh derives the workspace-write boundary
// from the session cwd (initialize cwd, else the spawn process cwd), so a
// workspace-declared child must be spawned WITH the data dir as cwd. Driven
// through the real spawn path (ChildManager.acquire → #spawnChild → AgentChild)
// with a stub harness client, capturing the launch spec.

const spawnedWith = async (workspace) => {
  const homeRoot = tmpDir("spawn");
  let spawned = null;
  const manager = new ChildManager({
    config: { homeRoot, cwd: "/srv/app", maxChildren: 4, turnTimeoutMs: 180_000 },
    registryClient: {},
    clientFactory: (spec) => (inner) => {
      spawned = { spec, inner };
      return {
        start: () => {},
        initialize: async () => ({ serverInfo: { name: "stub", version: "0" } }),
        subscribe: () => ({ next: () => new Promise(() => {}) }),
        stop: () => {},
      };
    },
    log: { log: () => {}, warn: () => {}, error: () => {} },
  });
  const entry = { path: "/packs/p/analyst", name: "分析师", metadata: descriptorOf(workspace) };
  await manager.acquire(entry);
  return { spawned, homeRoot };
};

await test("spawn cwd: declared workspace → child cwd is the data dir (the writable root), AGENT_DATA_DIR rides the env", async () => {
  const { spawned, homeRoot } = await spawnedWith({ enabled: true, quotaMb: 2048 });
  const dataDir = path.join(homeRoot, "packs-p-analyst", "data");
  assert.equal(spawned.spec.dataDir, dataDir);
  assert.equal(spawned.inner.cwd, dataDir, "child spawns/initializes in its data workspace");
  assert.equal(spawned.inner.env.AGENT_DATA_DIR, dataDir);
  assert.ok(existsSync(dataDir));
});

await test("spawn cwd: no declaration → deployment default cwd (legacy launch byte-identical)", async () => {
  const { spawned } = await spawnedWith(undefined);
  assert.equal(spawned.spec.dataDir, null);
  assert.equal(spawned.inner.cwd, "/srv/app");
  assert.equal(spawned.inner.env.AGENT_DATA_DIR, undefined);
});

// ── Quota guardrail (manager.checkWorkspaceQuotas) ──────────────────────────

const managerFor = (homeRoot, entries, { meterFile, log, events }) => {
  const manager = new ChildManager({
    config: { homeRoot, meterFile, externalContextTtlSecs: 86_400 },
    registryClient: {},
    clientFactory: () => null,
    log,
    events,
  });
  manager.entries = entries; // the constructor seeds its own map — inject the fixture's
  return manager;
};

await test("quota guard: over-quota logs once per episode + meter line + fleet event; never deletes", () => {
  const homeRoot = tmpDir("quota");
  const key = "packs-p-analyst";
  mkdirSync(path.join(homeRoot, key, "data"), { recursive: true });
  writeFileSync(path.join(homeRoot, key, "data", "big.db"), Buffer.alloc(1536 * 1024, 1)); // ~1.5MB
  const meterFile = path.join(homeRoot, "meter.jsonl");
  const warnings = [];
  const events = [];
  const manager = managerFor(homeRoot, new Map([[key, { path: "/packs/p/analyst", metadata: { workspace: { enabled: true, quotaMb: 1 } } }]]), {
    meterFile,
    log: { log: () => {}, warn: (m) => warnings.push(m), error: () => {} },
    events: (ev) => events.push(ev),
  });

  manager.checkWorkspaceQuotas();
  assert.equal(warnings.length, 1, "one warn on breach");
  assert.match(warnings[0], /over quota/);
  assert.ok(existsSync(path.join(homeRoot, key, "data", "big.db")), "guardrail only speaks — nothing deleted");
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, "workspace_quota_exceeded");
  assert.ok(events[0].payload.usage_mb > 1);
  assert.equal(events[0].payload.quota_mb, 1);
  const line = JSON.parse(readFileSync(meterFile, "utf8").trim());
  assert.equal(line.kind, "workspace_quota");
  assert.equal(line.agent, key);

  manager.checkWorkspaceQuotas();
  assert.equal(warnings.length, 1, "same episode → no duplicate meter spam");

  writeFileSync(path.join(homeRoot, key, "data", "big.db"), Buffer.alloc(1024, 1)); // back under
  manager.checkWorkspaceQuotas();
  assert.equal(warnings.length, 1, "under quota → silent");
  writeFileSync(path.join(homeRoot, key, "data", "big.db"), Buffer.alloc(1536 * 1024, 1)); // breach again
  manager.checkWorkspaceQuotas();
  assert.equal(warnings.length, 2, "new episode → alerts anew");
});

await test("quota guard: no quotaMb declared / workspace disabled → skipped entirely", () => {
  const homeRoot = tmpDir("quota-skip");
  const key = "packs-p-analyst";
  mkdirSync(path.join(homeRoot, key, "data"), { recursive: true });
  writeFileSync(path.join(homeRoot, key, "data", "x.db"), Buffer.alloc(2048 * 1024, 1)); // would breach 1MB if checked
  const warnings = [];
  const events = [];
  const manager = managerFor(
    homeRoot,
    new Map([
      [key, { path: "/packs/p/analyst", metadata: { workspace: { enabled: true } } }], // no quota
      ["packs-p-other", { path: "/packs/p/other", metadata: { workspace: { enabled: false, quotaMb: 1 } } }], // disabled
      ["packs-p-plain", { path: "/packs/p/plain", metadata: {} }], // legacy entry
    ]),
    { meterFile: path.join(homeRoot, "meter.jsonl"), log: { log: () => {}, warn: (m) => warnings.push(m), error: () => {} }, events: (ev) => events.push(ev) },
  );
  manager.checkWorkspaceQuotas();
  assert.equal(warnings.length, 0);
  assert.equal(events.length, 0);
});

await test("quota guard (shared disk): a padded root measures the SAME real disk, not a phantom path", () => {
  // Same contract as `hostedWorkspaceDisks` and `compose.js`: the root names a
  // disk, whitespace around it is not part of the name. Reading the raw string
  // made `du -sk " /srv/x "` fail on a path that does not exist, the guard
  // `continue`d, and an over-quota shared disk stayed silent forever — the
  // guardrail spoke for private `<home>/data` but never for the declared disk.
  const sharedRoot = tmpDir("quota-shared");
  writeFileSync(path.join(sharedRoot, "big.db"), Buffer.alloc(1536 * 1024, 1)); // ~1.5MB > 1MB quota
  const homeRoot = tmpDir("quota-shared-home");
  const warnings = [];
  const events = [];
  const manager = managerFor(
    homeRoot,
    new Map([["packs-p-analyst", {
      path: "/packs/p/analyst",
      metadata: { workspace: { enabled: true, quotaMb: 1, shared: { root: `  ${sharedRoot}  ` } } },
    }]]),
    { meterFile: path.join(homeRoot, "meter.jsonl"), log: { log: () => {}, warn: (m) => warnings.push(m), error: () => {} }, events: (ev) => events.push(ev) },
  );

  manager.checkWorkspaceQuotas();
  assert.equal(warnings.length, 1, "padded root must still measure the real disk");
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, "workspace_quota_exceeded");
  assert.ok(events[0].payload.usage_mb > 1);
  assert.ok(existsSync(path.join(sharedRoot, "big.db")), "guardrail only speaks — nothing deleted");
});

// ── Shutdown/reap paths never touch data/ (DSH_HOME persistence caliber) ────

await test("external-context reap: stale srv-wx-* session reaped, data/ untouched", () => {
  const homeRoot = tmpDir("reap");
  const key = "packs-p-analyst";
  const stale = path.join(homeRoot, key, "sessions", "srv-wx-old");
  mkdirSync(stale, { recursive: true });
  writeFileSync(path.join(stale, "t.jsonl"), "{}");
  // #lastTouched takes the newest mtime across the session dir AND one level
  // of children — age the whole subtree past any TTL.
  utimesSync(stale, 0, 0);
  utimesSync(path.join(stale, "t.jsonl"), 0, 0);
  mkdirSync(path.join(homeRoot, key, "data"), { recursive: true });
  writeFileSync(path.join(homeRoot, key, "data", "keep.db"), "durable");
  const manager = managerFor(homeRoot, new Map(), { meterFile: path.join(homeRoot, "meter.jsonl"), log: console, events: null });
  const n = manager.reapExternalContexts();
  assert.equal(n, 1);
  assert.ok(!existsSync(stale), "stale wx session reaped");
  assert.ok(existsSync(path.join(homeRoot, key, "data", "keep.db")), "data/ never touched by reaping");
});

// ── Hosted workspace disk billing decision (openspec: meter-hosted-workspace-disk)
const { hostedWorkspaceDisks } = await import("../manager.js");
const entryWithWs = (ws, deployer) => ({ metadata: { workspace: ws, deployer_email: deployer } });

await test("hosted disks: an absolute shared root with a deployer is billable; deduped by root", () => {
  const entries = [
    entryWithWs({ enabled: true, shared: { root: "/srv/ws-a" } }, "a@t"),
    entryWithWs({ enabled: true, shared: { root: "/srv/ws-a" } }, "a@t"), // same disk
    entryWithWs({ enabled: true, shared: { root: "/srv/ws-b" } }, "b@t"),
  ];
  assert.deepEqual(hostedWorkspaceDisks(entries), [
    { root: "/srv/ws-a", deployer: "a@t" },
    { root: "/srv/ws-b", deployer: "b@t" },
  ]);
});

await test("hosted disks: BYO relative root, none, and unattributable are NOT billed", () => {
  // relative root = not a fixed hosted disk we can measure
  assert.deepEqual(hostedWorkspaceDisks([entryWithWs({ enabled: true, shared: { root: "rel/ws" } }, "a@t")]), []);
  // no declaration
  assert.deepEqual(hostedWorkspaceDisks([{ metadata: {} }]), []);
  // disabled
  assert.deepEqual(hostedWorkspaceDisks([entryWithWs({ enabled: false, shared: { root: "/srv/ws" } }, "a@t")]), []);
  // absolute + no deployer anywhere => dropped (never bill "someone")
  assert.deepEqual(hostedWorkspaceDisks([entryWithWs({ enabled: true, shared: { root: "/srv/ws" } }, "")], ""), []);
});

await test("hosted disks: feed owner is the fallback deployer when the member has none", () => {
  const entries = [entryWithWs({ enabled: true, shared: { root: "/srv/ws-c" } }, "")];
  assert.deepEqual(hostedWorkspaceDisks(entries, "feed-owner@t"), [{ root: "/srv/ws-c", deployer: "feed-owner@t" }]);
});

await test("hosted disks: every declaration face trims the root — a padded root is the SAME disk, not a second one", () => {
  // The declaration contract trims the root wherever it decides anything:
  // `agent-runner/compose.js:435` (`rawRoot.trim()`) materializes the trimmed
  // path, `lib/agent-serving.js:478` composes the trimmed path, and the write
  // face (`normalizeFleetWorkspace`) already trims. Billing read the raw string,
  // which split one disk into three possible verdicts:
  //   · " /srv/ws-x " → `path.isAbsolute` is false → the real hosted disk that
  //     compose DID mount is silently unbilled;
  //   · "/srv/ws-x "  → absolute, but a DIFFERENT dedup key → one disk billed twice.
  const entries = [
    entryWithWs({ enabled: true, shared: { root: "/srv/ws-x" } }, "a@t"),
    entryWithWs({ enabled: true, shared: { root: " /srv/ws-x " } }, "a@t"), // same disk, padded
    entryWithWs({ enabled: true, shared: { root: "/srv/ws-x " } }, "a@t"), // same disk, trailing space
  ];
  assert.deepEqual(hostedWorkspaceDisks(entries), [{ root: "/srv/ws-x", deployer: "a@t" }]);
  // Whitespace-only is NO declaration (compose.js:435 / agent-serving.js:478 agree).
  assert.deepEqual(hostedWorkspaceDisks([entryWithWs({ enabled: true, shared: { root: "   " } }, "a@t")]), []);
});

// ── Hosted disk: REAL runner measures a REAL disk and emits workspace:<id> ────
// The observer→resources→bill half is proven in fd-wanxing with a real observer;
// here we prove the RUNNER side for real: a real ChildManager spawns a member on
// a shared workspace pointing at a REAL directory with REAL bytes, and
// sampleStorageNow() runs the real `du -sk` and emits a storage_sample carrying
// the real size + deployer. (No simulated payload — the bytes come from disk.)
await test("hosted disk (real): runner du-measures a real shared dir and emits workspace:<id> with deployer", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const sharedRoot = mkdtempSync(path.join(tmpdir(), "realdisk-"));
  // Write ~2MB of real bytes into the shared disk.
  writeFileSync(path.join(sharedRoot, "blob.bin"), Buffer.alloc(2 * 1024 * 1024, 7));
  const homeRoot = tmpDir("home-real");
  const events = [];
  const manager = new ChildManager({
    config: { homeRoot, cwd: "/srv/app", maxChildren: 4, turnTimeoutMs: 180_000 },
    registryClient: { feedOwner: "" },
    clientFactory: () => () => ({
      start() {}, ready: true, activeTurns: 0, agentActiveTurns: () => 0,
      initialize: async () => ({ serverInfo: { name: "stub", version: "0" } }),
      subscribe: () => ({ next: () => new Promise(() => {}) }), stop() {}, drainAndStop: () => Promise.resolve(),
    }),
    log: { log: () => {}, warn: () => {}, error: () => {} },
    events: (ev) => events.push(ev),
  });
  const entry = {
    path: "/packs/p/analyst", name: "分析师",
    metadata: {
      ...descriptorOf({ enabled: true, shared: { root: sharedRoot, tenant: "t1", unit: "u" } }),
      deployer_email: "Owner@Team.io",
    },
  };
  await manager.acquire(entry);
  // The reconcile/poll path is what populates `entries` in the real runner;
  // acquire alone does not. Set it as the runner's poll would, then run the
  // storage pass.
  manager.entries.set(entry.metadata.agentPath ?? "/packs/p/analyst", entry);
  events.length = 0; // drop spawn-time events; we only care about the storage pass
  manager.sampleStorageNow();

  const ws = events.find((e) => e.kind === "storage_sample" && String(e.agent).startsWith("workspace:"));
  assert.ok(ws, "runner emitted a storage_sample for the workspace disk");
  assert.equal(ws.agent, `workspace:${path.basename(sharedRoot)}`);
  assert.equal(ws.payload.deployer, "owner@team.io", "deployer carried (lowercased)");
  // The size is the REAL du of a ~2MB file (allow KB rounding slack).
  assert.ok(ws.payload.bytes >= 2 * 1024 * 1024, `bytes reflect the real disk (${ws.payload.bytes} >= 2MB)`);
  await manager.stopAll().catch(() => {});
});

// ── Cleanup + summary ────────────────────────────────────────────────────────

for (const dir of tmpRoots) rmSync(dir, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
