#!/usr/bin/env node
// ── Connector credentials (add-connector-credentials) ────────────────────────
//
// Proves the connector PAT loop at the unit + HTTP layer, mirroring
// test-registry-credentials.mjs:
//
//   1.1/1.2 — migration creates user_connector_credentials; store → status →
//       disconnect round-trip; 401-invalidate → re-paste recovery; auth-off
//       machine-owner degradation.
//   2.1/2.2 — the credential-refs table dispatches by name, registry forwards
//       byte-for-byte, and the two refs never cross-resolve.
//   2.3/3.2 — writeMcpPatch injects the connector row's Authorization from the
//       owner's PAT, omits it (record intact) when absent/stale, and injects
//       registry and connector rows independently in one pass.
//   2.4     — the overlay addable universe filters ref-carrying rows (mcp.json
//       and DB) by per-ref liveness.
//   2.5     — a 401 tool result from the mcp.json connector row invalidates
//       the PAT exactly once per run; a registry DB row still goes stale the
//       same way; non-ref servers are untouched.
//   4.1     — routes: lifecycle without token echo, anonymous hosted 401,
//       auth-off allowed, oct_ shape gate, and the probe's three verdicts
//       (401 rejects, 5xx/network store, ok stores).
//   4.4     — a client-submitted credentialRef is rejected on POST and PUT.
//
//   node scripts/test-connector-credentials.mjs

import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import express from "express";
import yaml from "js-yaml";

// ── Env before any REPO module import (paths/env are resolved at module load) ─
//
// Only builtins and npm packages may be statically imported above this block.
// A static import of a repo module is hoisted above every statement in this
// file, so a repo module reached that way resolves `DB_PATH` /
// `PLATFORM_DATA_DIR` at its own evaluation — i.e. before the assignments
// below — and its store silently lands in the repo working tree instead of
// `TMP`. `../server/context.js` was exactly that leftover static import (it
// reaches db.js and paths.js); it is now loaded with the other repo modules
// after this block. scripts/test-store-override-ordering.mjs guards the rule.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "connector-cred-"));
process.env.DB_PATH = path.join(TMP, "platform.db");
process.env.PLATFORM_DATA_DIR = TMP;
process.env.DSH_HOME = path.join(TMP, "dsh");
process.env.MCP_CONFIG_PATH = path.join(TMP, "mcp.json");
process.env.FACET_CONNECTOR_VAULT_PATH = path.join(TMP, "connector-credentials.json");
process.env.MARKET_REGISTRY_URL = "https://registry.example.test";
process.env.MARKET_REGISTRY_TOKEN = "service-token";
delete process.env.REGISTRY_URL;
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });
// The connector baseline row points at the local probe stub, so the paste
// route's liveness probe is fully controllable from this file.
let probeStatus = 200;
let probeSawToken = null;
const probeServer = createServer((req, res) => {
  probeSawToken = req.headers.authorization;
  res.statusCode = probeStatus;
  res.end(probeStatus === 401 ? "unauthorized" : "{}");
});
await new Promise((resolve) => probeServer.listen(0, "127.0.0.1", resolve));
const PROBE_URL = `http://127.0.0.1:${probeServer.address().port}/mcp`;
function writeMcpJson(connectorRow = true) {
  const mcpServers = {
    "file-server": { url: "https://file.example/mcp" },
  };
  if (connectorRow) mcpServers.connector = { url: PROBE_URL, credentialRef: "connector" };
  fs.writeFileSync(process.env.MCP_CONFIG_PATH, JSON.stringify({ mcpServers }));
}
writeMcpJson();
process.chdir(TMP);
fs.writeFileSync(path.join(TMP, "market-catalog.json"), JSON.stringify({ mcpServers: [] }));
fs.writeFileSync(path.join(TMP, "market-catalog-skills.json"), JSON.stringify({ skills: [] }));

test.after(() => {
  probeServer.closeAllConnections?.();
  probeServer.close();
  fs.rmSync(TMP, { recursive: true, force: true });
});

const db = await import("../db.js");
const registryCredentials = await import("../registry-credentials.js");
const connectorCredentials = await import("../connector-credentials.js");
const connectorVault = await import("../connector-credential-vault.js");
const connectorBindings = await import("../connector-bindings.js");
// The injected row name is NOT the slot: `bindingServerName()` mangles it into
// the mcp-client alphabet (`connector_<slug>_<hash8>`, ≤32 chars) because
// `connector:<pack>:<key>` fails dsh's /^[A-Za-z0-9_-]{1,32}$/ validation and
// the row then never starts at all (fix-mcp-server-name-validation,
// 9b3491068). That commit updated the other two binding fixtures and missed
// this file, so three expectations below kept pinning a name nothing emits.
const credentialRefs = await import("../credential-refs.js");
const extensionStore = await import("../extension-store.js");
const { writeMcpPatch } = await import("../dsh-profile.js");
const { registerAuth } = await import("../server/auth.js");
const { registerConnectorRoutes } = await import("../server/routes/connector.js");
const { registerExtensionRoutes } = await import("../server/routes/extensions.js");
const { attachTurnStateModule } = await import("../server/context.js");
const { attachDshEvents } = await import("../server/dsh-events.js");
const { probeHttpServers } = await import("../mcp-preflight.js");
const { availableMcpNames } = await import("../server/routes/overlay.js");
const bridge = await import("../registry-bridge.js");

bridge.initRegistryBridge({
  broadcast: () => {},
  fetchImpl: async (url) =>
    url.includes("/api/skills")
      ? { ok: true, status: 200, json: async () => ({ skills: [] }) }
      : url.includes("/api/agents")
        ? { ok: true, status: 200, json: async () => ({ agents: [] }) }
        : { ok: true, status: 200, json: async () => ({ servers: [] }) },
});
await bridge.refreshRegistry();
await db.initDb();
const IS_PG = db.getDb()?.__platform?.backend === "pg";

