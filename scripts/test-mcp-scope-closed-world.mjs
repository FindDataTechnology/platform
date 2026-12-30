#!/usr/bin/env node
// ── Closed-world MCP tool face (cell-mcp-scoped-isolation phase 3, D6) ───────
//
// Non-off mode: each session/preset may call only shared baseline ∪ its own
// entitled private servers. The face is encoded in `byPreset.<id>.mcpTools`
// (an out-of-entitlement server is written as `[]` = deny-all, which
// `normalizeMcpTools` already reads as an empty Set). This file pins:
//
//   1. off: the global guard keeps reading the top-level `mcpTools` map —
//      byte-identical semantics (per-preset `[]` is invisible to it).
//   2. on: the per-preset guard allows entitled + shared servers, denies
//      another preset's private server, and denies every leaf under `[]`.
//   3. an unreadable face fails CLOSED (denies MCP calls) instead of open.
//   4. the bridge installs the global guard only in off mode, and the
//      per-agent closed-world guard only in scope mode (setup / live select).
//   5. register-shadow keeps dropping out-of-allowlist registrations.
//
//   node --test scripts/test-mcp-scope-closed-world.mjs

import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { execSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATE_DIR = path.join(here, "..", "dsh-profile-template");

const tmpRoot = mkdtempSync(path.join(tmpdir(), "mcp-scope-cw-"));
process.env.TOOL_FILTER_PATH = path.join(tmpRoot, "tool-filter.json");

const scope = await import("../dsh-profile-template/platform-tool-scope.js");

const writeDoc = (doc) => writeFileSync(process.env.TOOL_FILTER_PATH, JSON.stringify(doc));
const clearDoc = () => rmSync(process.env.TOOL_FILTER_PATH, { force: true });

test.after(() => rmSync(tmpRoot, { recursive: true, force: true }));

// ── 1. off: the global face is unchanged ─────────────────────────────────────
test("off mode: mcpScopeMode defaults to off and the global guard ignores byPreset", () => {
  delete process.env.MCP_SCOPE_MODE;
  assert.equal(scope.mcpScopeMode(), "off");
  process.env.MCP_SCOPE_MODE = "GROUP";
  assert.equal(scope.mcpScopeMode(), "off", "unknown values stay off");
  process.env.MCP_SCOPE_MODE = "tenant";
  assert.equal(scope.mcpScopeMode(), "tenant");
  delete process.env.MCP_SCOPE_MODE;

  writeDoc({
    mcpTools: { shared: ["read"], "srv-a": ["a"] },
    byPreset: { pA: { mcpTools: { "srv-a": ["a"], "srv-b": [] } } },
  });
  // Global guard reads only the top-level map: the preset's `srv-b: []` deny
  // is invisible here (off keeps today's process-wide face byte-for-byte).
  assert.equal(scope.mcpToolGuardReason("mcp__shared__read"), undefined);
  assert.equal(scope.mcpToolGuardReason("mcp__srv-a__a"), undefined);
  assert.match(scope.mcpToolGuardReason("mcp__srv-a__outside"), /tool allowlist/);
  assert.equal(scope.mcpToolGuardReason("mcp__srv-b__b"), undefined, "top-level map does not map srv-b");
});

// ── 2. on: per-preset closed world ───────────────────────────────────────────
const DOC = {
  mcpTools: { "svc-shared": ["read"], "svc-a": ["a"], "svc-b": ["b"], "tenant-fin": ["q"] },
  byPreset: {
    pA: { mcpTools: { "svc-a": ["a"], "svc-b": [], "tenant-fin": [] } },
    pB: { mcpTools: { "svc-b": ["b"], "svc-a": [], "tenant-fin": ["q"] } },
  },
};

test("on mode: a preset reaches its own private + shared, never another's private", () => {
  writeDoc(DOC);
  const deny = (n) => {
    const r = scope.mcpToolGuardReasonFor("pA", n);
    return typeof r === "string" ? r : null;
  };
  // own private (entitled leaf)
  assert.equal(deny("mcp__svc-a__a"), null);
  // own private, leaf outside its allowlist — existing leaf semantics intact
  assert.match(deny("mcp__svc-a__z"), /tool allowlist/);
  // another preset's private server — deny-all `[]`
  assert.match(deny("mcp__svc-b__b"), /outside this role's tool allowlist/);
  // tenant private the preset is not entitled to
  assert.match(deny("mcp__tenant-fin__q"), /outside this role's tool allowlist/);
  // shared baseline is never written into the face = full surface, always callable
  assert.equal(deny("mcp__svc-shared__read"), null);
  assert.equal(deny("mcp__svc-shared__anything"), null);

  // The mirror preset: entitlement flips.
  assert.equal(scope.mcpToolGuardReasonFor("pB", "mcp__svc-b__b"), undefined);
  assert.match(scope.mcpToolGuardReasonFor("pB", "mcp__svc-a__a"), /outside this role's tool allowlist/);
  assert.equal(scope.mcpToolGuardReasonFor("pB", "mcp__tenant-fin__q"), undefined);
});

test("on mode: `{server: []}` is an explicit deny-all (not a full surface)", () => {
  writeDoc({ mcpTools: {}, byPreset: { p: { mcpTools: { locked: [] } } } });
  assert.match(
    scope.mcpToolGuardReasonFor("p", "mcp__locked__any_leaf"),
    /outside this role's tool allowlist/,
  );
  // Non-MCP and malformed names are never denied by the server gate.
  assert.equal(scope.mcpToolGuardReasonFor("p", "bash"), undefined);
  assert.equal(scope.mcpToolGuardReasonFor("p", "mcp__"), undefined);
});

// fix-tool-scope-empty-face-fallback: a PRESENT but empty section is a closed
// world, not "no section". Live 2026-12-04: intro-guide (publicFacing,
// mcpServers: []) had `{mcpTools:{}}` and the old fallback handed it the
// 29-server whole-home union.
test("on mode: a present-but-empty section is CLOSED, never the union fallback", () => {
  writeDoc({
    mcpTools: { shared: ["read"], internal: ["secret"] },
    byPreset: {
      intro: { mcpTools: {}, fullSurfaceServers: ["shared"] },
      legacyEmpty: { mcpTools: {} },
      present: { mcpTools: { shared: ["read"] } },
    },
  });
  // Present-empty WITH a recorded full-surface set: shared stays callable
  // (cell-mcp-scoped-isolation: shared is always callable), everything else is
  // denied instead of inheriting the whole-home union.
  assert.equal(scope.mcpToolGuardReasonFor("intro", "mcp__shared__read"), undefined);
  assert.equal(scope.mcpToolGuardReasonFor("intro", "mcp__shared__anything"), undefined);
  assert.match(scope.mcpToolGuardReasonFor("intro", "mcp__internal__secret"), /tool allowlist/);
  // No recorded set (legacy/off) ⇒ fully closed.
  assert.match(scope.mcpToolGuardReasonFor("legacyEmpty", "mcp__shared__read"), /tool allowlist/);
  // Built-ins are not MCP and stay out of this gate.
  assert.equal(scope.mcpToolGuardReasonFor("intro", "bash"), undefined);
  // ABSENT section still falls back to the whole-home map (legacy).
  assert.equal(scope.mcpToolGuardReasonFor("missing", "mcp__shared__read"), undefined);
  // A present non-empty section reads only its own face (an absent server in
  // that map is full surface, as the scoped design documents).
  assert.equal(scope.mcpToolGuardReasonFor("present", "mcp__shared__read"), undefined);
  assert.match(scope.mcpToolGuardReasonFor("present", "mcp__shared__write"), /tool allowlist/);
});

test("on mode: roster restrict of a closed preset keeps its full-surface servers", () => {
  writeDoc({
    mcpTools: { shared: ["read"] },
    byPreset: { intro: { mcpTools: {}, fullSurfaceServers: ["shared"] } },
  });
  let restricted = null;
  const agentCtx = {
    tools: {
      schemas: () => [
        { name: "mcp__shared__read" },
        { name: "mcp__internal__secret" },
        { name: "bash" },
      ],
      restrict: (opts) => { restricted = opts; },
    },
  };
  scope.applyMcpToolRestrict(agentCtx, "intro");
  assert.deepEqual(restricted?.deny.sort(), ["mcp__internal__secret"]);
});

// fix-tool-scope-deny-tools-and-full-mode: denyTools is per-preset so an
// internal member's rewrite of the shared doc cannot erase a public role's
// deny, and the public deny does not leak to internal presets.
test("on mode: denyTools is read from the calling preset's own section", () => {
  writeDoc({
    mcpTools: {},
    byPreset: {
      intro: { mcpTools: {}, denyTools: ["bash", "read"] },
      internal: { mcpTools: {} },
    },
  });
  assert.match(scope.mcpToolGuardReasonFor("intro", "bash"), /external-facing/);
  assert.match(scope.mcpToolGuardReasonFor("intro", "read"), /external-facing/);
  assert.equal(scope.mcpToolGuardReasonFor("internal", "bash"), undefined);
  assert.deepEqual(scope.readDeniedToolNamesFor("intro"), ["bash", "read"]);
  assert.deepEqual(scope.readDeniedToolNamesFor("internal"), []);
});

test("on mode: an unreadable face fails CLOSED (MCP denied, built-ins untouched)", () => {
  writeFileSync(process.env.TOOL_FILTER_PATH, "{ not json");
  assert.match(
    scope.mcpToolGuardReasonFor("pA", "mcp__svc-a__a"),
    /closed-world fail-closed/,
  );
  assert.equal(scope.mcpToolGuardReasonFor("pA", "bash"), undefined);
});

test("on mode: the per-agent guard enforces the bound preset and follows live retarget", () => {
  clearDoc();
  writeDoc(DOC);
  const guards = [];
  const agentCtx = {
    effect: (fn) => {
      guards.push(fn());
      return () => {};
    },
    tools: { guard: (reason, label) => ({ reason, label }) },
  };
  scope.installMcpToolGuardFor(agentCtx, "pA");
  assert.equal(guards.length, 1);
  const reason = guards[0].reason;
  assert.equal(guards[0].label, "platform.tool-scope.scoped-guard");
  assert.match(reason({ name: "mcp__svc-b__b" }), /outside this role's tool allowlist/);
  assert.equal(reason({ name: "mcp__svc-shared__read" }), undefined);

  // A live preset/select retargets the SAME guard (no stacked stale face).
  scope.setMcpToolGuardPreset(agentCtx, "pB");
  assert.equal(reason({ name: "mcp__svc-b__b" }), undefined);
  assert.match(reason({ name: "mcp__svc-a__a" }), /outside this role's tool allowlist/);
});

// ── 5. register-shadow unchanged ─────────────────────────────────────────────
const CORDIS_ORIGINAL = Symbol.for("cordis.original");

function stubShadowHost() {
  const registers = [];
  const proto = {
    register(...args) {
      registers.push(args);
      return () => {};
    },
  };
  const rawInst = Object.create(proto);
  const view = new Proxy(rawInst, {
    get(target, prop) {
      if (prop === CORDIS_ORIGINAL) return target;
      return Reflect.get(target, prop, target);
    },
    has(target, prop) {
      return prop === CORDIS_ORIGINAL || Reflect.has(target, prop);
    },
    getOwnPropertyDescriptor(target, prop) {
      if (prop === CORDIS_ORIGINAL) {
        return { configurable: true, enumerable: false, value: target, writable: false };
      }
      return Reflect.getOwnPropertyDescriptor(target, prop);
    },
  });
  const disposers = [];
  const ctx = {
    get: (name) => (name === "tools" ? view : undefined),
    effect: (fn) => {
      const d = fn();
      disposers.push(d);
      return () => d();
    },
  };
  return { registers, rawInst, view, ctx, disposers };
}

test("register-shadow still drops out-of-allowlist registrations in scope mode", () => {
  writeDoc({ mcpTools: { "svc-a": ["a"] } });
  const host = stubShadowHost();
  scope.installMcpToolRegisterShadow(host.ctx);
  host.view.register({ name: "mcp__svc-a__a" });
  host.view.register({ name: "mcp__svc-a__outside" });
  host.view.register({ name: "bash" });
  assert.deepEqual(
    host.registers.map((args) => args[0]?.name),
    ["mcp__svc-a__a", "bash"],
  );
});

// ── 4. bridge wiring (skips when no dsh install is resolvable) ───────────────
function findDshAnchor() {
  const candidates = [
    path.join(homedir(), ".dsh", "profiles", "node_modules", "@deepseek-ai"),
    "/opt/dsh/node_modules/@deepseek-ai",
  ];
  try {
    const bin = execSync("command -v dsh", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (bin) {
      let dir = path.dirname(realpathSync(bin));
      while (dir !== path.dirname(dir)) {
        if (path.basename(dir) === "@deepseek-ai") { candidates.push(dir); break; }
        dir = path.dirname(dir);
      }
    }
  } catch { /* no dsh on PATH */ }
  for (const anchor of candidates) {
    if (existsSync(path.join(anchor, "dsh-sdk-jsonrpc-server", "package.json"))) return anchor;
  }
  return null;
}

async function loadBridge() {
  const anchor = findDshAnchor();
  if (!anchor) return null;
  const tmp = mkdtempSync(path.join(tmpdir(), "mcp-scope-bridge-"));
  for (const f of ["platform-preset-bridge.js", "platform-tool-scope.js", "platform-tool-description.js"]) {
    copyFileSync(path.join(TEMPLATE_DIR, f), path.join(tmp, f));
  }
  mkdirSync(path.join(tmp, "node_modules", "@deepseek-ai"), { recursive: true });
  const pkgRoot = (name) => {
    try {
      return path.dirname(require.resolve(`${name}/package.json`));
    } catch {
      let dir = path.dirname(require.resolve(name));
      while (!existsSync(path.join(dir, "package.json"))) dir = path.dirname(dir);
      return dir;
    }
  };
  const links = [
    [path.join(anchor, "dsh-sdk-jsonrpc-server"), "dsh-sdk-jsonrpc-server"],
    [pkgRoot("@deepseek-ai/schemastery"), "schemastery"],
    [pkgRoot("@deepseek-ai/dsh-session"), "dsh-session"],
  ];
  for (const [target, name] of links) {
    symlinkSync(target, path.join(tmp, "node_modules", "@deepseek-ai", name));
  }
  const mod = await import(pathToFileURL(path.join(tmp, "platform-preset-bridge.js")).href);
  return { mod, tmp };
}

function rosterPresets(rows = ["pA", "pB"]) {
  return {
    resolve: async (id) => {
      const row = id === undefined || id === null || id === "" ? rows[0] : rows.find((r) => r === id);
      if (!row) throw new Error(`unknown agent preset: ${id}`);
      return { id: row };
    },
    mount: async () => {},
    select: async () => {},
    list: async () => rows.map((id) => ({ id })),
  };
}

// A ctx that records global guards (apply) and composes a rich agentCtx whose
// guard installs are recorded (setup).
function fakeBridgeCtx(globalGuards, agentGuards) {
  const created = [];
  const richAgentCtx = () => {
    const disposers = [];
    return {
      on: () => () => {},
      logger: { warn: () => {} },
      effect: (fn) => {
        const d = fn();
        disposers.push(d);
        return () => d?.();
      },
      tools: {
        guard: (reason, label) => {
          agentGuards.push({ reason, label });
          return () => {};
        },
        schemas: () => [],
        restrict: () => {},
      },
    };
  };
  const ctx = {
    root: { fiber: { dispose: async () => {} } },
    on: () => () => {},
    get: (name) => {
      if (name === "agentPresets") return rosterPresets();
      if (name === "llm") return { listProviders: () => [{ id: "test-provider" }], resolveCallConfig: async () => ({}) };
      return undefined;
    },
    inject: (_deps, _cb) => ({ dispose: () => {} }),
    effect: (fn) => {
      const d = fn();
      return () => d?.();
    },
    // installMcpToolGuard reads ctx.tools directly (apply-time global guard).
    tools: {
      guard: (reason, label) => {
        globalGuards.push({ reason, label });
        return () => {};
      },
    },
    agents: {
      create: async (opts) => {
        created.push(opts);
        const agentCtx = richAgentCtx();
        if (opts.setup) await opts.setup(agentCtx);
        return { agent: { ctx: agentCtx, cancel: () => {}, whenIdle: async () => {} } };
      },
      resume: async (opts) => {
        created.push({ ...opts, resumed: true });
        const agentCtx = richAgentCtx();
        if (opts.setup) await opts.setup(agentCtx);
        return { agent: { ctx: agentCtx, cancel: () => {}, whenIdle: async () => {} } };
      },
    },
  };
  return { ctx, created, rosterPresets: rosterPresets() };
}

test("bridge off: apply installs the process-global guard (unchanged)", async (t) => {
  const loaded = await loadBridge();
  if (!loaded) return t.skip("no dsh install resolvable on this machine");
  const { mod, tmp } = loaded;
  const prev = process.env.MCP_SCOPE_MODE;
  delete process.env.MCP_SCOPE_MODE;
  try {
    const doc = { mcpTools: { "svc-a": ["a"] } };
    writeDoc(doc);
    const globalGuards = [];
    const agentGuards = [];
    const { ctx } = fakeBridgeCtx(globalGuards, agentGuards);
    // Minimal transport fakes: this test only needs apply() to reach its guard
    // install, not to serve RPC.
    const { PassThrough } = await import("node:stream");
    mod.apply(ctx, { input: new PassThrough(), output: new PassThrough(), exit: () => {} });
    assert.equal(globalGuards.length, 1, "off mode keeps the plain-context global guard");
    assert.match(globalGuards[0].reason({ name: "mcp__svc-a__outside" }), /tool allowlist/);
    // setup under off installs no per-agent closed-world guard (the session
    // tool gate for websearch is separate and always present).
    const server = new mod.PlatformSdkServer(ctx, { notify: () => {} }, {});
    await server.handleRequest("initialize", { cwd: tmp, provider: "test-provider", model: "m1", agentPreset: "pA" });
    await server.createSession("off-sess");
    assert.equal(
      agentGuards.filter((g) => g.label === "platform.tool-scope.scoped-guard").length,
      0,
      "off mode has no per-agent scope guard",
    );
  } finally {
    if (prev === undefined) delete process.env.MCP_SCOPE_MODE;
    else process.env.MCP_SCOPE_MODE = prev;
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("bridge on: apply skips the global guard; setup installs the preset guard", async (t) => {
  const loaded = await loadBridge();
  if (!loaded) return t.skip("no dsh install resolvable on this machine");
  const { mod, tmp } = loaded;
  const prev = process.env.MCP_SCOPE_MODE;
  process.env.MCP_SCOPE_MODE = "cell";
  try {
    writeDoc(DOC);
    const globalGuards = [];
    const agentGuards = [];
    const { ctx, created } = fakeBridgeCtx(globalGuards, agentGuards);
    const { PassThrough } = await import("node:stream");
    mod.apply(ctx, { input: new PassThrough(), output: new PassThrough(), exit: () => {} });
    assert.equal(globalGuards.length, 0, "scope mode must not install the process-global server guard");

    const server = new mod.PlatformSdkServer(ctx, { notify: () => {} }, {});
    await server.handleRequest("initialize", { cwd: tmp, provider: "test-provider", model: "m1", agentPreset: "pA" });
    await server.createSession("on-sess");
    assert.equal(created.length, 1);
    const scoped = agentGuards.filter((g) => g.label === "platform.tool-scope.scoped-guard");
    assert.equal(scoped.length, 1, "the per-agent closed-world guard is installed at setup");
    assert.match(scoped[0].reason({ name: "mcp__svc-b__b" }), /outside this role's tool allowlist/);
    assert.equal(scoped[0].reason({ name: "mcp__svc-shared__read" }), undefined);

    // A live preset/select retargets the same guard to the new face.
    const agent = server.sessions.get("on-sess").handle.agent;
    await server.handleRequest("preset/select", { sessionId: "on-sess", presetId: "pB" });
    assert.equal(scoped[0].reason({ name: "mcp__svc-b__b" }), undefined);
    assert.match(scoped[0].reason({ name: "mcp__svc-a__a" }), /outside this role's tool allowlist/);
    assert.ok(agent);
  } finally {
    if (prev === undefined) delete process.env.MCP_SCOPE_MODE;
    else process.env.MCP_SCOPE_MODE = prev;
    rmSync(tmp, { recursive: true, force: true });
  }
});
