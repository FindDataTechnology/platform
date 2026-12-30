// Unit tests — post-ready deferred MCP mount (openspec: deferred-mcp-mount-after-ready).
//
// What this pins, task by task:
//   1.1  The materialized first-write patch carries ONLY the core set; the
//        non-core final set is a plan (`spec.deferredMcp`), never written
//        before spawn. The post-ready write is a separate lifecycle step.
//   1.2  That write reuses applyMcpStartupBudget's deferred branch: with the
//        site's 4s READY budget in env, the deferred face still gets the core
//        floor — it never inherits the readiness deadline.
//   1.3  The roster is proven by RE-READING the child's registry after the
//        delivery: core + mounted deferred counts, and every declared server
//        that never reached the registry is named.
//   2.1  `mcpStartup: core` defers on its own — the old MCP_STARTUP_TIERING /
//        PLATFORM_MCP_HOTSWAP master gates are off in every core-tier case.
//   2.2  A harness without `mcpDeferredMount` degrades to ONE full write and
//        the materialization names that harness + the missing capability.
//   2.3  `all` stays a one-shot full write, byte-identical to the pre-change
//        snapshot fixture (test/fixtures/mcp-patch-all.snapshot.yml).
//
// Run: node --test test/mcp-deferred-mount.test.mjs

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import yaml from "js-yaml";

import { materializeAgentHome, mcpEntry, agentKeyFor, writeDeferredMcpPatch } from "../agent-runner/compose.js";
import { applyMcpStartupBudget, mcpTieringEnabled } from "../dsh-profile.js";
import { mcpDeferredMountFor } from "../lib/harness-catalog.js";
import { deliverDeferredMcp, rosterCounts, formatRosterLine } from "../agent-runner/mcp-deferred.js";
import { ChildManager } from "../agent-runner/manager.js";

const tmpRoot = mkdtempSync(path.join(tmpdir(), "mcp-deferred-mount-"));
after(() => rmSync(tmpRoot, { recursive: true, force: true }));

const quietLog = () => {
  const lines = [];
  const rec = (level) => (msg) => lines.push({ level, msg: String(msg) });
  return { lines, log: rec("log"), warn: rec("warn"), error: rec("error") };
};

// Fixed input shared by every materialization case. `fd-core-a` is the only
// core startup name (MCP_STARTUP_CORE); the other two must never be in the
// first-write patch of a core tier.
const ENTRY = (tier, over = {}) => ({
  path: `/packs/pk-dfr/${over.agentId ?? "dfr-agent"}`,
  supported_protocol: "a2a",
  is_enabled: true,
  name: "Deferred Probe",
  description: "deferred mount probe",
  version: "1",
  capabilities: { streaming: true },
  skills: [],
  tags: [],
  metadata: {
    protocol: "a2a",
    packId: "pk-dfr",
    packVersion: 1,
    agentId: over.agentId ?? "dfr-agent",
    agentName: "Deferred Probe",
    persona: "你是延迟挂载探针。",
    skills: [],
    mcpServers: ["fd-core-a", "fd-deferred-b", "fd-deferred-c"],
    ...(tier ? { runtime_profile: tier } : {}),
    ...(over.harness ? { harness: over.harness } : {}),
  },
});

const MCP = () => [
  mcpEntry("fd-core-a", { url: "https://mcp.example.test/fd-core-a/mcp", token: "tok-a" }),
  mcpEntry("fd-deferred-b", { url: "https://mcp.example.test/fd-deferred-b/mcp" }),
  mcpEntry("fd-deferred-c", { url: "https://mcp.example.test/fd-deferred-c/mcp" }),
  // One local stdio row: its budget must never be touched by the deferred tier.
  { id: "mcp-local-echo", name: "@deepseek-ai/dsh-mcp-client", config: { serverName: "local-echo", failOnStartupError: false, command: "node", args: ["echo.js"] } },
];