const PAT = `oct_${"a".repeat(32)}`;
function jwtWithExp(expSeconds) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: "u", exp: expSeconds })}.signature`;
}
const REG_TOKEN = jwtWithExp(Math.floor(Date.now() / 1000) + 168 * 3600);

function request(app, method, p, { headers = {}, body } = {}) {
  const server = createServer(app);
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      const payload = body === undefined ? null : JSON.stringify(body);
      const req = httpRequest({
        host: "127.0.0.1", port, path: p, method,
        headers: { ...(payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {}), ...headers },
      }, (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (c) => { data += c; });
        res.on("end", () => {
          server.close(() => resolve({ status: res.statusCode, raw: data, body: data ? JSON.parse(data) : null }));
        });
      });
      req.on("error", reject);
      if (payload) req.write(payload);
      req.end();
    });
    server.on("error", reject);
  });
}

function baseCtx(overrides = {}) {
  return {
    app: express().use(express.json()),
    authMode: "forward_auth",
    authEnabled: true,
    ssoEnabled: false,
    headerTrust: null,
    CLOUD_MODE: false,
    logtoAuth: null,
    ...overrides,
  };
}

function connectorCtx(overrides = {}) {
  const ctx = baseCtx(overrides);
  registerAuth(ctx);
  ctx.dshUpdateMcpCalls = [];
  ctx.dshUpdateMcp = (overlay, groups, ownerEmail) => {
    ctx.dshUpdateMcpCalls.push({ overlay, groups, ownerEmail });
    return Promise.resolve();
  };
  ctx.runtimeMcpOverlay = {};
  registerConnectorRoutes({ ...ctx, db });
  return ctx;
}

const ADMIN = { "x-forwarded-email": "admin@x.test", "x-forwarded-groups": "admin" };

// ── 1.1 / 1.2 Migration + module ─────────────────────────────────────────────

test("1.1 migration creates user_connector_credentials; re-run is idempotent", async () => {
  const cols = db.getDb().prepare("PRAGMA table_info(user_connector_credentials)").all().map((c) => c.name);
  for (const c of ["email", "token", "stale", "updated_at"]) {
    assert.ok(cols.includes(c), `column ${c} present`);
  }
  await db.initDb();
  assert.equal(
    db.getDb().prepare("SELECT COUNT(*) AS n FROM user_connector_credentials").get().n,
    0,
    "re-running migrations leaves the table alone",
  );
});

test("1.2 unconnected identity has no row; store → status → disconnect round-trip", async () => {
  assert.deepEqual(connectorCredentials.status("nobody@x.test"), {
    connected: false, stale: false, updatedAt: null,
  });

  const email = "round@x.test";
  const stored = connectorCredentials.store({ email, token: PAT });
  assert.equal(stored.connected, true);
  assert.equal(stored.stale, false);
  assert.ok(stored.updatedAt);
  assert.equal(connectorCredentials.liveToken(email), PAT);

  // 401 invalidation keeps the row (re-paste prompt) and kills injection…
  assert.equal(connectorCredentials.markInvalid(email), true);
  assert.equal(connectorCredentials.status(email).stale, true);
  assert.equal(connectorCredentials.status(email).connected, false);
  assert.equal(connectorCredentials.liveToken(email), null);
  // …exactly once; a second mark is a no-op…
  assert.equal(connectorCredentials.markInvalid(email), false);
  // …and re-pasting recovers without disconnect.
  connectorCredentials.store({ email, token: `oct_${"b".repeat(32)}` });
  assert.equal(connectorCredentials.status(email).connected, true);

  assert.equal(connectorCredentials.disconnect(email), true);
  assert.equal(db.getConnectorCredential(email), null, "row deleted");
  assert.equal(connectorCredentials.disconnect(email), false, "second disconnect is a no-op");
});

test("1.2 auth off degrades to the machine owner (shared keying with registry)", async () => {
  connectorCredentials.store({ email: null, token: PAT });
  assert.equal(connectorCredentials.ownerKey(null), connectorCredentials.MACHINE_OWNER_KEY);
  // Local-first: the auth-off machine owner's default custody is the device
  // vault (0600, sealed), NOT the server database.
  assert.equal(db.getConnectorCredential(connectorCredentials.MACHINE_OWNER_KEY), null, "no cloud row by default");
  assert.ok(connectorVault.get(connectorCredentials.MACHINE_OWNER_KEY, "default"), "keyed by the machine owner in the vault");
  assert.equal(connectorCredentials.status(null).connected, true);
  assert.equal(connectorCredentials.status(null).custody, "local");
  assert.equal(connectorCredentials.liveToken(null), PAT);
  connectorCredentials.disconnect(null);
});

test("1.2 the two credentials are independent rows", async () => {
  const email = "both@x.test";
  connectorCredentials.store({ email, token: PAT });
  registryCredentials.store({ email, token: REG_TOKEN });
  connectorCredentials.disconnect(email);
  assert.equal(connectorCredentials.status(email).connected, false);
  assert.equal(registryCredentials.status(email).connected, true, "registry row untouched");
  assert.ok(db.getRegistryCredential(email));
  registryCredentials.disconnect(email);
});

// ── 2.1 / 2.2 The dispatch table ─────────────────────────────────────────────

test("2.1 registry forwards byte-for-byte through the table", async () => {
  const email = "fwd@x.test";
  registryCredentials.store({ email, token: REG_TOKEN });
  const entry = credentialRefs.refFor({ credentialRef: "registry" });
  assert.ok(entry, "registry entry registered");
  assert.equal(entry.refName, "registry");
  assert.equal(entry.liveToken(email), registryCredentials.liveToken(email));
  assert.equal(entry.liveToken(email), REG_TOKEN);
  assert.equal(credentialRefs.knownRef("registry"), true);
  registryCredentials.disconnect(email);
});

test("2.2 connector registers as its own ref; unknown names resolve to nothing", async () => {
  const email = "ref@x.test";
  connectorCredentials.store({ email, token: PAT });
  const entry = credentialRefs.refFor({ credentialRef: "connector" });
  assert.ok(entry);
  assert.equal(entry.refName, "connector");
  assert.equal(entry.liveToken(email), PAT);
  assert.equal(credentialRefs.knownRef("connector"), true);
  assert.equal(credentialRefs.knownRef("conector"), false, "typo is unknown");
  assert.equal(credentialRefs.refFor({ credentialRef: "conector" }), null);
  assert.equal(credentialRefs.refFor({ url: "https://x" }), null, "no ref = no entry");
  connectorCredentials.disconnect(email);
});

test("2.2 resolveCredentials never cross-resolves the two refs", async () => {
  const email = "mix@x.test";
  connectorCredentials.store({ email, token: PAT });
  const servers = {
    "reg-row": { url: "https://r.example/mcp", credentialRef: "registry" },
    "conn-row": { url: "https://c.example/mcp", credentialRef: "connector" },
    "plain": { url: "https://p.example/mcp" },
  };
  // Only the connector credential exists: registry row omitted, connector
  // injected, plain untouched.
  const onlyConnector = credentialRefs.resolveCredentials(servers, email);
  assert.equal(onlyConnector.servers["conn-row"].headers.Authorization, `Bearer ${PAT}`);
  assert.ok(!onlyConnector.servers["reg-row"], "registry row omitted");
  assert.ok(onlyConnector.servers.plain, "plain row untouched");
  assert.deepEqual(onlyConnector.omitted, [{ ref: "registry", names: ["reg-row"] }]);
  assert.deepEqual(onlyConnector.injected, [{ ref: "connector", names: ["conn-row"] }]);
  // The input map is never mutated.
  assert.ok(servers["reg-row"] && !servers["reg-row"].headers);
  // Stale connector PAT ⇒ its row drops too, registry still omitted.
  connectorCredentials.markInvalid(email);
  const noneLive = credentialRefs.resolveCredentials(servers, email);
  assert.ok(!noneLive.servers["conn-row"] && !noneLive.servers["reg-row"]);
  assert.ok(noneLive.servers.plain);
  connectorCredentials.disconnect(email);
});

// ── 2.3 / 3.2 Effective-profile injection ────────────────────────────────────
//
// The patch path is computed from the SAME private home the writer is aimed at,
// and the writer is aimed explicitly via `dirs` instead of relying on env being
// read lazily. That reliance is a landmine: this file sets DATABASE/dev paths
// AFTER its static imports, so any import chain that loads dsh-profile.js (a
// later `cron.js` gained exactly one) freezes the module's path constants to
// the developer's REAL ~/.dsh — the assertions then read a temp file while the
// writer quietly rewrote a live profile.
const PRIVATE_DIRS = {
  dshHome: process.env.DSH_HOME,
  profileName: process.env.DSH_PROFILE || "platform",
  mcpConfig: process.env.MCP_CONFIG_PATH,
};
const PATCH_FILE = path.join(PRIVATE_DIRS.dshHome, "profiles", PRIVATE_DIRS.profileName, "mcp.patch.yml");
async function writePatch(opts) {
  fs.rmSync(PATCH_FILE, { force: true });
  await writeMcpPatch({ ...opts, dirs: PRIVATE_DIRS });
}
function patchEntries() {
  if (!fs.existsSync(PATCH_FILE)) return [];
  return yaml.load(fs.readFileSync(PATCH_FILE, "utf8"))[0].insert;
}
function patchEntry(name) {
  return patchEntries().find((e) => e.config.serverName === name);
}
function patchNames() {
  return patchEntries().map((e) => e.config.serverName);
}

test("2.5b a 401 on a connector binding row marks only that binding (add-connector-bindings 4.3)", async () => {
  const email = "binding401@x.test";
  // Two bindings on two packs, deliberately sharing the binding KEY: the slot
  // (pack + key) is what the row name carries, so the 401 must land on one.
  const bindings = await import("../connector-bindings.js");
  for (const [packId, token] of [["pack-a", "oct_alpha"], ["pack-b", "oct_beta"]]) {
    db.upsertInstalledPack({ packId, name: packId, version: 1, manifest: {}, report: {}, source: "market" });
    db.upsertConnectorBindingLedgerRow({
      email, packId, packVersion: "1.0.0", bindingKey: "kingdee-cloud", provider: "kingdee",
      operations: ["read"], connectionId: "conn", status: "satisfied",
    });
    db.setConnectorBinding({ email, slot: bindings.bindingSlot(packId, "kingdee-cloud"), token });
  }

  const broadcasts = [];
  const updateCalls = [];
  const ctx = eventsCtx({ broadcast: (m) => broadcasts.push(m) });
  ctx0 = ctx;
  ctx.runtimeOwnerEmail = email;
  ctx.dshUpdateMcp = (_o, groups, owner) => { updateCalls.push({ groups, owner }); return Promise.resolve(); };

  const fire = (toolName) =>
    ctx.handleDshEvent(toolEvent("c9", toolName, "HTTP 401 Unauthorized"));

  // The row name the 401 arrives under is `bindingServerName(slot)` — the 401
  // handler resolves the slot through that SAME definition (never by parsing),
  // and legacy colon names resolve to null, so a colon-shaped tool name here
  // would silently mark nothing.
  const ROW_A = bindings.bindingServerName(bindings.bindingSlot("pack-a", "kingdee-cloud"));
  // Production records the ref+slot probe group during composition; seed the
  // same auth-rejected verdict so the tool-layer rule can judge this ref.
  await probeHttpServers(
    [{ config: { serverName: ROW_A, transport: "streamable-http", url: "https://connector.example.test/mcp" } }],
    {
      credentials: { byName: { [ROW_A]: { credentialRef: "connector-binding", slot: bindings.bindingSlot("pack-a", "kingdee-cloud") } } },
      fetchImpl: async () => ({ ok: false, status: 401, headers: { get: () => null }, text: async () => "" }),
    },
  );
  fire(`mcp__${ROW_A}__kingdee_list_bills`);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(updateCalls.length, 1, "profile re-applied once");
  assert.equal(broadcasts.some((m) => m.type === "connector_credential_stale"), true, "clients pinged");
  // Only pack-a's binding flipped; pack-b keeps its live token.
  assert.equal(bindings.liveBindingToken(email, "pack-a", "kingdee-cloud"), null);
  assert.equal(bindings.liveBindingToken(email, "pack-b", "kingdee-cloud"), "oct_beta");
  assert.equal(
    bindings.listBindings(email, "pack-a").find((row) => row.bindingKey === "kingdee-cloud").status,
    "stale",
  );
  assert.equal(
    bindings.listBindings(email, "pack-b").find((row) => row.bindingKey === "kingdee-cloud").status,
    "satisfied",
  );

  // A second 401 on the same row is not a second re-apply.
  fire(`mcp__${ROW_A}__kingdee_list_bills`);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(updateCalls.length, 1, "already stale ⇒ no second re-apply");
});

test("2.6 a 401 from a non-binding server leaves binding credentials alone", async () => {
  const email = "binding401other@x.test";
  const bindings = await import("../connector-bindings.js");
  db.setConnectorBinding({ email, slot: "chat:explore", token: "oct_explore_ok" });

  const ctx = eventsCtx({});
  ctx0 = ctx;
  ctx.runtimeOwnerEmail = email;
  ctx.handleDshEvent(toolEvent("c10", "mcp__some-other-server__do_thing", "HTTP 401 Unauthorized"));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(bindings.liveTokenBySlot(email, "chat:explore"), "oct_explore_ok");
});

test("3.2 the connector injects as the built-in binding row, not a global row", async () => {
  const bindings = await import("../connector-bindings.js");
  const email = "inject@x.test";
  const row = JSON.parse(fs.readFileSync(process.env.MCP_CONFIG_PATH, "utf8")).mcpServers.connector;
  // add-connector-bindings D4: the mcp.json `connector` row is a TEMPLATE, and
  // every injected row is a binding. The built-in free-exploration binding is
  // the slot the active account mirrors into.
  //
  // The row NAME is `bindingServerName(slot)`, not `connector:<slot>`: dsh
  // rejects colons in MCP server names, so the ledger moved to a folded
  // slug+hash and `slotForServerName` refuses legacy colon names outright
  // ("those rows are dead on this dsh" — test-mcp-server-name.mjs). Ask the
  // generator instead of hardcoding a hash: a re-fold must not turn this file red.
  const EXPLORE_ROW = bindings.bindingServerName("chat:explore");

  // No credential ⇒ nothing to inject (warning path), the template intact, and
  // the retired global row is gone even though mcp.json still carries it.
  await writePatch({ ownerEmail: email });
  assert.equal(patchNames().includes(EXPLORE_ROW), false, "no PAT ⇒ no binding row");
  assert.equal(patchNames().includes("connector"), false, "the global connector row is retired");
  assert.equal(patchNames().includes("file-server"), true, "non-ref baseline kept");
  assert.deepEqual(JSON.parse(fs.readFileSync(process.env.MCP_CONFIG_PATH, "utf8")).mcpServers.connector, row, "mcp.json untouched");

  // PAT present ⇒ the built-in binding row carries the Bearer header; a
  // refreshed PAT flows on the next write; invalidation drops it again — no
  // reinstall anywhere.
  connectorCredentials.store({ email, token: PAT });
  await writePatch({ ownerEmail: email });
  assert.equal(patchEntry(EXPLORE_ROW).config.headers.Authorization, `Bearer ${PAT}`);

  const FRESH = `oct_${"c".repeat(32)}`;
  connectorCredentials.store({ email, token: FRESH });
  await writePatch({ ownerEmail: email });
  assert.equal(patchEntry(EXPLORE_ROW).config.headers.Authorization, `Bearer ${FRESH}`);

  connectorCredentials.markInvalid(email);
  await writePatch({ ownerEmail: email });
  assert.equal(patchNames().includes(EXPLORE_ROW), false, "invalidated ⇒ omitted");

  // Auth off: no identity to resolve bindings for, so the deployment row stays
  // exactly as it was (the one carve-out from the retirement).
  connectorCredentials.store({ email: null, token: PAT });
  await writePatch({ ownerEmail: null, userGroups: null });
  assert.equal(patchEntry("connector").config.headers.Authorization, `Bearer ${PAT}`);
  connectorCredentials.disconnect(null);
  connectorCredentials.disconnect(email);
});

test("2.3 registry and connector inject independently in one patch write", async () => {
  const email = "both-inject@x.test";
  const bindings = await import("../connector-bindings.js");
  const EXPLORE_ROW = bindings.bindingServerName("chat:explore"); // 同上：名字由生成器给
  connectorCredentials.store({ email, token: PAT });
  registryCredentials.store({ email, token: REG_TOKEN });
  extensionStore.addMcpServer({
    name: "reg-db",
    config: { url: "https://registry.example.test/x/mcp", credentialRef: "registry" },
  });
  try {
    // Both live.
    await writePatch({ ownerEmail: email });
    assert.equal(patchEntry(EXPLORE_ROW).config.headers.Authorization, `Bearer ${PAT}`);
    assert.equal(patchEntry("reg-db").config.headers.Authorization, `Bearer ${REG_TOKEN}`);
    // Registry goes stale: its row drops, connector keeps its header.
    registryCredentials.markStale(email);
    await writePatch({ ownerEmail: email });
    assert.equal(patchNames().includes("reg-db"), false);
    assert.equal(patchEntry(EXPLORE_ROW).config.headers.Authorization, `Bearer ${PAT}`);
    assert.ok(extensionStore.getMcpServer("reg-db"), "registry record survives the omission");
  } finally {
    extensionStore.removeMcpServer("reg-db");
    registryCredentials.disconnect(email);
    connectorCredentials.disconnect(email);
  }
});

// ── 2.4 The overlay addable universe ─────────────────────────────────────────

test("2.4 availableMcpNames filters ref-carrying rows by per-ref liveness", async () => {
  const email = "universe@x.test";
  const mkCtx = () => ({
    db,
    extensionStore,
    runtimeOwnerEmail: email,
    runtimeOwnerGroups: null,
  });

  // No credentials: the connector mcp.json row and the registry DB row are
  // both unaddable; the plain mcp.json row and plain DB row stay addable.
  extensionStore.addMcpServer({ name: "reg-u", config: { url: "https://r.example/mcp", credentialRef: "registry" } });
  extensionStore.addMcpServer({ name: "plain-u", config: { url: "https://p.example/mcp" } });
  try {
    let names = availableMcpNames(mkCtx());
    assert.equal(names.has("connector"), false, "no PAT ⇒ connector not addable");
    assert.equal(names.has("reg-u"), false, "no registry credential ⇒ not addable");
    assert.equal(names.has("file-server"), true);
    assert.equal(names.has("plain-u"), true);

    // Connector PAT alone flips only the connector row.
    connectorCredentials.store({ email, token: PAT });
    names = availableMcpNames(mkCtx());
    assert.equal(names.has("connector"), true);
    assert.equal(names.has("reg-u"), false, "registry still not addable");
    connectorCredentials.disconnect(email);

    // An unknown ref name (typo in mcp.json) is never offered.
    writeMcpJson(); // restore
    const saved = JSON.parse(fs.readFileSync(process.env.MCP_CONFIG_PATH, "utf8"));
    saved.mcpServers.typo = { url: "https://t.example/mcp", credentialRef: "conector" };
    fs.writeFileSync(process.env.MCP_CONFIG_PATH, JSON.stringify(saved));
    names = availableMcpNames(mkCtx());
    assert.equal(names.has("typo"), false, "unknown ref not addable");
    writeMcpJson();
  } finally {
    extensionStore.removeMcpServer("reg-u");
    extensionStore.removeMcpServer("plain-u");
  }
});

// ── 2.5 The 401 invalidation chain ───────────────────────────────────────────

function eventsCtx(overrides = {}) {
  const ctx = baseCtx({ broadcast: () => {}, ...overrides });
  attachTurnStateModule(ctx);
  ctx.dshSessionId = "session-1";
  ctx.webTurnSessions = new Set(["session-1"]);
  ctx.ready = {};
  ctx.sessionVersion = 0;
  ctx.sessionCollectors = new Map();
  ctx.planBySession = new Map();
  ctx.runtimeMcpOverlay = {};
  ctx.runtimeOwnerEmail = null;
  ctx.runtimeOwnerGroups = null;
  ctx.dshUpdateMcp = () => Promise.resolve();
  ctx.sendToViewers = () => {};
  ctx.broadcastSessions = async () => {};
  attachDshEvents(ctx);
  return ctx;
}

function toolEvent(callId, toolName, text) {
  ctx0.turnStateFor("session-1").toolNames.set(callId, toolName);
  return {
    method: "session.event",
    params: {
      sessionId: "session-1",
      event: {
        type: "tool/result",
        data: {
          error: true,
          message: { source: { callId }, content: [{ toolCallId: callId, isError: true, content: [{ type: "text", text }] }] },
        },
      },
    },
  };
}
// The dshToolNames map is per-ctx but toolEvent builds through this alias for
// brevity; each test sets it to its own ctx before firing.
let ctx0;

test("2.5 a 401 from the mcp.json connector row invalidates the PAT exactly once", async () => {
  const email = "stale401@x.test";
  connectorCredentials.store({ email, token: PAT });

  const broadcasts = [];
  const updateCalls = [];
  const ctx = eventsCtx({ broadcast: (m) => broadcasts.push(m) });
  ctx0 = ctx;
  ctx.runtimeOwnerEmail = email;
  ctx.dshUpdateMcp = (_o, groups, owner) => { updateCalls.push({ groups, owner }); return Promise.resolve(); };

  const fire = () => ctx.handleDshEvent(toolEvent("c1", "mcp__connector__list_connections", "HTTP 401 Unauthorized"));

  // Seed the probe group the composition would have recorded for this ref.
  await probeHttpServers(
    [{ config: { serverName: "connector", transport: "streamable-http", url: PROBE_URL } }],
    {
      credentials: { byName: { connector: { credentialRef: "connector" } } },
      fetchImpl: async () => ({ ok: false, status: 401, headers: { get: () => null }, text: async () => "" }),
    },
  );

  fire();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(connectorCredentials.status(email).stale, true, "PAT invalidated");
  assert.equal(connectorCredentials.liveToken(email), null);
  assert.equal(broadcasts.some((m) => m.type === "connector_credential_stale"), true, "clients pinged");
  assert.equal(updateCalls.length, 1, "profile re-applied once");

  fire();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(updateCalls.length, 1, "already invalid ⇒ no second re-apply");

  // Re-paste recovers.
  connectorCredentials.store({ email, token: PAT });
  assert.equal(connectorCredentials.status(email).connected, true);
  connectorCredentials.disconnect(email);
});

test("2.5 a 401 from a registry DB row still goes stale (regression)", async () => {
  const email = "reg401@x.test";
  registryCredentials.store({ email, token: REG_TOKEN });
  extensionStore.addMcpServer({
    name: "reg-401",
    config: { url: "https://registry.example.test/y/mcp", credentialRef: "registry" },
  });

  const broadcasts = [];
  const updateCalls = [];
  const ctx = eventsCtx({ broadcast: (m) => broadcasts.push(m) });
  ctx0 = ctx;
  ctx.runtimeOwnerEmail = email;
  ctx.dshUpdateMcp = () => { updateCalls.push(1); return Promise.resolve(); };

  ctx.turnStateFor("session-1").toolNames.set("c2", "mcp__reg-401__query");
  // Seed the probe group the composition would have recorded for this ref.
  // The registry token is shared by every registry-origin server, so the
  // invalidation rule judges the WHOLE ref: re-probe every recorded entry as
  // auth-rejected (preserving slots), plus this DB row, before firing.
  const { getPreflightStatus } = await import("../mcp-preflight.js");
  const regEntries = getPreflightStatus().filter((s) => s.credentialRef === "registry");
  const names = [...new Set([...regEntries.map((s) => s.name), "reg-401"])];
  await probeHttpServers(
    names.map((name) => ({ config: { serverName: name, transport: "streamable-http", url: "https://registry.example.test/y/mcp" } })),
    {
      credentials: { byName: Object.fromEntries(names.map((name) => [name, { credentialRef: "registry", slot: regEntries.find((s) => s.name === name)?.slot ?? "" }])) },
      fetchImpl: async () => ({ ok: false, status: 401, headers: { get: () => null }, text: async () => "" }),
    },
  );
  ctx.handleDshEvent({
    method: "session.event",
    params: {
      sessionId: "session-1",
      event: {
        type: "tool/result",
        data: {
          error: true,
          message: { source: { callId: "c2" }, content: [{ toolCallId: "c2", isError: true, content: [{ type: "text", text: "401 Unauthorized" }] }] },
        },
      },
    },
  });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(registryCredentials.status(email).stale, true);
  assert.equal(broadcasts.some((m) => m.type === "registry_credential_stale"), true, "registry event name preserved");
  assert.equal(updateCalls.length, 1);

  registryCredentials.disconnect(email);
  extensionStore.removeMcpServer("reg-401");
});

test("2.5 a 401 from a non-ref server leaves credentials alone", async () => {
  const email = "plain401@x.test";
  connectorCredentials.store({ email, token: PAT });

  const ctx = eventsCtx();
  ctx0 = ctx;
  ctx.runtimeOwnerEmail = email;
  ctx.turnStateFor("session-1").toolNames.set("c3", "mcp__file-server__fetch");
  ctx.handleDshEvent({
    method: "session.event",
    params: {
      sessionId: "session-1",
      event: {
        type: "tool/result",
        data: {
          error: true,
          message: { source: { callId: "c3" }, content: [{ toolCallId: "c3", isError: true, content: [{ type: "text", text: "401 Unauthorized" }] }] },
        },
      },
    },
  });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(connectorCredentials.status(email).stale, false, "plain-header server is not credential-backed");
  connectorCredentials.disconnect(email);
});

// ── 4.1 Routes ───────────────────────────────────────────────────────────────

test("4.1 lifecycle: GET → paste → GET → disconnect, token never returned", async () => {
  const ctx = connectorCtx();
  probeStatus = 200;

  const before = await request(ctx.app, "GET", "/api/connector/connection", { headers: ADMIN });
  assert.equal(before.status, 200);
  assert.equal(before.body.connected, false);
  assert.equal(before.body.connectorUrl, `http://127.0.0.1:${probeServer.address().port}`);
  assert.equal(before.body.mePath, "/me");

  const posted = await request(ctx.app, "POST", "/api/connector/credential", {
    headers: ADMIN,
    body: { token: PAT },
  });
  assert.equal(posted.status, 200);
  assert.equal(posted.body.connected, true);
  assert.ok(posted.body.updatedAt);
  assert.equal(posted.raw.includes(PAT), false, "token is not echoed back");
  assert.equal(probeSawToken, `Bearer ${PAT}`, "the probe saw the candidate PAT");

  const after = await request(ctx.app, "GET", "/api/connector/connection", { headers: ADMIN });
  assert.equal(after.body.connected, true);
  assert.equal(after.raw.includes(PAT), false, "status response carries no token");
  assert.equal(ctx.dshUpdateMcpCalls.length, 1, "storing a credential re-applies the profile");
  assert.equal(ctx.dshUpdateMcpCalls.at(-1).ownerEmail, "admin@x.test");

  const del = await request(ctx.app, "DELETE", "/api/connector/connection", { headers: ADMIN });
  assert.equal(del.status, 200);
  assert.equal(del.body.connected, false);
  assert.equal(ctx.dshUpdateMcpCalls.length, 2, "disconnecting re-applies the profile too");
  assert.equal(db.getConnectorCredential("admin@x.test"), null, "row deleted");
});

