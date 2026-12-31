// openspec: ability-endpoint-registry — 能力端点注册表（ability-endpoints/1）
// 的加载/归一纯单测：无网络、无进程，IO 全部经注入。
// Run: node --test facet/cli/ability-endpoints.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";

import {
  ABILITY_ENDPOINTS_ENV,
  ABILITY_ENDPOINTS_FILE_ENV,
  endpointHttpRow,
  abilityEndpointsPath,
  loadAbilityEndpoints,
  normalizeAbilityEndpoint,
} from "./ability-endpoints.mjs";

const HOME = path.join(os.tmpdir(), "facet-ae-home");
const ROOT = path.join(os.tmpdir(), "facet-ae-root");
const REG = path.join(HOME, ".facet", "ability-endpoints.json");
const existsOnly = (p) => p === REG;
const reader = (text) => (p, enc) => {
  assert.equal(p, REG);
  assert.equal(enc, "utf8");
  return text;
};

test("no source at all: ok, source=none, empty endpoints (never an error)", () => {
  const out = loadAbilityEndpoints({ env: {}, home: HOME, exists: () => false });
  assert.equal(out.ok, true);
  assert.equal(out.source, "none");
  assert.deepEqual(out.endpoints, {});
  assert.equal(out.path, REG);
});

test("inline env JSON wins over file; endpoints normalized to url + [{name,value}] headers", () => {
  const env = {
    [ABILITY_ENDPOINTS_ENV]: JSON.stringify({
      schema: "ability-endpoints/1",
      endpoints: {
        "fd-memory": { url: "http://203.0.113.10:7392/mcp/fd-memory", headers: { Authorization: "Bearer tok-a" } },
        library: { url: "http://203.0.113.10:7392/mcp/library", tokenEnv: "GW_TOKEN" },
      },
    }),
    GW_TOKEN: "tok-gw",
  };
  const out = loadAbilityEndpoints({ env, home: HOME, exists: () => true, readFileSync: () => { throw new Error("must not read file when inline env is set"); } });
  assert.equal(out.ok, true);
  assert.equal(out.source, "env");
  assert.deepEqual(out.endpoints["fd-memory"], { url: "http://203.0.113.10:7392/mcp/fd-memory", headers: [{ name: "Authorization", value: "Bearer tok-a" }] });
  assert.deepEqual(out.endpoints.library, { url: "http://203.0.113.10:7392/mcp/library", headers: [{ name: "Authorization", value: "Bearer tok-gw" }] });
});

test("file source: explicit FACET_ABILITY_ENDPOINTS_FILE path is read", () => {
  const env = { [ABILITY_ENDPOINTS_FILE_ENV]: "/etc/facet/endpoints.json" };
  const text = JSON.stringify({ endpoints: { library: { url: "https://gw.example/mcp/library" } } });
  const out = loadAbilityEndpoints({
    env,
    exists: (p) => p === "/etc/facet/endpoints.json",
    readFileSync: () => text,
  });
  assert.equal(out.ok, true);
  assert.equal(out.source, "file");
  assert.equal(out.path, "/etc/facet/endpoints.json");
  assert.deepEqual(out.endpoints.library, { url: "https://gw.example/mcp/library", headers: [] });
});

test("default path: <FACET_ROOT>/ability-endpoints.json, else ~/.facet/ability-endpoints.json", () => {
  assert.equal(abilityEndpointsPath({ env: {}, home: HOME }), REG);
  assert.equal(abilityEndpointsPath({ env: { FACET_ROOT: ROOT }, home: HOME }), path.join(ROOT, "ability-endpoints.json"));
  assert.equal(
    abilityEndpointsPath({ env: { FACET_ROOT: ROOT, [ABILITY_ENDPOINTS_FILE_ENV]: "/x/y.json" }, home: HOME }),
    "/x/y.json",
    "explicit file env beats FACET_ROOT",
  );
});

