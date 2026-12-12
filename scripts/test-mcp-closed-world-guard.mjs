#!/usr/bin/env node
// ── Closed-world per-agent guard (cell-mcp-scoped-isolation 3.2–3.6) ─────────
//
// Scope mode (`MCP_SCOPE_MODE=cell`) closes the tool world per preset:
//
//   shared baseline          → callable by every session
//   own private server       → callable (leaf allowlist still applies)
//   another preset's private → denied, with a readable reason
//   unentitled server tools  → absent from the roster (composition restrict)
//   delegated child          → same guard (agent-scope install, not global)
//   guard/face failure       → NEVER fail open: deny non-shared private + warn,
//                              or fail the session closed if even the degraded
//                              install fails
//
// These are the acceptance cases for tasks 3.2–3.6 against the real writer
// output (tool-filter.json) and the real bridge setup path.
//
//   node --test scripts/test-mcp-closed-world-guard.mjs

import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, after } from "node:test";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import yaml from "js-yaml";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATE_DIR = path.join(here, "..", "dsh-profile-template");

const TMP = mkdtempSync(path.join(tmpdir(), "mcp-cw-guard-"));
process.env.DB_PATH = path.join(TMP, "platform.db");
process.env.PLATFORM_DATA_DIR = path.join(TMP, "data");
process.env.DSH_HOME = path.join(TMP, "dsh");
process.env.MCP_CONFIG_PATH = path.join(TMP, "mcp.json");
process.env.MCP_STARTUP_TIMEOUT_MS = "3000";
process.env.PACK_BASELINE_MCP = "pack-baseline";
for (const k of ["MCP_SCOPE_MODE", "CELL_ID", "CELL_MCP_BUDGET", "CELL_MCP_HARD_LIMIT", "CELL_MCP_SOFT_LIMIT"]) delete process.env[k];
writeFileSync(process.env.MCP_CONFIG_PATH, JSON.stringify({ mcpServers: { "op-base": { url: "https://op.example/mcp" } } }));
const CWD = path.join(TMP, "cwd");
mkdirSync(CWD, { recursive: true });
writeFileSync(path.join(CWD, "agents.json"), JSON.stringify({ agents: [], apps: [] }));
process.chdir(CWD);

const FILTER_PATH = path.join(process.env.DSH_HOME, "profiles", "platform", "tool-filter.json");
process.env.TOOL_FILTER_PATH = FILTER_PATH;

const OWNER = "owner@cell.test";
const PACK_ID = "pack-cw-guard";
const PATCH_PATH = path.join(process.env.DSH_HOME, "profiles", "platform", "mcp.patch.yml");

const db = await import("../db.js");
await db.initDb();
const extensionStore = await import("../extension-store.js");
const catalog = await import("../catalog.js");
const { writeMcpPatch, writeCatalogAgentPresets } = await import("../dsh-profile.js");
const scope = await import("../dsh-profile-template/platform-tool-scope.js");

after(() => {
  process.chdir(here);
  rmSync(TMP, { recursive: true, force: true });
});

const manifest = {
  name: PACK_ID,
  mcpServers: [
    { registryName: "priv-a", allowTools: ["ta"] },
    { registryName: "priv-b", allowTools: ["tb"] },
    { registryName: "s-tenant", allowTools: ["q"] },
  ],
  agents: [
    { id: "a", name: "A", persona: "p", resources: { mcpServers: ["priv-a"], mcpTools: { "priv-a": ["ta"] } } },
    { id: "b", name: "B", persona: "p", resources: { mcpServers: ["priv-b"], mcpTools: { "priv-b": ["tb"] } } },
    { id: "c", name: "C", persona: "p", resources: { mcpServers: ["s-tenant"], mcpTools: { "s-tenant": ["q"] } } },
    { id: "nonesuch", name: "N", persona: "p", resources: { mcpServers: [] } },
  ],
};
db.upsertInstalledPack({
  packId: PACK_ID,
  name: PACK_ID,
  version: 1,
  manifest,
  report: {
    skills: [],
    mcpServers: [],
    agents: manifest.agents.map((a) => ({ id: a.id, name: a.name, status: "installed" })),
  },
});
extensionStore.addMcpServer({ name: "s-shared", config: { url: "https://shared.example/mcp" } });
extensionStore.addMcpServer({ name: "priv-a", config: { url: "https://a.example/mcp", mcpScope: "cell", ownerEmail: OWNER } });
extensionStore.addMcpServer({ name: "priv-b", config: { url: "https://b.example/mcp", mcpScope: "cell", ownerEmail: OWNER } });
extensionStore.addMcpServer({
  name: "s-tenant",
  config: { url: "https://t.example/mcp", mcpScope: "tenant" },
  requiredGroups: ["team-a"],
});
await catalog.refresh(null);
writeCatalogAgentPresets(catalog.getChatAgentEntries());