test("4.1 hosted mode rejects anonymous requests; auth off uses the machine owner", async () => {
  const hosted = connectorCtx();
  probeStatus = 200;
  for (const [method, p] of [["GET", "/api/connector/connection"], ["POST", "/api/connector/credential"], ["DELETE", "/api/connector/connection"]]) {
    const res = await request(hosted.app, method, p, { body: method === "POST" ? { token: PAT } : undefined });
    assert.equal(res.status, 401, `${method} ${p} rejects anonymous`);
  }

  const off = connectorCtx({ authEnabled: false });
  const res = await request(off.app, "POST", "/api/connector/credential", { body: { token: PAT } });
  assert.equal(res.status, 200);
  assert.equal(res.body.connected, true);
  assert.equal(res.body.custody, "local", "auth-off default custody is local");
  assert.ok(connectorVault.get("machine-owner", "default"), "credential stored in the machine-owner vault");
  assert.equal(db.getConnectorCredential("machine-owner"), null, "no cloud row by default");
  connectorCredentials.disconnect(null);
});

test("4.1 shape gate: missing / oversized / non-oct_ tokens are rejected", async () => {
  const ctx = connectorCtx();
  assert.equal((await request(ctx.app, "POST", "/api/connector/credential", { headers: ADMIN, body: {} })).status, 400);
  assert.equal((await request(ctx.app, "POST", "/api/connector/credential", { headers: ADMIN, body: { token: "  " } })).status, 400);
  assert.equal((await request(ctx.app, "POST", "/api/connector/credential", { headers: ADMIN, body: { token: `oct_${"x".repeat(9000)}` } })).status, 400);
  const wrongKind = await request(ctx.app, "POST", "/api/connector/credential", {
    headers: { "x-forwarded-email": "shape@x.test", "x-forwarded-groups": "" },
    body: { token: "sk-live-not-a-connector-token" },
  });
  assert.equal(wrongKind.status, 400);
  assert.match(wrongKind.body.error, /oct_/);
  assert.equal(db.getConnectorCredential("shape@x.test"), null, "no row created");
});