test("default file present on disk is loaded (file source)", () => {
  const text = JSON.stringify({ schema: "ability-endpoints/1", endpoints: { "fd-memory": { url: "http://203.0.113.10:7392/mcp/fd-memory" } } });
  const out = loadAbilityEndpoints({ env: {}, home: HOME, exists: existsOnly, readFileSync: reader(text) });
  assert.equal(out.ok, true);
  assert.equal(out.source, "file");
  assert.equal(out.endpoints["fd-memory"].url, "http://203.0.113.10:7392/mcp/fd-memory");
});

test("corrupt file: ok=false with error, endpoints empty (caller falls back, never guesses)", () => {
  const bad = loadAbilityEndpoints({ env: {}, home: HOME, exists: existsOnly, readFileSync: () => "{not json" });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, "invalid-json");
  assert.deepEqual(bad.endpoints, {});
  const schema = loadAbilityEndpoints({ env: {}, home: HOME, exists: existsOnly, readFileSync: () => JSON.stringify({ endpoints: [] }) });
  assert.equal(schema.ok, false);
  assert.equal(schema.error, "invalid-schema");
  const unreadable = loadAbilityEndpoints({
    env: {},
    home: HOME,
    exists: existsOnly,
    readFileSync: () => { const e = new Error("denied"); e.code = "EACCES"; throw e; },
  });
  assert.equal(unreadable.ok, false);
  assert.equal(unreadable.error, "unreadable:EACCES");
});

test("bad entries are reported in invalid; healthy entries still load", () => {
  const text = JSON.stringify({
    endpoints: {
      good: { url: "http://203.0.113.10:7392/mcp/good" },
      "no-url": { headers: { Authorization: "Bearer x" } },
      "bad-url": { url: "ftp://nope/mcp" },
      "not-object": "http://203.0.113.10:7392/mcp/x",
    },
  });
  const out = loadAbilityEndpoints({ env: {}, home: HOME, exists: existsOnly, readFileSync: reader(text) });
  assert.equal(out.ok, true);
  assert.deepEqual(Object.keys(out.endpoints), ["good"]);
  assert.deepEqual(out.invalid, [
    { name: "no-url", reason: "missing-url" },
    { name: "bad-url", reason: "invalid-url" },
    { name: "not-object", reason: "not-an-object" },
  ]);
});

test("header precedence: headers object → tokenEnv/token → headerEnv; duplicate header keeps the first", () => {
  const env = { GW_TOKEN: "gw-1", EXTRA: "x-2" };
  const ep = normalizeAbilityEndpoint(
    {
      url: "http://203.0.113.10:7392/mcp/library",
      headers: [{ name: "Authorization", value: "Bearer first-wins" }, { name: "X-Trace", value: "t" }],
      tokenEnv: "GW_TOKEN",
      token: "literal-token",
      headerEnv: { "X-Extra": "EXTRA", "X-Trace": "EXTRA", "X-Missing": "NOPE" },
    },
    { env },
  );
  assert.equal(ep.ok, true);
  assert.deepEqual(ep.endpoint.headers, [
    { name: "Authorization", value: "Bearer first-wins" },
    { name: "X-Trace", value: "t" },
    { name: "X-Extra", value: "x-2" },
  ]);
  const bare = normalizeAbilityEndpoint({ url: "http://h/mcp", tokenEnv: "GW_TOKEN" }, { env });
  assert.deepEqual(bare.endpoint.headers, [{ name: "Authorization", value: "Bearer gw-1" }]);
  const alreadyPrefixed = normalizeAbilityEndpoint({ url: "http://h/mcp", token: "Bearer abc" }, { env });
  assert.deepEqual(alreadyPrefixed.endpoint.headers, [{ name: "Authorization", value: "Bearer abc" }]);
});

test("endpointHttpRow: same shape as the acp-obligations http rows", () => {
  const row = endpointHttpRow("fd-memory", { url: "http://203.0.113.10:7392/mcp/fd-memory", headers: [{ name: "Authorization", value: "Bearer t" }] });
  assert.deepEqual(row, {
    type: "http",
    name: "fd-memory",
    url: "http://203.0.113.10:7392/mcp/fd-memory",
    headers: [{ name: "Authorization", value: "Bearer t" }],
  });
  const noHeaders = endpointHttpRow("library", { url: "http://h/mcp/library" });
  assert.deepEqual(noHeaders.headers, []);
});
