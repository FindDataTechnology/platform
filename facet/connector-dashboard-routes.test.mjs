// Connector Ability board: local projection, tenant projection and the
// static page's structural contract.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  collectTenantOverview,
  projectProvider,
  registerConnectorDashboardRoutes,
  summarizeBindings,
} from "./connector-dashboard-routes.js";
import { createConnectorClient } from "../connector-bindings.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_USER = { email: "owner@example.test" };

function fakeApp() {
  const routes = [];
  return {
    routes,
    get(pathname, handler) { routes.push({ method: "get", path: pathname, handler }); },
    post(pathname, handler) { routes.push({ method: "post", path: pathname, handler }); },
  };
}

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    setHeader(name, value) { this.headers[name] = value; return this; },
    json(data) { this.body = data; return this; },
  };
}

function ability() {
  return {
    schema: "connector-ability/1",
    abilityId: "connector",
    version: "1.0.0",
    providerContract: "facet-connector-provider/1",
    defaultProvider: "open-connector",
    selectedProvider: "open-connector",
    status: {
      id: "open-connector",
      name: "OpenConnector",
      configured: true,
      origin: "https://connector.example.test",
      mcpEndpoint: "https://connector.example.test/mcp",
      credentialRef: "connector",
      capabilities: ["credentials", "bindings", "tenant-catalog"],
    },
    providers: [],
  };
}

const ACCOUNTS = [
  { slot: "default", connected: true, stale: false, active: false, updatedAt: "2026-12-29T10:00:00.000Z", custody: "cloud" },
  { slot: "acct-2", connected: true, stale: false, active: true, updatedAt: "2026-12-30T09:00:00.000Z", custody: "local" },
];

const LEDGER = [
  { packId: "pack-a", packVersion: "1.0.0", bindingKey: "crm", provider: "salesforce", operations: ["read", "write"], status: "satisfied", optional: false, role: null, grantedAt: "2026-12-30T08:00:00.000Z", updatedAt: "2026-12-30T08:00:00.000Z" },
  { packId: "pack-a", packVersion: "1.0.0", bindingKey: "chat", provider: "slack", operations: ["read"], status: "missing", optional: false, role: null, grantedAt: null, updatedAt: "2026-12-30T08:00:00.000Z" },
  { packId: "pack-b", packVersion: "2.0.0", bindingKey: "wms", provider: "wms", operations: ["read"], status: "unmapped", optional: false, role: "wms", grantedAt: null, updatedAt: "2026-12-30T08:00:00.000Z" },
  { packId: "pack-b", packVersion: "2.0.0", bindingKey: "logs", provider: "log", operations: [], status: "missing", optional: true, role: null, grantedAt: null, updatedAt: "2026-12-30T08:00:00.000Z" },
  { packId: "pack-c", packVersion: "0.1.0", bindingKey: "old", provider: "old", operations: [], status: "deprecated", optional: false, role: null, grantedAt: null, updatedAt: "2026-12-30T08:00:00.000Z" },
];

function makeHarness(overrides = {}) {
  const app = fakeApp();
  const deps = {
    resolveUser: () => APP_USER,
    getAbility: ability,
    credentials: { listForClient: () => ACCOUNTS, defaultCustody: () => "cloud" },
    bindings: { listBindings: () => LEDGER },
    database: {
      isDbReady: () => true,
      listConnectorRoleMappings: () => [{ role: "wms", provider: "wangdian", updatedAt: "2026-12-30T08:00:00.000Z" }],
    },
    readOrigin: () => "https://connector.example.test",
    tenantClientFactory: () => null,
    ...overrides,
  };
  registerConnectorDashboardRoutes(app, deps);
  const route = (pathname) => {
    const found = app.routes.find((item) => item.method === "get" && item.path === pathname);
    assert.ok(found, `GET ${pathname} must be registered`);
    return found.handler;
  };
  return { app, local: route("/api/connector/dashboard"), tenant: route("/api/connector/tenant-overview") };
}

test("summarizeBindings separates required gaps, optional gaps and deprecated history", () => {
  const summary = summarizeBindings(LEDGER.map((row) => ({ ...row, operations: row.operations || [] })));
  assert.equal(summary.total, 5);
  assert.equal(summary.activeTotal, 4, "deprecated ledger rows are listed but not counted as active");
  assert.equal(summary.satisfied, 1);
  assert.equal(summary.needsAction, 2, "missing required + unmapped require user action");
  assert.equal(summary.optionalUnmet, 1, "optional missing is reported separately");
  assert.equal(summary.satisfactionRate, 0.25);
  assert.equal(summary.byStatus.deprecated, 1);
  assert.deepEqual(summary.packs.map((pack) => [pack.packId, pack.total, pack.satisfied, pack.needsAction]), [
    ["pack-a", 2, 1, 1],
    ["pack-b", 2, 0, 1],
  ]);
});

