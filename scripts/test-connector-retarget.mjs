// Connector retarget + explicit upstream failure
// (blueprint wanxing-runtime us-wxr-connectors A1/A2).
//
// Run: node --test scripts/test-connector-retarget.mjs
//
// A1 — a connector's upstream endpoint is operator configuration (the
// `connector` row in mcp.json). Changing that row to another instance must
// re-point the very next mediated tool call, with the caller's request contract
// unchanged and the call still succeeding.
// A2 — when that upstream is unreachable, the call must return an explicit
// connector error (502 + `connector_unreachable`) and leave a record in the
// log; it must never turn into a successful empty result.
//
// The harness wires the REAL internal route + REAL connector mediation (with
// its real default origin resolver reading MCP_CONFIG_PATH) and stubs only the
// far edge: two minimal MCP-over-HTTP connector instances and, for A2, a port
// with nothing listening.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import express from "express";

import { createConnectorMediation, classifyConnectorCallError } from "../lib/connector-mediation.js";
import { createVisitorActorRegistry } from "../lib/visitor-actor-registry.js";
import { deploymentBindingSecretName } from "../deployment-bindings.js";
import { registerInternalPackRoutes } from "../gateway/packs-internal-routes.js";

const PACK = "pack-retarget";
const AGENT = "agent-retarget";
const AGENT_PATH = "agents/retarget/AGENT.md";
const SCOPE = "0123456789abcdef0123456789abcdef";
const BINDING = "crm";
const BINDING_PAT = "binding-pat-must-not-leak-into-logs";
const INTERNAL_TOKEN = "runner-service-token-for-retarget-test";

/** Minimal MCP-over-HTTP connector instance, labelled with its own answer. */
function connectorStub(label) {
  const calls = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      let msg = {};
      try {
        msg = JSON.parse(body || "{}");
      } catch {
        msg = {};
      }
      calls.push({
        url: req.url,
        method: msg.method ?? null,
        tool: msg.params?.name ?? null,
        actor: req.headers["x-oo-connector-actor-sub"] ?? null,
      });
      if (req.url === "/api/tenant/service-whoami") {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (typeof msg.method === "string" && msg.method.startsWith("notifications/")) {
        res.statusCode = 202;
        res.end();
        return;
      }
      let result = {};
      if (msg.method === "initialize") {
        result = {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: `connector-${label}`, version: "0.0.0" },
        };
      } else if (msg.method === "tools/call") {
        result = { content: [{ type: "text", text: `answer-from-${label}` }], isError: false };
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id ?? 1, result }));
    });
  });
  return {
    server,
    calls,
    label,
    async listen() {
      await new Promise((r) => server.listen(0, "127.0.0.1", r));
      return `http://127.0.0.1:${server.address().port}`;
    },
    close: () => new Promise((r) => server.close(r)),
  };
}

/** Reserve a loopback port, then close the listener so connections are refused. */
async function closedPortOrigin() {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return `http://127.0.0.1:${port}`;
}