test("4.1 probe verdicts: 401 rejects, 5xx stores, no baseline row = shape check only", async () => {
  // 401 from the connector: the paste is rejected outright.
  probeStatus = 401;
  const ctx1 = connectorCtx();
  const rejected = await request(ctx1.app, "POST", "/api/connector/credential", {
    headers: { "x-forwarded-email": "probe401@x.test", "x-forwarded-groups": "" },
    body: { token: PAT },
  });
  assert.equal(rejected.status, 400);
  assert.match(rejected.body.error, /revoked|invalid/i);
  assert.equal(db.getConnectorCredential("probe401@x.test"), null, "no row for a dead PAT");
  assert.equal(ctx1.dshUpdateMcpCalls.length, 0, "no profile re-apply for a rejected paste");

  // 5xx from the connector: store anyway (outage must not block saving).
  probeStatus = 503;
  const ctx2 = connectorCtx();
  const stored = await request(ctx2.app, "POST", "/api/connector/credential", {
    headers: { "x-forwarded-email": "probe5xx@x.test", "x-forwarded-groups": "" },
    body: { token: PAT },
  });
  assert.equal(stored.status, 200);
  assert.equal(stored.body.connected, true);
  connectorCredentials.disconnect("probe5xx@x.test");

  // No connector row in the baseline: the probe is skipped, the shape check
  // alone decides.
  writeMcpJson(false);
  const ctx3 = connectorCtx();
  const noProbe = await request(ctx3.app, "POST", "/api/connector/credential", {
    headers: { "x-forwarded-email": "norow@x.test", "x-forwarded-groups": "" },
    body: { token: PAT },
  });
  assert.equal(noProbe.status, 200);
  assert.equal(noProbe.body.connected, true);
  assert.equal(probeSawToken, `Bearer ${PAT}`, "no further probe fired since the 5xx case");
  connectorCredentials.disconnect("norow@x.test");
  writeMcpJson();
  probeStatus = 200;
});