test("local board returns token-free accounts, ledger rows and role mappings", async () => {
  const { local } = makeHarness();
  const res = fakeRes();
  await local({}, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.ability.abilityId, "connector");
  assert.equal(res.body.connector.meUrl, "https://connector.example.test/me");
  assert.equal(res.body.connector.mcpEndpoint, "https://connector.example.test/mcp");
  assert.deepEqual(res.body.store, { ready: true });
  assert.equal(res.body.accounts.length, 2);
  assert.deepEqual(
    res.body.accounts.map((account) => [account.slot, account.custody]),
    [["default", "cloud"], ["acct-2", "local"]],
    "account custody is projected so the board can say where a token lives",
  );
  assert.deepEqual(res.body.custodySummary, { local: 1, cloud: 1, defaultCustody: "cloud" });
  assert.equal(res.body.activeAccountSlot, "acct-2");
  assert.equal(res.body.bindings.length, 5);
  assert.deepEqual(res.body.bindings[0].operations, ["read", "write"]);
  assert.equal(res.body.bindings[1].grantedAt, null);
  assert.equal(res.body.bindingSummary.satisfied, 1);
  assert.deepEqual(res.body.roleMappings, [{ role: "wms", provider: "wangdian", updatedAt: "2026-12-30T08:00:00.000Z" }]);
  const wire = JSON.stringify(res.body);
  assert.doesNotMatch(wire, /"(token|patId|accessToken|refreshToken|password|secret)"/i, "projection must stay token-free");
});

test("local board reports db unavailability instead of fabricating empty accounts", async () => {
  const { local } = makeHarness({
    credentials: { listForClient: () => [], defaultCustody: () => "local" },
    database: { isDbReady: () => false, listConnectorRoleMappings: () => [] },
  });
  const res = fakeRes();
  await local({}, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.store, { ready: false, reason: "db_unavailable" });
  assert.deepEqual(res.body.accounts, []);
  assert.deepEqual(res.body.bindings, []);
  assert.equal(res.body.bindingSummary.satisfactionRate, null);
});

test("local vault accounts stay visible when the platform database is unavailable", async () => {
  const { local } = makeHarness({
    credentials: {
      listForClient: () => [
        { slot: "vault", connected: true, stale: false, active: true, updatedAt: "2026-12-30T10:00:00.000Z", custody: "local" },
      ],
      defaultCustody: () => "local",
    },
    database: { isDbReady: () => false, listConnectorRoleMappings: () => [] },
  });
  const res = fakeRes();
  await local({}, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.accounts.map((account) => [account.slot, account.custody]), [["vault", "local"]]);
  assert.equal(res.body.custodySummary.local, 1);
  assert.equal(res.body.custodySummary.defaultCustody, "local");
  assert.deepEqual(res.body.bindings, [], "ledger still needs the database");
});

test("both connector board routes require an identified user", async () => {
  const { local, tenant } = makeHarness({ resolveUser: () => null });
  for (const handler of [local, tenant]) {
    const res = fakeRes();
    await handler({}, res);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.error, "Authentication required");
    assert.equal(res.body.loginUrl, "/auth/login");
  }
});

test("tenant overview without a credential reports unknown, never zero", async () => {
  const { tenant } = makeHarness();
  const res = fakeRes();
  await tenant({}, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.state, "unknown");
  assert.equal(res.body.code, "no_credential");
  assert.equal(res.body.connections.state, "unknown");
  assert.equal(res.body.runs.summary, null);
  assert.equal(res.body.providers.total, null, "unknown catalog total must not be 0");
  assert.equal(res.body.providers.rows.length, 0);
});