const CALLER = { userGroups: ["team-a"], ownerEmail: OWNER };
const compose = async (preset = "a", extra = {}) => {
  await writeMcpPatch({
    ...CALLER,
    agentPreset: preset,
    activePresets: ["a", "b", "c"],
    enrichmentEnabled: false,
    ...extra,
  });
};

const patchEntries = () => {
  const doc = yaml.load(readFileSync(PATCH_PATH, "utf8"));
  return doc.flatMap((row) => row.insert ?? []);
};
const patchServerNames = () =>
  patchEntries().map((e) => e.config.serverName).sort();
const patchEntryBytes = (name) => {
  const entry = patchEntries().find((e) => e.config.serverName === name);
  return JSON.stringify(entry);
};

// Materialize the composed filter doc once (scope on): the byPreset faces +
// the shared-baseline section every rejection below reads.
process.env.MCP_SCOPE_MODE = "cell";
await compose("a");

// ── 3.3/3.6: preset A vs B vs shared ─────────────────────────────────────────
test("A's session calls its own leaf and the shared baseline, and is denied B's private server with a readable reason", () => {
  const allow = (preset, name) => scope.mcpToolGuardReasonFor(preset, name);
  assert.equal(allow("a", "mcp__priv-a__ta"), undefined, "own private leaf is callable");
  assert.equal(allow("a", "mcp__s-shared__read"), undefined, "shared baseline is callable");
  assert.equal(allow("a", "mcp__op-base__anything"), undefined, "operator layer is shared baseline");
  assert.equal(allow("a", "bash"), undefined, "non-MCP tools are untouched by the server gate");

  const denied = allow("a", "mcp__priv-b__tb");
  assert.equal(typeof denied, "string");
  assert.match(denied, /priv-b/, "the reason names the server");
  assert.match(denied, /tb/, "the reason names the leaf");
  assert.match(denied, /outside this role's tool allowlist/, "the reason is the readable role-bound copy");

  // A tenant-scoped server is private to the preset that references it: C
  // reaches it, A/B do not.
  assert.match(allow("a", "mcp__s-tenant__q"), /outside this role's tool allowlist/);
  assert.equal(allow("c", "mcp__s-tenant__q"), undefined);
  // B mirrors: B reaches priv-b, not priv-a.
  assert.equal(allow("b", "mcp__priv-b__tb"), undefined);
  assert.match(allow("b", "mcp__priv-a__ta"), /outside this role's tool allowlist/);
});

test("leaf allowlist semantics are unchanged inside an entitled server", () => {
  assert.equal(scope.mcpToolGuardReasonFor("a", "mcp__priv-a__ta"), undefined);
  const outside = scope.mcpToolGuardReasonFor("a", "mcp__priv-a__outside");
  assert.match(outside, /tool 'outside' is outside this role's tool allowlist for MCP server 'priv-a'/);
  assert.match(outside, /Full tool surface/, "the Settings escape-hatch copy is preserved");
});

test("unentitled server tools are removed from the roster by applyMcpToolRestrict", () => {
  let restricted = null;
  const agentCtx = {
    tools: {
      schemas: () => [
        { name: "mcp__priv-a__ta" },
        { name: "mcp__priv-a__outside" },
        { name: "mcp__priv-b__tb" },
        { name: "mcp__s-tenant__q" },
        { name: "mcp__s-shared__read" },
        { name: "bash" },
      ],
      restrict: (input) => { restricted = input; },
    },
    logger: { warn: () => {} },
  };
  scope.applyMcpToolRestrict(agentCtx, "a");
  assert.deepEqual(restricted?.deny?.sort(), [
    "mcp__priv-a__outside",
    "mcp__priv-b__tb",
    "mcp__s-tenant__q",
  ], "the model never sees B's private tool or an out-of-allowlist leaf");
  assert.equal(restricted.deny.includes("mcp__s-shared__read"), false, "shared stays visible");
  assert.equal(restricted.deny.includes("bash"), false, "built-ins stay visible");
});

// ── 3.2/3.3: guard placement (agent scope ⇒ delegated children) ─────────────
test("the per-agent guard is installed on the agent scope and denies a delegated child call", () => {
  const guards = [];
  const agentCtx = {
    effect: (fn) => { guards.push(fn()); return () => {}; },
    tools: { guard: (reason, label) => ({ reason, label }) },
    logger: { warn: () => {} },
  };
  scope.installMcpToolGuardFor(agentCtx, "a");
  assert.equal(guards.length, 1);
  assert.equal(guards[0].label, "platform.tool-scope.scoped-guard");

  // dsh's guard chain follows the agent's parent chain (dsh-tools
  // `checkGuards` → `chainLayers(exec.agent)`), so the same agent-scope reason
  // covers a delegated child execution. The guard body is identity-blind: the
  // child's call hits the same face and is denied identically.
  const childExec = { name: "mcp__priv-b__tb", agent: { session: { id: "delegated-child" } } };
  assert.match(guards[0].reason(childExec), /outside this role's tool allowlist/);
  assert.equal(guards[0].reason({ ...childExec, name: "mcp__s-shared__read" }), undefined);
});

// ── 3.4: degradation never fails open ────────────────────────────────────────
test("a failed guard install retries with a deny-non-shared-private body and warns", () => {
  let calls = 0;
  const guards = [];
  const warnings = [];
  const flaky = {
    effect: (fn) => { fn(); return () => {}; },
    tools: {
      guard: (reason, label) => {
        calls++;
        if (calls === 1) throw new Error("guard seam unavailable");
        guards.push({ reason, label });
        return () => {};
      },
    },
    logger: { warn: (m) => warnings.push(String(m)) },
  };
  scope.installMcpToolGuardFor(flaky, "a");
  assert.equal(guards.length, 1, "the retry installs exactly one degraded guard");
  assert.match(guards[0].label, /scoped-guard\.degraded$/);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /degrading to deny-non-shared-private/);

  // Degraded body: shared stays callable; every non-shared private is denied.
  const reason = guards[0].reason;
  assert.equal(reason({ name: "mcp__s-shared__read" }), undefined, "shared baseline survives degradation");
  assert.match(reason({ name: "mcp__priv-a__ta" }), /closed-world fail-closed/);
  assert.match(reason({ name: "mcp__priv-b__tb" }), /closed-world fail-closed/);
  assert.equal(reason({ name: "bash" }), undefined, "built-ins keep working");
});

test("a degraded install that also fails propagates (session creation fails closed)", () => {
  const dead = {
    effect: (fn) => { fn(); return () => {}; },
    tools: { guard: () => { throw new Error("guard seam unavailable"); } },
    logger: { warn: () => {} },
  };
  assert.throws(() => scope.installMcpToolGuardFor(dead, "a"), /guard seam unavailable/);
});

test("an unreadable per-preset face degrades to shared-only, never to the union", () => {
  const saved = readFileSync(FILTER_PATH, "utf8");
  try {
    writeFileSync(FILTER_PATH, JSON.stringify({
      mcpTools: { "priv-a": ["ta"], "priv-b": ["tb"] },
      scope: { mode: "cell", shared: ["s-shared", "op-base"] },
      byPreset: { a: { mcpTools: "corrupt" } },
    }));
    assert.equal(scope.mcpToolGuardReasonFor("a", "mcp__s-shared__read"), undefined, "shared survives");
    assert.match(
      scope.mcpToolGuardReasonFor("a", "mcp__priv-b__tb"),
      /closed-world fail-closed|outside this role's tool allowlist/,
      "an unreadable section must not widen to B's union entry",
    );
    // A doc with no scope.shared cannot tell shared from private: deny all MCP.
    writeFileSync(FILTER_PATH, JSON.stringify({ byPreset: { a: { mcpTools: "corrupt" } } }));
    assert.match(scope.mcpToolGuardReasonFor("a", "mcp__s-shared__read"), /closed-world fail-closed/);
  } finally {
    writeFileSync(FILTER_PATH, saved);
  }
});

test("an unreadable doc never fails open (all MCP denied, built-ins untouched)", () => {
  const saved = readFileSync(FILTER_PATH, "utf8");
  try {
    writeFileSync(FILTER_PATH, "{ not json");
    assert.match(scope.mcpToolGuardReasonFor("a", "mcp__s-shared__read"), /closed-world fail-closed/);
    assert.equal(scope.mcpToolGuardReasonFor("a", "bash"), undefined);
  } finally {
    writeFileSync(FILTER_PATH, saved);
  }
});

// ── 3.5: preset switch rewrites only the private set; faces follow the target ─
test("preset switch keeps the shared baseline bytes and recomputes per-preset faces", async () => {
  await compose("a");
  const sharedBefore = {
    "op-base": patchEntryBytes("op-base"),
    "s-shared": patchEntryBytes("s-shared"),
  };
  const namesA = patchServerNames();
  assert.ok(namesA.includes("priv-a"), "default preset A's private server is mounted");
  assert.ok(namesA.includes("priv-b"), "the other active preset's private server is mounted (union)");
  assert.ok(namesA.includes("s-shared") && namesA.includes("op-base"), "shared baseline mounted");

  await compose("b");
  const namesB = patchServerNames();
  assert.ok(namesB.includes("priv-b"), "the target preset's private server stays");
  assert.ok(namesB.includes("priv-a"), "the union does not clobber A's live private server");
  assert.deepEqual(
    { "op-base": patchEntryBytes("op-base"), "s-shared": patchEntryBytes("s-shared") },
    sharedBefore,
    "shared baseline entries are byte-identical across the switch",
  );

  // Faces follow the target: B resolves B's own face, A's section is retained
  // for A's live session (the filter doc carries both).
  const denied = (preset, name) => typeof scope.mcpToolGuardReasonFor(preset, name) === "string";
  assert.equal(denied("b", "mcp__priv-b__tb"), false);
  assert.equal(denied("b", "mcp__priv-a__ta"), true);
  assert.equal(denied("a", "mcp__priv-a__ta"), false);
  assert.equal(denied("a", "mcp__priv-b__tb"), true);
});

// ── 3.2: bridge wiring ───────────────────────────────────────────────────────
function pkgRoot(name) {
  return path.dirname(require.resolve(`${name}/package.json`));
}

async function loadBridge() {
  const tmp = mkdtempSync(path.join(TMP, "bridge-"));
  for (const f of ["platform-preset-bridge.js", "platform-tool-scope.js", "platform-tool-description.js"]) {
    copyFileSync(path.join(TEMPLATE_DIR, f), path.join(tmp, f));
  }
  mkdirSync(path.join(tmp, "node_modules", "@deepseek-ai"), { recursive: true });
  for (const [target, name] of [
    [pkgRoot("@deepseek-ai/dsh-sdk-jsonrpc-server"), "dsh-sdk-jsonrpc-server"],
    [pkgRoot("@deepseek-ai/schemastery"), "schemastery"],
    [pkgRoot("@deepseek-ai/dsh-session"), "dsh-session"],
  ]) {
    symlinkSync(target, path.join(tmp, "node_modules", "@deepseek-ai", name));
  }
  return { mod: await import(pathToFileURL(path.join(tmp, "platform-preset-bridge.js")).href), tmp };
}

const CORDIS_ORIGINAL = Symbol.for("cordis.original");
function shadowHost() {
  const registers = [];
  const proto = { register(...args) { registers.push(args); return () => {}; } };
  const rawInst = Object.create(proto);
  const view = new Proxy(rawInst, {
    get(target, prop) {
      if (prop === CORDIS_ORIGINAL) return target;
      return Reflect.get(target, prop, target);
    },
    has(target, prop) { return prop === CORDIS_ORIGINAL || Reflect.has(target, prop); },
    getOwnPropertyDescriptor(target, prop) {
      if (prop === CORDIS_ORIGINAL) return { configurable: true, enumerable: false, value: target, writable: false };
      return Reflect.getOwnPropertyDescriptor(target, prop);
    },
  });
  return { registers, view };
}

function fakeBridgeCtx({ globalGuards = [], agentGuards = [], guardImpl = null, shadow = null } = {}) {
  const created = [];
  const makeAgentCtx = () => {
    const disposers = [];
    return {
      on: () => () => {},
      logger: { warn: () => {} },
      effect: (fn) => { const d = fn(); disposers.push(d); return () => d?.(); },
      tools: {
        guard: guardImpl ?? ((reason, label) => { agentGuards.push({ reason, label }); return () => {}; }),
        schemas: () => [],
        restrict: () => {},
      },
    };
  };
  const roster = {
    resolve: async (id) => {
      const row = id === undefined || id === null || id === "" ? "a" : id;
      if (!["a", "b", "standard"].includes(row)) throw new Error(`unknown agent preset: ${id}`);
      return { id: row };
    },
    mount: async () => {},
    select: async () => {},
    list: async () => ["a", "b"].map((id) => ({ id })),
  };
  const ctx = {
    root: { fiber: { dispose: async () => {} } },
    on: () => () => {},
    get: (name) => {
      if (name === "agentPresets") return roster;
      if (name === "tools" && shadow) return shadow.view;
      if (name === "llm") return { listProviders: () => [{ id: "test-provider" }], resolveCallConfig: async () => ({}) };
      return undefined;
    },
    inject: () => ({ dispose: () => {} }),
    effect: (fn) => { fn(); return () => {}; },
    tools: { guard: (reason, label) => { globalGuards.push({ reason, label }); return () => {}; } },
    agents: {
      create: async (opts) => {
        created.push(opts);
        const agentCtx = makeAgentCtx();
        await opts.setup?.(agentCtx);
        return { agent: { ctx: agentCtx, cancel: () => {}, whenIdle: async () => {} } };
      },
      resume: async (opts) => {
        created.push({ ...opts, resumed: true });
        const agentCtx = makeAgentCtx();
        await opts.setup?.(agentCtx);
        return { agent: { ctx: agentCtx, cancel: () => {}, whenIdle: async () => {} } };
      },
    },
  };
  return { ctx, created };
}

test("bridge on: no process-global guard; setup installs the scoped guard + keeps the register shadow", async (t) => {
  const loaded = await loadBridge().catch(() => null);
  if (!loaded) return t.skip("dsh-sdk-jsonrpc-server is not resolvable");
  const { mod, tmp } = loaded;
  const prev = process.env.MCP_SCOPE_MODE;
  process.env.MCP_SCOPE_MODE = "cell";
  try {
    await compose("a");
    const shadow = shadowHost();
    const globalGuards = [];
    const agentGuards = [];
    const { ctx, created } = fakeBridgeCtx({ globalGuards, agentGuards, shadow });
    const { PassThrough } = await import("node:stream");
    mod.apply(ctx, { input: new PassThrough(), output: new PassThrough(), exit: () => {} });
    assert.equal(globalGuards.length, 0, "scope mode must not install the process-global server guard");

    // The register shadow still runs in scope mode: it drops an
    // out-of-allowlist leaf from the focused preset's map at registration time.
    shadow.view.register({ name: "mcp__priv-a__outside" });
    shadow.view.register({ name: "mcp__priv-a__ta" });
    assert.deepEqual(
      shadow.registers.map((args) => args[0]?.name),
      ["mcp__priv-a__ta"],
      "register-shadow keeps dropping out-of-allowlist registrations in scope mode",
    );

    const server = new mod.PlatformSdkServer(ctx, { notify: () => {} }, {});
    await server.handleRequest("initialize", { cwd: tmp, provider: "test-provider", model: "m1", agentPreset: "a" });
    await server.createSession("guard-sess");
    assert.equal(created.length, 1);
    const labels = agentGuards.map((g) => g.label);
    assert.ok(labels.includes("platform.tool-scope.scoped-guard"), "setup installs the per-agent closed-world guard");
    assert.ok(labels.includes("platform.session-tool-gate"), "the session gate keeps its own per-agent guard");

    const scoped = agentGuards.find((g) => g.label === "platform.tool-scope.scoped-guard");
    assert.match(scoped.reason({ name: "mcp__priv-b__tb" }), /outside this role's tool allowlist/);
    assert.equal(scoped.reason({ name: "mcp__s-shared__read" }), undefined);
  } finally {
    if (prev === undefined) delete process.env.MCP_SCOPE_MODE;
    else process.env.MCP_SCOPE_MODE = prev;
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("bridge on: a guard seam that always fails rejects session creation (no unguarded agent)", async (t) => {
  const loaded = await loadBridge().catch(() => null);
  if (!loaded) return t.skip("dsh-sdk-jsonrpc-server is not resolvable");
  const { mod, tmp } = loaded;
  const prev = process.env.MCP_SCOPE_MODE;
  process.env.MCP_SCOPE_MODE = "cell";
  try {
    await compose("a");
    const { ctx } = fakeBridgeCtx({
      guardImpl: () => { throw new Error("guard seam unavailable"); },
    });
    const { PassThrough } = await import("node:stream");
    mod.apply(ctx, { input: new PassThrough(), output: new PassThrough(), exit: () => {} });
    const server = new mod.PlatformSdkServer(ctx, { notify: () => {} }, {});
    await server.handleRequest("initialize", { cwd: tmp, provider: "test-provider", model: "m1", agentPreset: "a" });
    await assert.rejects(server.createSession("dead-guard"), /guard seam unavailable/);
    assert.equal(server.sessions.has("dead-guard"), false, "no session is published without a guard");
  } finally {
    if (prev === undefined) delete process.env.MCP_SCOPE_MODE;
    else process.env.MCP_SCOPE_MODE = prev;
    rmSync(tmp, { recursive: true, force: true });
  }
});