async function boot() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "connector-retarget-"));
  const mcpConfigPath = path.join(tmp, "mcp.json");
  const prevConfigPath = process.env.MCP_CONFIG_PATH;
  process.env.MCP_CONFIG_PATH = mcpConfigPath;

  const stubA = connectorStub("A");
  const stubB = connectorStub("B");
  const originA = await stubA.listen();
  const originB = await stubB.listen();

  const pointAt = (origin) => {
    fs.writeFileSync(
      mcpConfigPath,
      JSON.stringify({ mcpServers: { connector: { url: `${origin}/mcp` } } }),
    );
  };

  const deployments = [
    {
      packId: PACK,
      agentId: AGENT,
      agentPath: AGENT_PATH,
      facade: true,
      connectorBindings: [{ key: BINDING }],
    },
  ];
  const registry = {
    deployments: (packId) => (packId === PACK ? deployments : []),
    allDeployments: () => deployments,
    deploymentSecretsForPack: (packId) =>
      packId === PACK
        ? [{ agentId: AGENT, name: deploymentBindingSecretName(BINDING), secretValue: BINDING_PAT }]
        : [],
  };
  const visitorActors = createVisitorActorRegistry();
  const records = [];
  const log = {
    warn: (line) => records.push(String(line)),
    error: (line) => records.push(String(line)),
  };

  const app = express();
  registerInternalPackRoutes(app, {
    registry,
    deployConfig: () => ({ token: INTERNAL_TOKEN }),
    visitorActors,
    connectorAction: createConnectorMediation({ registry, visitorActors, log }),
  });
  const server = await new Promise((r) => {
    const s = app.listen(0, "127.0.0.1", () => r(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  const callRaw = async (body) => {
    const res = await fetch(`${base}/api/packs/internal/connector-action/${PACK}/${AGENT}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${INTERNAL_TOKEN}` },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  return {
    tmp,
    stubA,
    stubB,
    originA,
    originB,
    pointAt,
    visitorActors,
    records,
    callRaw,
    async register(scope, actor) {
      const res = await fetch(`${base}/api/packs/internal/visitor-actor/${PACK}/${AGENT}`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${INTERNAL_TOKEN}` },
        body: JSON.stringify({ scope, actor, agent_path: AGENT_PATH }),
      });
      assert.equal(res.status, 200);
      return res.json();
    },
    async close() {
      await new Promise((r) => server.close(r));
      await stubA.close();
      await stubB.close();
      if (prevConfigPath === undefined) delete process.env.MCP_CONFIG_PATH;
      else process.env.MCP_CONFIG_PATH = prevConfigPath;
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
}

const toolsCalls = (stub) => stub.calls.filter((c) => c.method === "tools/call");

test("A1 changing the connector upstream config re-points the caller's next call", async () => {
  const h = await boot();
  try {
    h.pointAt(h.originA);
    await h.register(SCOPE, "oidc-sub-retarget");

    const callerBody = {
      scope: SCOPE,
      agent_path: AGENT_PATH,
      bindingKey: BINDING,
      tool: "list_contacts",
      arguments: { limit: 3 },
    };

    const first = await h.callRaw(callerBody);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.ok, true);
    assert.equal(first.body.text, "answer-from-A");
    assert.equal(first.body.executedAs, "actor");
    assert.equal(toolsCalls(h.stubA).length, 1);
    assert.equal(toolsCalls(h.stubB).length, 0);

    // Config change only: point the connector row at another instance.
    h.pointAt(h.originB);

    // The caller sends the SAME contract; no host, no URL, no new fields.
    const second = await h.callRaw(callerBody);
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(second.body.ok, true, "the call must still succeed after re-pointing");
    assert.equal(second.body.text, "answer-from-B");
    assert.equal(second.body.executedAs, "actor");
    assert.equal(toolsCalls(h.stubA).length, 1, "the old instance must not receive the re-pointed call");
    assert.equal(toolsCalls(h.stubB).length, 1);
    // The preflight followed the same configuration, not a cached origin.
    assert.ok(
      h.stubB.calls.some((c) => c.url === "/api/tenant/service-whoami" && c.actor === "oidc-sub-retarget"),
    );

    // The deployer path (no visitor scope) re-points the same way.
    h.pointAt(h.originA);
    const deployerCaller = { agent_path: AGENT_PATH, bindingKey: BINDING, tool: "list_contacts" };
    const third = await h.callRaw(deployerCaller);
    assert.equal(third.status, 200, JSON.stringify(third.body));
    assert.equal(third.body.ok, true);
    assert.equal(third.body.text, "answer-from-A");
    assert.equal(toolsCalls(h.stubA).length, 2);
  } finally {
    await h.close();
  }
});

test("A2 an unreachable connector upstream fails explicitly and is recorded", async () => {
  const h = await boot();
  try {
    const deadOrigin = await closedPortOrigin();
    h.pointAt(deadOrigin);
    await h.register(SCOPE, "oidc-sub-retarget");

    // Actor turn: the preflight discovers the unreachable upstream.
    const actorCall = await h.callRaw({
      scope: SCOPE,
      agent_path: AGENT_PATH,
      bindingKey: BINDING,
      tool: "list_contacts",
    });
    assert.equal(actorCall.status, 502);
    assert.equal(actorCall.body.ok, false);
    assert.equal(actorCall.body.code, "connector_unreachable");
    assert.match(actorCall.body.message, /unreachable/i);
    assert.equal("text" in actorCall.body, false, "must not degrade to an empty result");

    // Deployer turn: no preflight, so the failure surfaces from the MCP call.
    const deployerCall = await h.callRaw({
      agent_path: AGENT_PATH,
      bindingKey: BINDING,
      tool: "list_contacts",
    });
    assert.equal(deployerCall.status, 502);
    assert.equal(deployerCall.body.ok, false);
    assert.equal(deployerCall.body.code, "connector_unreachable");
    assert.equal("text" in deployerCall.body, false, "must not degrade to an empty result");

    const logged = h.records.filter((line) => line.includes("connector_unreachable"));
    assert.ok(logged.length >= 2, `expected records for both failures, got: ${JSON.stringify(h.records)}`);
    assert.ok(logged.some((line) => line.includes(BINDING) && line.includes("list_contacts")));
    assert.ok(logged.some((line) => line.includes(deadOrigin)));
    assert.equal(
      h.records.some((line) => line.includes(BINDING_PAT)),
      false,
      "failure records must never include the credential",
    );
  } finally {
    await h.close();
  }
});

test("A2b network / gateway failures classify as unreachable; missing results fail", async () => {
  assert.equal(classifyConnectorCallError(new TypeError("fetch failed")), "unreachable");
  const refused = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:9"), { code: "ECONNREFUSED" });
  assert.equal(classifyConnectorCallError(Object.assign(new TypeError("fetch failed"), { cause: refused })), "unreachable");
  assert.equal(classifyConnectorCallError(Object.assign(new Error("bad gateway"), { code: 502 })), "unreachable");
  assert.equal(classifyConnectorCallError(Object.assign(new Error("slow"), { name: "TimeoutError" })), "timeout");
  assert.equal(classifyConnectorCallError(new Error("unexpected payload")), "error");

  const visitorActors = createVisitorActorRegistry();
  const records = [];
  const mediation = createConnectorMediation({
    registry: {
      deployments: () => [{ agentId: AGENT, agentPath: AGENT_PATH }],
      deploymentSecretsForPack: () => [
        { agentId: AGENT, name: deploymentBindingSecretName(BINDING), secretValue: BINDING_PAT },
      ],
    },
    visitorActors,
    connectorOrigin: () => "http://127.0.0.1:9",
    callTool: async () => null,
    log: { warn: (line) => records.push(String(line)) },
  });
  const out = await mediation.call({
    packId: PACK,
    agentId: AGENT,
    agentPath: AGENT_PATH,
    bindingKey: BINDING,
    tool: "list_contacts",
  });
  assert.equal(out.ok, false);
  assert.equal(out.code, "connector_tool_error");
  assert.ok(records.some((line) => line.includes("returned no result")));
});