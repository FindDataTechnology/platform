// Unit test — an initialize-time 401 must invalidate the backing credential.
//
// Root cause this pins: dsh-mcp-client gets 401 during the MCP initialize
// handshake, so it registers ZERO tools and no tool event ever fires — the
// existing tool-layer 401 handler never runs, the credential stays "connected",
// and every profile write keeps re-shipping the rejected token. The platform
// preflight probes initialize with the exact patch headers; a 401 there is the
// earliest observable auth failure and must mark the ref stale (so the next
// write omits the server and the connection center prompts a re-mint).
//
// Run: node --test scripts/test-mcp-preflight-auth-invalidation.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import yaml from "js-yaml";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-preflight-auth-"));
process.env.DB_PATH = path.join(TMP, "platform.db");
process.env.PLATFORM_DATA_DIR = TMP;
process.env.DSH_HOME = path.join(TMP, "dsh");
process.env.MCP_CONFIG_PATH = path.join(TMP, "mcp.json");
process.env.MCP_PREFLIGHT_FILE = path.join(TMP, "preflight.json");
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });
fs.writeFileSync(process.env.MCP_CONFIG_PATH, JSON.stringify({ mcpServers: {} }));
process.chdir(TMP);

test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const db = await import("../db.js");
const registryCredentials = await import("../registry-credentials.js");
const extensionStore = await import("../extension-store.js");
const { probeHttpServers, probeHttpServersOnce } = await import("../mcp-preflight.js");
const { writeMcpPatch } = await import("../dsh-profile.js");
const { markCredentialStaleOn401 } = await import("../server/dsh-events.js");

await db.initDb();

const PATCH_FILE = path.join(process.env.DSH_HOME, "profiles", "platform", "mcp.patch.yml");
const EMAIL = "stale@x.test";