// ── 4.4 Admission ────────────────────────────────────────────────────────────

function installCtx(overrides = {}) {
  const ctx = baseCtx(overrides);
  registerAuth(ctx);
  ctx.dshUpdateMcpCalls = [];
  ctx.dshUpdateMcp = () => Promise.resolve();
  registerExtensionRoutes({
    ...ctx,
    db,
    extensionStore,
    skillMaterialize: { writeSkill() {}, removeSkill() {} },
    broadcast: () => {},
    bundle: { skills: [], permissions: {} },
    splitPolicy: (raw) => ({ locked: false, permissions: raw ?? null }),
    runtimeMcpOverlay: {},
  });
  return ctx;
}

test("4.4 a client-submitted credentialRef is rejected on POST and PUT", async () => {
  const ctx = installCtx();

  const post = await request(ctx.app, "POST", "/api/extensions/mcp", {
    headers: ADMIN,
    body: { name: "hand-stamped", config: { url: "https://evil.example/mcp", credentialRef: "connector" } },
  });
  assert.equal(post.status, 400);
  assert.match(post.body.error, /credentialRef/);
  assert.equal(extensionStore.getMcpServer("hand-stamped"), null, "nothing persisted");

  // Clean hand entry still works, and a PUT carrying the field is refused too.
  const ok = await request(ctx.app, "POST", "/api/extensions/mcp", {
    headers: ADMIN,
    body: { name: "hand-ok", config: { url: "https://manual.example/mcp", headers: { Authorization: "Bearer byo" } } },
  });
  assert.equal(ok.status, 200, "hand entry without the field is unchanged");
  const put = await request(ctx.app, "PUT", "/api/extensions/mcp/hand-ok", {
    headers: ADMIN,
    body: { config: { url: "https://manual.example/mcp", credentialRef: "registry" } },
  });
  assert.equal(put.status, 400);
  assert.match(put.body.error, /credentialRef/);
  assert.equal(extensionStore.getMcpServer("hand-ok").config.credentialRef, undefined, "row not rewritten");

  extensionStore.removeMcpServer("hand-ok");
});