test("tenant overview degrades per part and never forwards run input/output or profile secrets", async () => {
  const client = {
    connections: async () => ({
      ok: true,
      body: {
        connections: [
          {
            id: "conn-1",
            service: "slack",
            connectionName: "default",
            configured: true,
            authType: "oauth2",
            default: true,
            profile: { displayName: "My Slack", token: "xoxb-secret", accountId: "acct" },
          },
        ],
      },
    }),
    runs: async (limit) => {
      assert.equal(limit, 50);
      return {
        ok: true,
        body: {
          runs: [
            {
              startedAt: "2026-12-30T01:00:00.000Z",
              durationMs: 120,
              ok: true,
              service: "slack",
              actionId: "slack.send",
              caller: "agent",
              patName: "pack:a:chat",
              inputSummary: { message: "secret input" },
              outputSummary: { ok: true, payload: "secret output" },
              errorMessage: null,
            },
            {
              startedAt: "2026-12-30T02:00:00.000Z",
              durationMs: 880,
              ok: false,
              service: "github",
              actionId: "github.issue.create",
              caller: "web",
              errorCode: "upstream_error",
              errorMessage: "boom " + "x".repeat(400),
              inputSummary: { secret: true },
            },
          ],
        },
      };
    },
    providers: async () => ({ ok: false, code: "unauthorized" }),
  };
  const { tenant } = makeHarness({ tenantClientFactory: () => client });
  const res = fakeRes();
  await tenant({}, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.state, "partial");
  assert.equal(res.body.code, "unauthorized");
  assert.equal(res.body.connections.state, "ok");
  assert.equal(res.body.connections.rows.length, 1);
  assert.equal(res.body.connections.rows[0].displayName, "My Slack");
  assert.equal(res.body.runs.state, "ok");
  assert.equal(res.body.runs.rows[0].startedAt, "2026-12-30T02:00:00.000Z", "runs sorted newest first");
  assert.equal(res.body.runs.rows[0].errorMessage.length, 240, "error text is bounded");
  assert.equal(res.body.runs.rows[1].ok, true);
  assert.equal(res.body.runs.summary.sampleSize, 2);
  assert.equal(res.body.runs.summary.ok, 1);
  assert.equal(res.body.runs.summary.failed, 1);
  assert.equal(res.body.runs.summary.successRate, 0.5);
  assert.equal(res.body.runs.summary.avgDurationMs, 500);
  assert.equal(res.body.providers.state, "unknown");
  assert.equal(res.body.providers.code, "unauthorized");
  assert.equal(res.body.providers.total, null);

  const wire = JSON.stringify(res.body);
  assert.doesNotMatch(wire, /xoxb-secret|secret input|secret output|"inputSummary"|"outputSummary"/);
});

test("collectTenantOverview full success normalizes and sorts the provider catalog", async () => {
  const result = await collectTenantOverview({
    connectorUrl: "https://connector.example.test",
    client: {
      connections: async () => ({ ok: true, body: { connections: [] } }),
      runs: async () => ({ ok: true, body: { runs: [] } }),
      providers: async () => ({
        ok: true,
        body: {
          success: true,
          data: [
            { service: "github", displayName: "GitHub", categories: [{ id: "devtools", displayName: "devtools" }], scenario: "code", authTypes: ["oauth2", "api_key"], homepageUrl: "https://github.com" },
            { service: "bad", displayName: "Bad", categories: [], scenario: null, authTypes: [], homepageUrl: "javascript:alert(1)" },
          ],
        },
      }),
    },
  });
  assert.equal(result.state, "ok");
  assert.equal(result.code, null);
  assert.equal(result.connections.state, "ok");
  assert.equal(result.runs.state, "ok");
  assert.deepEqual(result.runs.summary, { sampleSize: 0, ok: 0, failed: 0, successRate: null, avgDurationMs: null, latestAt: null });
  assert.equal(result.providers.state, "ok");
  assert.deepEqual(result.providers.rows.map((row) => row.service), ["bad", "github"]);
  assert.equal(result.providers.rows[0].homepageUrl, null, "non-http homepage schemes are dropped");
  assert.deepEqual(result.providers.rows[1].categories, ["devtools"]);
  assert.deepEqual(result.providers.rows[1].authTypes, ["oauth2", "api_key"]);
  assert.equal(projectProvider({ service: "x", categories: ["a", { id: "b" }], scenario: { name: "S" } }).scenario, "S");
});

test("createConnectorClient exposes providers() and runs() over the same auth/timeout path", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization });
    return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) };
  };
  const client = createConnectorClient({ origin: "https://connector.example.test", token: "oct_test", fetchImpl });
  const providers = await client.providers();
  assert.deepEqual(providers, { ok: true, body: { success: true, data: [] } });
  assert.equal(calls[0].url, "https://connector.example.test/v1/providers");
  assert.equal(calls[0].auth, "Bearer oct_test");
  await client.runs(50);
  assert.equal(calls[1].url, "https://connector.example.test/api/tenant/runs?limit=50");
  await client.runs(999);
  assert.equal(calls[2].url, "https://connector.example.test/api/tenant/runs?limit=200");

  const unauthorized = createConnectorClient({
    origin: "https://connector.example.test",
    token: "oct_test",
    fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}) }),
  });
  assert.deepEqual(await unauthorized.providers(), { ok: false, code: "unauthorized" });
});

test("connector board page keeps one h1 and wires both read-only projections", () => {
  const html = fs.readFileSync(path.join(HERE, "web", "public", "connector.html"), "utf8");
  assert.equal((html.match(/<h1\b/g) || []).length, 1, "exactly one h1");
  assert.match(html, /<title>连接器中枢/);
  assert.match(html, /\/api\/connector\/dashboard/);
  assert.match(html, /\/api\/connector\/tenant-overview/);
  assert.match(html, /prefers-reduced-motion/);
  assert.match(html, /"aria-live":"polite"|aria-live="polite"/);
  assert.match(html, /id="providerDialog"/);
  assert.doesNotMatch(html, /https?:\/\/(cdn|unpkg|fonts\.googleapis)/i, "no external render-blocking assets");
  assert.doesNotMatch(html, /token=/, "no token query handoff");
});