async function withEnv(overrides, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(overrides)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

async function materialize(tag, tier, { over = {}, servers = MCP() } = {}) {
  const entry = ENTRY(tier, over);
  return materializeAgentHome({
    homeRoot: path.join(tmpRoot, tag),
    agentKey: agentKeyFor(entry),
    entry,
    skillContents: {},
    mcpServers: servers,
  });
}

const patchEntries = (spec) => yaml.load(readFileSync(path.join(spec.home, "profiles", "platform", "mcp.patch.yml"), "utf8"))[0].insert;
const patchNames = (spec) => patchEntries(spec).map((e) => e.config.serverName);

// ── 1.1 · first write decides the FIRST mount only ───────────────────────────

test("1.1 core tier: the spawn-time patch carries ONLY the core set; the rest is a post-ready plan", async () => {
  const spec = await withEnv({ MCP_STARTUP_CORE: "fd-core-a", MCP_STARTUP_TIERING: undefined, PLATFORM_MCP_HOTSWAP: "0" }, () =>
    materialize("core-first-write", "service-minimal"));
  assert.deepEqual(patchNames(spec), ["fd-core-a"], "spawn 前只能写核心集");
  assert.ok(spec.deferredMcp, "a deferred plan must exist for the capable harness");
  assert.equal(spec.deferredMcp.patchPath, path.join(spec.home, "profiles", "platform", "mcp.patch.yml"), "the deferred write targets the SAME watched patch path");
  assert.deepEqual(spec.deferredMcp.coreNames, ["fd-core-a"]);
  assert.deepEqual(spec.deferredMcp.deferredNames, ["fd-deferred-b", "fd-deferred-c", "local-echo"], "every non-core symbol is deferred, stdio included");
  assert.equal(spec.deferredMcp.entries.length, 4, "the plan carries the FULL narrowed set (core + deferred + local)");
  assert.equal(spec.deferredMcp.delivery, "restart", "dsh 0.2.2 cannot hot-apply; delivery defaults to a rebuild");

  // No other spawn-visible patch may carry the deferred half: the home has one
  // MCP patch, and it is the core-only one.
  const mcpPatches = spec.patchPaths.filter((p) => path.basename(p).startsWith("mcp."));
  assert.deepEqual(mcpPatches, [spec.deferredMcp.patchPath]);
});

test("1.1 the post-ready write is the full deferredTier patch (core + every deferred server)", async () => {
  const spec = await withEnv({ MCP_STARTUP_CORE: "fd-core-a" }, () => materialize("core-post-ready", "service-minimal"));
  const out = writeDeferredMcpPatch({ patchPath: spec.deferredMcp.patchPath, entries: spec.deferredMcp.entries });
  assert.equal(out.count, 4);
  assert.deepEqual(patchNames(spec), ["fd-core-a", "fd-deferred-b", "fd-deferred-c", "local-echo"], "the deferred write is the full set");
});

// ── 1.2 · deferred write face does not inherit the READY deadline ───────────

test("1.2 deferred write does not inherit the 4s READY deadline (control: the ready write does)", async () => {
  await withEnv({ MCP_REMOTE_STARTUP_TIMEOUT_MS: undefined, MCP_STARTUP_TIMEOUT_MS: undefined }, () => {
    // The READY-path default for a non-core remote IS 4s (MCP_REMOTE_STARTUP_TIMEOUT_DEFAULT_MS):
    // that is the deadline the deferred face must not inherit.
    const ready = MCP().filter((e) => e.config.serverName === "fd-deferred-b");
    const deferred = MCP().filter((e) => e.config.serverName === "fd-deferred-b");
    applyMcpStartupBudget(ready, {}); // the ready-path write: 4s
    applyMcpStartupBudget(deferred, { deferredTier: true });
    assert.equal(ready[0].config.startupTimeoutMs, 4000, "control: the ready write bills 4s");
    assert.equal(deferred[0].config.startupTimeoutMs, 15000, "the deferred face takes the core floor, NOT the ready deadline");
  });
});

test("1.2 through the runner write: deferred budgets land; a pinned ready budget is raised to the core floor", async () => {
  // A per-entry pin at 4.4s is the shape a site leaves behind when the ready
  // write already ran: the deferred write must raise it, never keep it there.
  const servers = MCP();
  servers.find((e) => e.config.serverName === "fd-deferred-b").config.startupTimeoutMs = 4400;
  const spec = await withEnv({ MCP_STARTUP_CORE: "fd-core-a", MCP_REMOTE_STARTUP_TIMEOUT_MS: undefined }, () =>
    materialize("core-budget", "service-minimal", { servers }));
  writeDeferredMcpPatch({ patchPath: spec.deferredMcp.patchPath, entries: spec.deferredMcp.entries });
  const byName = Object.fromEntries(patchEntries(spec).map((e) => [e.config.serverName, e.config]));
  assert.equal(byName["fd-deferred-b"].startupTimeoutMs, 15000, "deferred non-core remote: core floor, not the pinned 4.4s");
  assert.equal(byName["fd-deferred-c"].startupTimeoutMs, 15000, "an unpinned deferred remote also gets the core floor");
  assert.equal(byName["fd-core-a"].startupTimeoutMs, 15000, "the core remote keeps the generous budget too");
  assert.equal(byName["local-echo"].startupTimeoutMs, 1500, "local stdio is unchanged by the tier");
});

test("1.2 a larger operator value still wins on the deferred face (raise, never lower)", () => {
  withEnv({ MCP_REMOTE_STARTUP_TIMEOUT_MS: "30000" }, () => {
    const entries = MCP().filter((e) => e.config.serverName === "fd-deferred-b");
    applyMcpStartupBudget(entries, { deferredTier: true });
    assert.equal(entries[0].config.startupTimeoutMs, 30000);
  });
});

// ── 1.3 · the re-read registry is the ONLY roster evidence ──────────────────

test("1.3 roster counts: core + mounted deferred, missing names surfaced", () => {
  const counts = rosterCounts({
    coreNames: ["core-a", "core-b"],
    deferredNames: ["deferred-c", "deferred-d"],
    registered: ["core-a", "core-b", "deferred-c"],
  });
  assert.deepEqual(counts.core, { declared: 2, mounted: 2, missing: [] });
  assert.deepEqual(counts.deferred, { declared: 2, mounted: 1, missing: ["deferred-d"] });
  assert.equal(counts.total.mounted, 3);
  assert.equal(counts.total.declared, 4);
  const line = formatRosterLine(counts);
  assert.match(line, /core=2\/2/);
  assert.match(line, /deferred=1\/2/);
  assert.match(line, /total=3\/4/);
  assert.match(line, /not in registry: deferred-d/);
  // Both registry name shapes are understood (raw tool ids too).
  const raw = rosterCounts({ coreNames: ["core-a"], deferredNames: ["deferred-c"], registered: ["mcp__core-a__tool", "mcp__deferred-c__tool2"] });
  assert.equal(raw.total.missing.length, 0);
});

test("1.3 deliver: write → rebuild → registry re-read proves core + deferred", async () => {
  const calls = [];
  const plan = {
    patchPath: path.join(tmpRoot, "deliver-ok", "mcp.patch.yml"),
    entries: MCP(),
    coreNames: ["fd-core-a"],
    deferredNames: ["fd-deferred-b", "fd-deferred-c"],
    delivery: "restart",
  };
  mkdirSync(path.dirname(plan.patchPath), { recursive: true });
  const out = await deliverDeferredMcp({
    plan,
    write: ({ patchPath, entries }) => { calls.push("write"); return { patchPath, count: entries.length }; },
    rebuild: async () => { calls.push("rebuild"); },
    toolRegistry: async () => {
      calls.push("registry");
      return { byServer: { "fd-core-a": 3, "fd-deferred-b": 2, "fd-deferred-c": 1 } };
    },
    log: quietLog(),
    settleMs: 0,
    pollMs: 1,
  });
  assert.deepEqual(calls, ["write", "rebuild", "registry"], "the registry is read AFTER the delivery, never before");
  assert.equal(out.ok, true);
  assert.deepEqual(out.roster.total, { declared: 3, mounted: 3, missing: [] });
});

test("1.3 a deferred server that never reaches the registry is named, and the mount is NOT claimed", async () => {
  const patchPath = path.join(tmpRoot, "deliver-miss", "mcp.patch.yml");
  mkdirSync(path.dirname(patchPath), { recursive: true });
  const log = quietLog();
  const out = await deliverDeferredMcp({
    plan: { patchPath, entries: MCP(), coreNames: ["fd-core-a"], deferredNames: ["fd-deferred-b", "fd-deferred-c"], delivery: "restart" },
    write: ({ patchPath: p, entries }) => ({ patchPath: p, count: entries.length }),
    rebuild: async () => {},
    toolRegistry: async () => ({ byServer: { "fd-core-a": 3 }, connectState: { "fd-deferred-c": { state: "failed", lastError: "connect ECONNREFUSED" } } }),
    log,
    settleMs: 0,
    pollMs: 1,
  });
  assert.equal(out.ok, false, "2/3 mounted must never read as mounted");
  assert.deepEqual(out.roster.deferred.missing, ["fd-deferred-b", "fd-deferred-c"]);
  const warn = log.lines.filter((l) => l.level === "warn").map((l) => l.msg).join("\n");
  assert.match(warn, /core=1\/1 deferred=0\/2 total=1\/3/, "the counts are the evidence line");
  assert.match(warn, /not in registry: fd-deferred-b, fd-deferred-c/);
  assert.match(warn, /fd-deferred-c=failed/, "a connect state is carried for the absent server");
  assert.match(warn, /fd-deferred-b=no-client/, "a server with no connect state never even instantiated");
});

test("1.3 a registry read failure is UNKNOWN, never verified", async () => {
  const patchPath = path.join(tmpRoot, "deliver-readfail", "mcp.patch.yml");
  mkdirSync(path.dirname(patchPath), { recursive: true });
  const log = quietLog();
  const out = await deliverDeferredMcp({
    plan: { patchPath, entries: MCP(), coreNames: ["fd-core-a"], deferredNames: ["fd-deferred-b"], delivery: "restart" },
    write: ({ patchPath: p, entries }) => ({ patchPath: p, count: entries.length }),
    rebuild: async () => {},
    toolRegistry: async () => { throw new Error("debug/toolRegistry unavailable"); },
    log,
    settleMs: 0,
  });
  assert.equal(out.verified, false);
  assert.equal(out.roster, null);
  assert.match(log.lines.filter((l) => l.level === "warn").map((l) => l.msg).join("\n"), /registry read failed/);
});

test("1.1 a failed rebuild reports phase 'rebuild' (the caller must drop the dead child), a failed write does not", async () => {
  const patchPath = path.join(tmpRoot, "deliver-rebuildfail", "mcp.patch.yml");
  mkdirSync(path.dirname(patchPath), { recursive: true });
  const base = {
    plan: { patchPath, entries: MCP(), coreNames: ["fd-core-a"], deferredNames: ["fd-deferred-b"], delivery: "restart" },
    write: ({ patchPath: p, entries }) => ({ patchPath: p, count: entries.length }),
    log: quietLog(),
    settleMs: 0,
  };
  const rebuild = await deliverDeferredMcp({ ...base, rebuild: async () => { throw new Error("spawn failed"); } });
  assert.equal(rebuild.ok, false);
  assert.equal(rebuild.phase, "rebuild", "a dead replacement is not a serving child");

  const write = await deliverDeferredMcp({
    ...base,
    write: () => { throw new Error("disk full"); },
    writeAttempts: 1,
    rebuild: async () => { throw new Error("must not be reached"); },
  });
  assert.equal(write.ok, false);
  assert.equal(write.phase, "write", "nothing was delivered; the core-only child is still serving");
  assert.equal(write.delivery, null);
});

// ── 2.1 · the core axis opens on its own ────────────────────────────────────

test("2.1 core tier defers with the old master switches OFF — and mcpTieringEnabled really is false there", async () => {
  const env = { MCP_STARTUP_TIERING: "0", PLATFORM_MCP_HOTSWAP: "0", MCP_STARTUP_CORE: "fd-core-a" };
  assert.equal(mcpTieringEnabled(env), false, "precondition: the legacy master gate is closed");
  const spec = await withEnv(env, () => materialize("core-independent", "service-minimal"));
  assert.ok(spec.deferredMcp, "the runtime-profile axis must not ride the legacy gate");
  assert.deepEqual(patchNames(spec), ["fd-core-a"]);
  // `MCP_STARTUP_TIERING` unset is the same story.
  const unset = await withEnv({ MCP_STARTUP_TIERING: undefined, PLATFORM_MCP_HOTSWAP: undefined, MCP_STARTUP_CORE: "fd-core-a" }, () =>
    materialize("core-untiered", "service-minimal"));
  assert.ok(unset.deferredMcp);
});

// ── 2.2 · no deferred channel ⇒ explicit one-shot degrade + named warning ────

test("2.2 a harness without mcpDeferredMount degrades to one full write and the warning names it", async () => {
  assert.equal(mcpDeferredMountFor("claude-code"), false, "ACP harnesses declare no post-ready MCP channel");
  const log = quietLog();
  const origWarn = console.warn;
  console.warn = (msg) => log.warn(msg);
  let spec;
  try {
    spec = await withEnv({ MCP_STARTUP_CORE: "fd-core-a", MCP_STARTUP_TIERING: "0" }, () =>
      materialize("core-degrade", "service-minimal", { over: { harness: "claude-code" } }));
  } finally {
    console.warn = origWarn;
  }
  assert.equal(spec.deferredMcp, null, "no plan may be promised on a harness that cannot deliver it");
  assert.deepEqual(patchNames(spec), ["fd-core-a", "fd-deferred-b", "fd-deferred-c", "local-echo"], "one-shot FULL write, today's shape");
  const warn = log.lines.map((l) => l.msg).join("\n");
  assert.match(warn, /harness 'claude-code' declares no 'mcpDeferredMount' capability/, "the harness AND the missing capability are named");
  assert.match(warn, /fd-deferred-b, fd-deferred-c/, "the servers that cannot be mounted later are named");
  assert.match(warn, /no deferred mount is promised/);
  // The degraded artifact must be the same bytes the all tier writes (no budget keys).
  const entries = patchEntries(spec);
  assert.ok(entries.every((e) => e.config.startupTimeoutMs === undefined && e.config.reconnect === undefined), "the degrade adds no budget keys");
});

test("2.2 dsh declares the channel (the positive side of the gate)", () => {
  assert.equal(mcpDeferredMountFor("dsh"), true);
  assert.equal(mcpDeferredMountFor("not-a-harness"), false, "unknown harness reads as no channel, never a silent default");
});

// ── 2.3 · all tier: one-shot full write, byte-identical snapshot ─────────────

test("2.3 the all tier's mcp.patch.yml is byte-identical to the pre-change snapshot", async () => {
  const servers = [
    mcpEntry("fd-core-a", { url: "https://mcp.example.test/fd-core-a/mcp", token: "tok-a" }),
    mcpEntry("fd-deferred-b", { url: "https://mcp.example.test/fd-deferred-b/mcp" }),
    { id: "mcp-local-echo", name: "@deepseek-ai/dsh-mcp-client", config: { serverName: "local-echo", failOnStartupError: false, command: "node", args: ["echo.js"] } },
  ];
  const entry = ENTRY("standard", { agentId: "snap-agent" });
  entry.metadata.mcpServers = ["fd-core-a", "fd-deferred-b"];
  const spec = await withEnv({ MCP_STARTUP_CORE: "fd-core-a" }, () =>
    materializeAgentHome({ homeRoot: path.join(tmpRoot, "all-snapshot"), agentKey: agentKeyFor(entry), entry, skillContents: {}, mcpServers: servers }));
  const bytes = readFileSync(path.join(spec.home, "profiles", "platform", "mcp.patch.yml"), "utf8");
  const golden = readFileSync(path.join(import.meta.dirname, "fixtures", "mcp-patch-all.snapshot.yml"), "utf8");
  assert.equal(bytes, golden, "the all tier must stay a one-shot full write, byte for byte");
  assert.equal(spec.deferredMcp, null, "the all tier never produces a deferred phase");
});

// ── Manager lifecycle: the deferred phase runs AFTER ready ──────────────────

function fakeClientFactory({ onRequest } = {}) {
  const clients = [];
  // The manager contract is factory(spec) → factory() → client (see the
  // dshFactory wiring: clientFactory({...spec, turnBudgetMs}) is called at
  // spawn time, and its return value spawns the process).
  const factory = () => () => {
    const state = { started: 0, stopped: 0, initialize: [], requests: [], events: [] };
    let listeners = [];
    let died = false;
    const client = {
      state,
      start() { state.started += 1; died = false; },
      async initialize(params) { state.initialize.push(params); return { ok: true }; },
      async request(method, params) {
        state.requests.push({ method, params });
        if (onRequest) return onRequest(method, params);
        return { accepted: true };
      },
      subscribe() {
        const queue = [];
        client.__emit = (n) => { queue.push(n); const w = listeners; listeners = []; for (const r of w) r(); };
        client.__die = () => { died = true; const w = listeners; listeners = []; for (const r of w) r(); };
        return {
          next: async () => {
            for (;;) {
              if (died) throw new Error("child gone");
              const n = queue.shift();
              if (n) return n;
              await new Promise((r) => listeners.push(r));
            }
          },
        };
      },
      async prompt(sessionId) { state.events.push({ sessionId }); return { ok: true }; },
      async stop() { state.stopped += 1; client.__die?.(); },
    };
    clients.push(client);
    return client;
  };
  return { factory, clients };
}

function stubRegistry() {
  return {
    async fetchSkillContent() { return null; },
    mcpUrlFor(name) { return `https://mcp.example.test/${name}/mcp`; },
    async fetchBillingKeyValue() { return null; },
    async fetch() { return { ok: false, status: 404, json: async () => ({}) }; },
  };
}

function managerConfig(over = {}) {
  return {
    homeRoot: path.join(tmpRoot, "manager-home"),
    seedHome: null,
    dshProfile: "platform",
    cwd: tmpRoot,
    provider: "test-provider",
    model: "test-model",
    turnTimeoutMs: 5_000,
    maxChildren: 2,
    residencyMetering: false,
    billingParkEnabled: false,
    memoryEnabled: false,
    ...over,
  };
}

test("manager: a core-tier spawn delivers the deferred set after ready, rebuilds once, then re-reads the registry", async () => {
  const entry = ENTRY("service-minimal", { agentId: "mgr-core" });
  const { factory, clients } = fakeClientFactory({
    onRequest: (method) => {
      if (method === "debug/toolRegistry") {
        return { byServer: { "fd-core-a": 3, "fd-deferred-b": 2, "fd-deferred-c": 1 } };
      }
      return { accepted: true };
    },
  });
  const log = quietLog();
  const out = await withEnv({ MCP_STARTUP_CORE: "fd-core-a", MCP_STARTUP_TIERING: "0", PLATFORM_MCP_HOTSWAP: "0" }, async () => {
    const manager = new ChildManager({ config: managerConfig({ mcpDeferredSettleMs: 0 }), registryClient: stubRegistry(), clientFactory: factory, log });
    const child = await manager.acquire(entry);
    return { child, manager, home: path.join(tmpRoot, "manager-home", agentKeyFor(entry)) };
  });
  // Generation 1 (core only) + generation 2 (the deferred rebuild).
  assert.equal(clients.length, 2, "the deferred delivery is a rebuild: exactly one in-place restart");
  assert.equal(clients[1].state.started, 1);
  assert.equal(clients[0].state.stopped, 1);
  assert.equal(out.child.ready, true, "the spawn returns a READY child, not a rebuilding one");
  // The post-ready write landed on the SAME patch path the spawn was built with.
  const patch = yaml.load(readFileSync(path.join(out.home, "profiles", "platform", "mcp.patch.yml"), "utf8"))[0].insert;
  assert.deepEqual(patch.map((e) => e.config.serverName), ["fd-core-a", "fd-deferred-b", "fd-deferred-c"]);
  assert.equal(patch.find((e) => e.config.serverName === "fd-deferred-b").config.startupTimeoutMs, 15000);
  // Registry re-read happened on the SECOND generation, after the rebuild.
  const reqs = clients[1].state.requests.map((r) => r.method);
  assert.ok(reqs.includes("debug/toolRegistry"), `the rebuilt child's registry was read: ${reqs.join(", ")}`);
  assert.ok(!clients[0].state.requests.map((r) => r.method).includes("debug/toolRegistry"), "the core-only generation is not the roster evidence");
  const logs = log.lines.map((l) => l.msg).join("\n");
  assert.match(logs, /deferred-mcp .*: wrote 2 deferred server\(s\) \(3 total\)/);
  assert.match(logs, /child rebuilt with the full patch/);
  assert.match(logs, /deferred-mcp roster: core=1\/1 deferred=2\/2 total=3\/3/);
  await out.manager.stopAll();
});

test("manager: a deferred server that never registers is named in the spawn log", async () => {
  const entry = ENTRY("service-minimal", { agentId: "mgr-miss" });
  const { factory } = fakeClientFactory({
    onRequest: (method) => (method === "debug/toolRegistry" ? { byServer: { "fd-core-a": 3, "local-echo": 4 } } : { accepted: true }),
  });
  const log = quietLog();
  await withEnv({ MCP_STARTUP_CORE: "fd-core-a", MCP_STARTUP_TIERING: "0", PLATFORM_MCP_HOTSWAP: "0" }, async () => {
    const manager = new ChildManager({ config: managerConfig({ mcpDeferredSettleMs: 0 }), registryClient: stubRegistry(), clientFactory: factory, log });
    await manager.acquire(entry);
    await manager.stopAll();
  });
  const warns = log.lines.filter((l) => l.level === "warn").map((l) => l.msg).join("\n");
  assert.match(warns, /deferred=0\/2/);
  assert.match(warns, /not in registry: fd-deferred-b, fd-deferred-c/);
});

test("manager: an all-tier spawn never writes a deferred phase and never rebuilds", async () => {
  const entry = ENTRY(null, { agentId: "mgr-all" });
  const { factory, clients } = fakeClientFactory();
  const log = quietLog();
  await withEnv({ MCP_STARTUP_CORE: "fd-core-a", MCP_STARTUP_TIERING: undefined, PLATFORM_MCP_HOTSWAP: undefined }, async () => {
    const manager = new ChildManager({ config: managerConfig(), registryClient: stubRegistry(), clientFactory: factory, log });
    await manager.acquire(entry);
    await manager.stopAll();
  });
  assert.equal(clients.length, 1, "one-shot full write: no rebuild");
  assert.equal(clients[0].state.started, 1, "exactly one process for the one-shot path");
  const patch = yaml.load(readFileSync(path.join(tmpRoot, "manager-home", agentKeyFor(entry), "profiles", "platform", "mcp.patch.yml"), "utf8"))[0].insert;
  assert.deepEqual(patch.map((e) => e.config.serverName), ["fd-core-a", "fd-deferred-b", "fd-deferred-c"]);
  assert.equal(log.lines.filter((l) => /deferred-mcp/.test(l.msg)).length, 0, "no deferred logs on the all tier");
});