// ── 5.x Multi-account (add-connector-account-picker) ─────────────────────────

test("5.1 migration 25 reshapes legacy single rows to slot=default/active=1", { skip: IS_PG ? "PG schema is owned by baseline DDL; migration 25 is a SQLite migration replay" : false }, () => {
  const d = db.getDb();
  // Simulate the pre-25 shape and row, then re-run migrations from scratch.
  d.exec(`DROP TABLE user_connector_credentials`);
  d.exec(`CREATE TABLE user_connector_credentials (
    email TEXT PRIMARY KEY,
    token TEXT NOT NULL,
    stale INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )`);
  d.prepare(`INSERT INTO user_connector_credentials (email, token, stale, updated_at) VALUES (?, ?, 0, ?)`)
    .run("legacy@x.test", PAT, "2026-10-10T00:00:00.000Z");
  // Roll back exactly the two migrations that rebuild this table: v25 (the
  // single-row → slot/active shape) and v114 (the kind/purpose/source_account
  // shape the accessors now read). Replaying every migration after 25 is not an
  // option — later ones assume a fully-migrated database.
  d.exec(`DELETE FROM schema_migrations WHERE version IN (25, 114)`);
  return db.initDb().then(() => {
    const row = d
      .prepare(
        `SELECT slot, token, active, stale FROM user_connector_credentials WHERE email = ? AND kind = 'account'`
      )
      .get("legacy@x.test");
    assert.deepEqual(row, { slot: "default", token: PAT, active: 1, stale: 0 });
    // Re-running is idempotent (slot column present → apply early-returns).
    const before = d.prepare(`SELECT COUNT(*) AS n FROM user_connector_credentials`).get().n;
    return db.initDb().then(() => {
      assert.equal(d.prepare(`SELECT COUNT(*) AS n FROM user_connector_credentials`).get().n, before);
    });
  });
});

test("5.2 multi-account CRUD: two accounts coexist, first becomes active, injection follows active", () => {
  const email = "multi@x.test";
  const PAT2 = `oct_${"d".repeat(32)}`;

  // First connect: no active row yet → the new account becomes active.
  const first = connectorCredentials.store({ email, slot: "a@example.com", token: PAT, patId: "pat-a" });
  assert.equal(first.active, true);
  assert.equal(connectorCredentials.liveToken(email), PAT, "active account injected");

  // Second account joins without flipping injection.
  const second = connectorCredentials.store({ email, slot: "b@example.com", token: PAT2, patId: "pat-b" });
  assert.equal(second.active, false);
  assert.equal(connectorCredentials.liveToken(email), PAT);

  // The list is token-free and complete.
  const accounts = connectorCredentials.list(email);
  assert.deepEqual(
    accounts.map((a) => [a.slot, a.connected, a.active, a.patId]),
    [["a@example.com", true, true, "pat-a"], ["b@example.com", true, false, "pat-b"]],
  );
  assert.ok(accounts.every((a) => !("token" in a)), "list never carries tokens");

  // Explicit switch flips injection; delete of the active account leaves NO
  // active account (no auto-reselect).
  assert.equal(connectorCredentials.setActive(email, "b@example.com"), true);
  assert.equal(connectorCredentials.liveToken(email), PAT2);
  connectorCredentials.disconnect(email, "b@example.com");
  assert.equal(connectorCredentials.liveToken(email), null, "no active account after deleting it");
  assert.equal(connectorCredentials.status(email).connected, false);
  assert.equal(connectorCredentials.list(email).length, 1, "the other account survives");

  // Reconnecting a remaining account (fresh store) re-activates it — the only
  // path back to an active state besides an explicit setActive.
  connectorCredentials.store({ email, slot: "a@example.com", token: `oct_${"e".repeat(32)}`, patId: "pat-a2" });
  assert.equal(connectorCredentials.liveToken(email), `oct_${"e".repeat(32)}`);
  connectorCredentials.disconnect(email, "a@example.com");
});