function liveJwt(expSeconds) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: "u", exp: expSeconds })}.sig`;
}
const TOKEN = liveJwt(Math.floor(Date.now() / 1000) + 168 * 3600);
const SERVER = "fd-open-data-mcp";
const SERVER_CONFIG = { url: "http://127.0.0.1:9/mcp", credentialRef: "registry" };
const ENTRY_CONFIG = { ...SERVER_CONFIG, transport: "streamable-http" };

function patchNames() {
  if (!fs.existsSync(PATCH_FILE)) return [];
  return yaml.load(fs.readFileSync(PATCH_FILE, "utf8"))[0].insert.map((e) => e.config.serverName);
}

// Boot composition probes; the wake line used to issue a SECOND initialize per
// server. Same entries must reuse the in-flight probe; changed headers must
// start a new one (a rotated token is a different patch).
test("boot and wake metrics reuse one probe for identical entries", async () => {
  const calls = [];
  const fake = async (url) => {
    calls.push(url);
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      text: async () => JSON.stringify({ result: { serverInfo: { name: "x", version: "1" } } }),
    };
  };
  const entries = [{ config: { serverName: "dedup", transport: "streamable-http", url: "http://127.0.0.1:9/dedup/mcp" } }];
  const first = probeHttpServersOnce(entries, { fetchImpl: fake });
  const second = probeHttpServersOnce(entries, {
    fetchImpl: () => { throw new Error("the wake reader must not open a second probe"); },
  });
  assert.equal(second, first, "identical compositions share the boot probe promise");
  await first;
  assert.equal(calls.length, 1, "one initialize per server, not two");

  const rotated = [{ config: { ...entries[0].config, headers: { Authorization: "Bearer rotated" } } }];
  await probeHttpServersOnce(rotated, { fetchImpl: fake });
  assert.equal(calls.length, 2, "new headers invalidate the probe cache");
});

test("initialize 401 marks the credential stale; the next write omits the server", async () => {
  registryCredentials.store({ email: EMAIL, token: TOKEN });
  assert.equal(registryCredentials.status(EMAIL).stale, false, "starts connected");
  extensionStore.addMcpServer({ name: SERVER, config: SERVER_CONFIG });

  const fake401 = async () => ({ ok: false, status: 401, headers: { get: () => null } });
  const results = await probeHttpServers([{ config: { serverName: SERVER, ...ENTRY_CONFIG } }], {
    fetchImpl: fake401,
    credentials: { ownerEmail: EMAIL, byName: { [SERVER]: SERVER_CONFIG } },
  });

  assert.equal(results[0].state, "auth-rejected", "probe recorded the 401");
  assert.equal(registryCredentials.status(EMAIL).stale, true, "credential marked stale");
  assert.equal(registryCredentials.liveToken(EMAIL), null, "stale token is no longer injectable");

  fs.rmSync(PATCH_FILE, { force: true });
  await writeMcpPatch({ ownerEmail: EMAIL });
  assert.equal(patchNames().includes(SERVER), false, "stale credential ⇒ server omitted, not re-shipped");

  extensionStore.removeMcpServer(SERVER);
  db.deleteRegistryCredential(EMAIL);
});

test("initialize 200 does not invalidate the credential", async () => {
  registryCredentials.store({ email: EMAIL, token: TOKEN });
  const fake200 = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    text: async () => JSON.stringify({ result: { serverInfo: { name: "x", version: "1" } } }),
  });
  await probeHttpServers([{ config: { serverName: SERVER, ...ENTRY_CONFIG } }], {
    fetchImpl: fake200,
    credentials: { ownerEmail: EMAIL, byName: { [SERVER]: SERVER_CONFIG } },
  });
  assert.equal(registryCredentials.status(EMAIL).stale, false, "a healthy probe leaves the credential alone");
  db.deleteRegistryCredential(EMAIL);
});

// 2026-12-02 live defect: the registry ref is ONE token shared by every
// registry-origin server. A single 401 (facet-ops-mcp) marked it stale while
// fd-open-data-mcp probed 200 in the same pass, and all 13 registry servers
// vanished from the patch. One rejected upstream proves nothing about the
// shared credential.
test("one 401 among servers sharing a ref does not invalidate the shared credential", async () => {
  const GOOD_NAME = "fd-open-data-mcp";
  const BAD_NAME = "facet-ops-mcp";
  const GOOD = { url: "http://127.0.0.1:9/good/mcp", credentialRef: "registry" };
  const BAD = { url: "http://127.0.0.1:9/bad/mcp", credentialRef: "registry" };
  registryCredentials.store({ email: EMAIL, token: TOKEN });
  extensionStore.addMcpServer({ name: GOOD_NAME, config: GOOD });
  extensionStore.addMcpServer({ name: BAD_NAME, config: BAD });

  const fakeMixed = async (url) =>
    String(url).includes("/good/")
      ? {
          ok: true,
          status: 200,
          headers: { get: () => null },
          text: async () => JSON.stringify({ result: { serverInfo: { name: "g", version: "1" } } }),
        }
      : { ok: false, status: 401, headers: { get: () => null } };

  const results = await probeHttpServers(
    [
      { config: { serverName: GOOD_NAME, transport: "streamable-http", ...GOOD } },
      { config: { serverName: BAD_NAME, transport: "streamable-http", ...BAD } },
    ],
    {
      fetchImpl: fakeMixed,
      credentials: { ownerEmail: EMAIL, byName: { [GOOD_NAME]: GOOD, [BAD_NAME]: BAD } },
    },
  );

  assert.equal(results.find((r) => r.name === BAD_NAME).state, "auth-rejected");
  assert.equal(results.find((r) => r.name === GOOD_NAME).state, "ok");
  assert.equal(
    registryCredentials.status(EMAIL).stale,
    false,
    "one rejected upstream must not kill the shared token",
  );
  assert.ok(registryCredentials.liveToken(EMAIL), "token stays injectable");

  fs.rmSync(PATCH_FILE, { force: true });
  await writeMcpPatch({ ownerEmail: EMAIL });
  const names = patchNames();
  assert.ok(names.includes(GOOD_NAME), "healthy registry server is still published");
  assert.ok(names.includes(BAD_NAME), "the rejected server ships too; its probe state is the diagnosis");

  extensionStore.removeMcpServer(GOOD_NAME);
  extensionStore.removeMcpServer(BAD_NAME);
  db.deleteRegistryCredential(EMAIL);
});

// Same rule on the TOOL layer (dsh-events markCredentialStaleOn401): the
// losing side of the old substring check is the digit "401" in ordinary tool
// output, and the losing side of the old invalidation is one server's tool
// error killing every server of the shared registry token.
const TOOL_CTX = { runtimeOwnerEmail: EMAIL };
const GOOD = { url: "http://127.0.0.1:9/good/mcp", credentialRef: "registry" };
const BAD = { url: "http://127.0.0.1:9/bad/mcp", credentialRef: "registry" };
const GOOD_NAME = "fd-open-data-mcp";
const BAD_NAME = "facet-ops-mcp";
const fakeMixedProbe = async (url) =>
  String(url).includes("/good/")
    ? {
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () => JSON.stringify({ result: { serverInfo: { name: "g", version: "1" } } }),
      }
    : { ok: false, status: 401, headers: { get: () => null } };
const fakeAll401 = async () => ({ ok: false, status: 401, headers: { get: () => null } });
const GROUP_ENTRIES = [
  { config: { serverName: GOOD_NAME, transport: "streamable-http", ...GOOD } },
  { config: { serverName: BAD_NAME, transport: "streamable-http", ...BAD } },
];
// `ownerEmail` deliberately absent: record the group WITHOUT letting preflight
// do the invalidation, so the tool-layer handler under test is the only actor.
const GROUP_CREDENTIALS = { byName: { [GOOD_NAME]: GOOD, [BAD_NAME]: BAD } };

test("a tool-level 401 among servers sharing a ref does not invalidate the shared credential", async () => {
  registryCredentials.store({ email: EMAIL, token: TOKEN });
  extensionStore.addMcpServer({ name: GOOD_NAME, config: GOOD });
  extensionStore.addMcpServer({ name: BAD_NAME, config: BAD });
  await probeHttpServers(GROUP_ENTRIES, { fetchImpl: fakeMixedProbe, credentials: GROUP_CREDENTIALS });

  await markCredentialStaleOn401(TOOL_CTX, `mcp__${BAD_NAME}__list_items`, "MCP error -32603: HTTP 401 Unauthorized");

  assert.equal(
    registryCredentials.status(EMAIL).stale,
    false,
    "one tool-level 401 must not kill the token every server shares",
  );
  assert.ok(registryCredentials.liveToken(EMAIL), "token stays injectable");
});

test("a definitive all-rejected group still invalidates the shared credential", async () => {
  // Same ref, same servers — now every recorded member rejected.
  await probeHttpServers(GROUP_ENTRIES, { fetchImpl: fakeAll401, credentials: GROUP_CREDENTIALS });
  assert.equal(registryCredentials.status(EMAIL).stale, false, "preflight did not invalidate (no ownerEmail passed)");

  await markCredentialStaleOn401(TOOL_CTX, `mcp__${BAD_NAME}__list_items`, "Unauthorized");

  assert.equal(registryCredentials.status(EMAIL).stale, true, "every server of the ref rejected it");
  assert.equal(registryCredentials.liveToken(EMAIL), null, "stale token is no longer injectable");

  extensionStore.removeMcpServer(GOOD_NAME);
  extensionStore.removeMcpServer(BAD_NAME);
  db.deleteRegistryCredential(EMAIL);
});

test("a stray 401 in ordinary tool output does not invalidate", async () => {
  registryCredentials.store({ email: EMAIL, token: TOKEN });

  await markCredentialStaleOn401(
    TOOL_CTX,
    `mcp__${BAD_NAME}__report`,
    "Report: 401 records scanned; revenue $401; row 401 belongs to Acme.",
  );

  assert.equal(registryCredentials.status(EMAIL).stale, false, "the digits alone are not an auth verdict");
  assert.ok(registryCredentials.liveToken(EMAIL), "token stays injectable");
  db.deleteRegistryCredential(EMAIL);
});