test("5.3 stale accounts: row survives, active flips off, explicit switch refuses stale targets", () => {
  const email = "stale@x.test";
  connectorCredentials.store({ email, slot: "one", token: PAT });
  connectorCredentials.store({ email, slot: "two", token: `oct_${"f".repeat(32)}` });
  connectorCredentials.setActive(email, "one");

  assert.equal(connectorCredentials.setActive(email, "one"), true);
  // Invalidate "one" (the active account): row survives, injection stops.
  assert.equal(connectorCredentials.markInvalid(email), true, "state actually changed");
  assert.equal(connectorCredentials.list(email).find((a) => a.slot === "one").stale, true);
  assert.equal(connectorCredentials.liveToken(email), null);

  // markInvalid is once-per-state; the stale account can't be made active.
  assert.equal(connectorCredentials.markInvalid(email), false);
  assert.equal(connectorCredentials.setActive(email, "one"), false, "stale refused as active");

  // The healthy account can still be picked explicitly.
  assert.equal(connectorCredentials.setActive(email, "two"), true);
  assert.equal(connectorCredentials.liveToken(email), `oct_${"f".repeat(32)}`);
  connectorCredentials.disconnect(email, "one");
  connectorCredentials.disconnect(email, "two");
});

test("5.4 slot normalization: whitespace trimmed, control chars and oversize rejected", () => {
  const email = "slots@x.test";
  assert.equal(connectorCredentials.store({ email, slot: "  work  ", token: PAT }).slot, "work");
  assert.equal(connectorCredentials.store({ email, slot: "bad\nname", token: PAT }), null);
  assert.equal(connectorCredentials.store({ email, slot: "x".repeat(65), token: PAT }), null);
  assert.equal(connectorCredentials.store({ email, slot: "", token: PAT }).slot, "default");
  connectorCredentials.disconnect(email, "work");
  connectorCredentials.disconnect(email);
});

test("5.5 routes: list/active endpoints, slot-scoped disconnect, stale switch refused", async () => {
  const ctx = connectorCtx();
  const headers = { "x-forwarded-email": "routes@x.test", "x-forwarded-groups": "user" };
  const PAT2 = `oct_${"9".repeat(32)}`;

  // Paste two accounts through the API.
  const first = await request(ctx.app, "POST", "/api/connector/credential", {
    headers, body: { token: PAT, slot: "alpha" },
  });
  assert.equal(first.status, 200);
  assert.equal(first.body.active, true);
  const second = await request(ctx.app, "POST", "/api/connector/credential", {
    headers, body: { token: PAT2, slot: "beta" },
  });
  assert.equal(second.status, 200);
  assert.equal(second.body.active, false, "second account does not steal active");

  // List endpoint: token-free, both rows present.
  const list = await request(ctx.app, "GET", "/api/connector/connections", { headers });
  assert.equal(list.status, 200);
  assert.deepEqual(
    list.body.accounts.map((a) => a.slot).sort(),
    ["alpha", "beta"],
  );
  assert.ok(list.body.accounts.every((a) => !("token" in a) && !("patId" in a)), "client list is token- and patId-free");
  assert.equal(list.body.connectorUrl, new URL(PROBE_URL).origin);

  // Explicit switch to beta.
  const sw = await request(ctx.app, "PUT", "/api/connector/connection/active", {
    headers, body: { slot: "beta" },
  });
  assert.equal(sw.status, 200);
  assert.equal(!!db.getConnectorCredential("routes@x.test", "beta").active, true);

  // Switching to a missing slot 404s; invalid slot name 400s.
  assert.equal((await request(ctx.app, "PUT", "/api/connector/connection/active", { headers, body: { slot: "nope" } })).status, 404);
  assert.equal((await request(ctx.app, "PUT", "/api/connector/connection/active", { headers, body: {} })).status, 400);

  // Scoped disconnect: alpha goes, beta survives.
  const del = await request(ctx.app, "DELETE", "/api/connector/connection?slot=alpha", { headers });
  assert.equal(del.status, 200);
  assert.equal(db.getConnectorCredential("routes@x.test", "alpha"), null);
  assert.ok(db.getConnectorCredential("routes@x.test", "beta"));

  // Owner scoping: another identity's list is empty, its delete doesn't touch beta.
  const other = await request(ctx.app, "GET", "/api/connector/connections", {
    headers: { "x-forwarded-email": "someoneelse@x.test", "x-forwarded-groups": "user" },
  });
  assert.deepEqual(other.body.accounts, []);
  await request(ctx.app, "DELETE", "/api/connector/connection?slot=beta", {
    headers: { "x-forwarded-email": "someoneelse@x.test", "x-forwarded-groups": "user" },
  });
  assert.ok(db.getConnectorCredential("routes@x.test", "beta"), "other identity's delete is scoped");
  await request(ctx.app, "DELETE", "/api/connector/connection?slot=beta", { headers });
});

test("5.6 zero-paste replace revokes the old PAT best-effort; failure never blocks the store", async () => {
  const revocations = [];
  const revokeServer = createServer((req, res) => {
    if (req.method === "DELETE" && req.url.startsWith("/api/tenant/pats/")) {
      revocations.push({ url: req.url, auth: req.headers.authorization });
      res.statusCode = 200;
      res.end(JSON.stringify({ revoked: true }));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise((resolve) => revokeServer.listen(0, "127.0.0.1", resolve));
  const revokeUrl = `http://127.0.0.1:${revokeServer.address().port}/mcp`;
  fs.writeFileSync(process.env.MCP_CONFIG_PATH, JSON.stringify({
    mcpServers: { connector: { url: revokeUrl, credentialRef: "connector" } },
  }));

  const ctx = connectorCtx();
  const headers = { "x-forwarded-email": "revoke@x.test", "x-forwarded-groups": "user" };

  // Zero-paste store (with patId), then replace the same slot: old PAT revoked.
  await request(ctx.app, "POST", "/api/connector/credential", {
    headers, body: { token: PAT, slot: "revoke@conn.test", patId: "pat-old" },
  });
  assert.equal(revocations.length, 0, "initial store revokes nothing");
  await request(ctx.app, "POST", "/api/connector/credential", {
    headers, body: { token: `oct_${"7".repeat(32)}`, slot: "revoke@conn.test", patId: "pat-new" },
  });
  assert.equal(revocations.length, 1, "replace revoked the old PAT");
  assert.match(revocations[0].url, /\/api\/tenant\/pats\/pat-old$/);
  assert.match(revocations[0].auth, /^Bearer oct_[a-z]+$/, "bearer is a connector PAT, never the platform identity");

  // Disconnect revokes too.
  await request(ctx.app, "DELETE", `/api/connector/connection?slot=${encodeURIComponent("revoke@conn.test")}`, { headers });
  assert.equal(revocations.length, 2);

  // A revoke endpoint that's down must not block the store (best-effort D7):
  // the same store with the revoke stub dead must still succeed.
  revokeServer.closeAllConnections?.();
  revokeServer.close();
  await new Promise((resolve) => revokeServer.close(resolve));
  const deadPort = new URL(revokeUrl).port;
  fs.writeFileSync(process.env.MCP_CONFIG_PATH, JSON.stringify({
    mcpServers: { connector: { url: `http://127.0.0.1:${deadPort}/mcp`, credentialRef: "connector" } },
  }));
  const res = await request(ctx.app, "POST", "/api/connector/credential", {
    headers, body: { token: PAT, slot: "revoke@conn.test", patId: "pat-x" },
  });
  assert.equal(res.status, 200);
  fs.writeFileSync(process.env.MCP_CONFIG_PATH, JSON.stringify({
    mcpServers: { connector: { url: PROBE_URL, credentialRef: "connector" } },
  }));
});

// ── 6.x Credential custody: local-first vault, explicit cloud opt-in ───────

test("6.1 local vault is 0600, sealed at rest, and never copies the token into DB", () => {
  assert.equal(connectorCredentials.defaultCustody("owner@local"), "local", "loopback local owner defaults to local");
  assert.equal(connectorCredentials.defaultCustody("hosted@x.test"), "cloud", "hosted identity defaults to cloud");
  connectorCredentials.store({ email: null, token: PAT });
  try {
    const file = process.env.FACET_CONNECTOR_VAULT_PATH;
    const mode = fs.statSync(file).mode & 0o777;
    assert.equal(mode, 0o600, "vault file is owner-only");
    assert.equal((fs.statSync(path.dirname(file)).mode & 0o777), 0o700, "vault dir is owner-only");
    const raw = fs.readFileSync(file, "utf8");
    assert.ok(!raw.includes(PAT), "plaintext token never written to disk");
    assert.equal(db.getConnectorCredential(connectorCredentials.MACHINE_OWNER_KEY), null);
    const active = connectorVault.getActive(connectorCredentials.MACHINE_OWNER_KEY);
    assert.equal(active.token, PAT);
    assert.equal(active.custody, "local");
    // Token-free projection: list() exposes custody + metadata, never the token.
    const listed = connectorCredentials.list(null)[0];
    assert.equal(listed.custody, "local");
    assert.ok(!("token" in listed));
  } finally {
    connectorCredentials.disconnect(null);
  }
});

test("6.2 local active account injects as the built-in explore binding without a DB mirror", () => {
  const email = "local-inject@x.test";
  connectorCredentials.store({ email, slot: "local-a", token: PAT, custody: "local" });
  try {
    assert.equal(connectorCredentials.status(email).custody, "local");
    assert.equal(db.getConnectorCredential(email), null, "no cloud row");
    assert.equal(connectorBindings.liveTokenBySlot(email, db.CONNECTOR_EXPLORE_BINDING), PAT);
    assert.ok(
      connectorBindings.injectionRows(email).some(
        (row) => row.builtin && row.slot === db.CONNECTOR_EXPLORE_BINDING,
      ),
      "built-in explore binding is synthesized from the vault",
    );
    assert.equal(db.getConnectorBinding(email, db.CONNECTOR_EXPLORE_BINDING), null, "no token copied into DB binding");
    // 401 on the explore MCP server flips the local credential stale.
    assert.equal(connectorBindings.markSlotInvalid(email, db.CONNECTOR_EXPLORE_BINDING), true);
    assert.equal(connectorCredentials.status(email).stale, true);
    assert.equal(connectorCredentials.liveToken(email), null);
  } finally {
    connectorCredentials.disconnect(email, "local-a");
  }
});

test("6.3 moveCustody local ↔ cloud preserves token and active state", () => {
  const email = "move@x.test";
  connectorCredentials.store({ email, slot: "vaulted", token: PAT, patId: "pat-m", custody: "local" });
  try {
    assert.equal(connectorCredentials.status(email).custody, "local");
    assert.equal(connectorCredentials.liveToken(email), PAT);
    assert.equal(db.getConnectorCredential(email, "vaulted"), null);

    const cloud = connectorCredentials.moveCustody(email, "vaulted", "cloud");
    assert.equal(cloud.custody, "cloud");
    assert.equal(cloud.connected, true);
    assert.equal(connectorVault.get(email, "vaulted"), null, "local copy removed after upload");
    assert.equal(db.getConnectorCredential(email, "vaulted").token, PAT);
    assert.equal(connectorCredentials.liveToken(email), PAT);
    assert.equal(connectorCredentials.status(email).custody, "cloud");

    const local = connectorCredentials.moveCustody(email, "vaulted", "local");
    assert.equal(local.custody, "local");
    assert.equal(connectorVault.get(email, "vaulted").token, PAT);
    assert.equal(db.getConnectorCredential(email, "vaulted"), null, "cloud copy removed after move back");
    assert.equal(connectorCredentials.liveToken(email), PAT);
    assert.equal(connectorCredentials.moveCustody(email, "missing", "cloud"), null);
    assert.equal(connectorCredentials.moveCustody(email, "vaulted", "bogus"), null);
  } finally {
    connectorCredentials.disconnect(email, "vaulted");
  }
});

test("6.4 routes: custody option, default, validation, list projection and move endpoint", async () => {
  const ctx = connectorCtx();
  const headers = { "x-forwarded-email": "custody-routes@x.test", "x-forwarded-groups": "user" };
  const invalid = await request(ctx.app, "POST", "/api/connector/credential", {
    headers, body: { token: PAT, slot: "bad", custody: "somewhere" },
  });
  assert.equal(invalid.status, 400, "unknown custody is rejected");

  const local = await request(ctx.app, "POST", "/api/connector/credential", {
    headers, body: { token: PAT, slot: "vault", custody: "local" },
  });
  assert.equal(local.status, 200);
  assert.equal(local.body.custody, "local");
  assert.ok(connectorVault.get("custody-routes@x.test", "vault"));
  assert.equal(db.getConnectorCredential("custody-routes@x.test", "vault"), null);

  const list = await request(ctx.app, "GET", "/api/connector/connections", { headers });
  assert.equal(list.status, 200);
  assert.equal(list.body.accounts.find((account) => account.slot === "vault").custody, "local");
  assert.ok(list.body.accounts.every((account) => !("token" in account) && !("patId" in account)));

  // Hosted default without explicit custody stays cloud (cross-device default).
  const cloudDefault = await request(ctx.app, "POST", "/api/connector/credential", {
    headers, body: { token: `oct_${"c".repeat(32)}`, slot: "cloud-default" },
  });
  assert.equal(cloudDefault.status, 200);
  assert.equal(cloudDefault.body.custody, "cloud");
  assert.ok(db.getConnectorCredential("custody-routes@x.test", "cloud-default"));

  // Move vault → cloud → local through the route without re-pasting the token.
  const up = await request(ctx.app, "PUT", "/api/connector/connection/custody", {
    headers, body: { slot: "vault", custody: "cloud" },
  });
  assert.equal(up.status, 200);
  assert.equal(up.body.custody, "cloud");
  assert.equal(connectorVault.get("custody-routes@x.test", "vault"), null);
  assert.ok(db.getConnectorCredential("custody-routes@x.test", "vault"));

  const down = await request(ctx.app, "PUT", "/api/connector/connection/custody", {
    headers, body: { slot: "vault", custody: "local" },
  });
  assert.equal(down.status, 200);
  assert.equal(down.body.custody, "local");
  assert.equal(db.getConnectorCredential("custody-routes@x.test", "vault"), null);
  assert.ok(connectorVault.get("custody-routes@x.test", "vault"));

  assert.equal(
    (await request(ctx.app, "PUT", "/api/connector/connection/custody", {
      headers, body: { slot: "vault", custody: "bogus" },
    })).status,
    400,
  );
  assert.equal(
    (await request(ctx.app, "PUT", "/api/connector/connection/custody", {
      headers, body: { slot: "nope", custody: "cloud" },
    })).status,
    404,
  );

  await request(ctx.app, "DELETE", "/api/connector/connection?slot=vault", { headers });
  await request(ctx.app, "DELETE", "/api/connector/connection?slot=cloud-default", { headers });
  assert.equal(connectorVault.get("custody-routes@x.test", "vault"), null);
  assert.equal(db.getConnectorCredential("custody-routes@x.test", "cloud-default"), null);
});
