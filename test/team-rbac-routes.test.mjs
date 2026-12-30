// Team-builder RBAC route E2E (us-tb-rbac-by-preference A1/A2):
// from-template → GET rbac → authorize allow → revoke → authorize deny →
// decisions show opposite verdicts, all through the real fleet routes.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import express from "express";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "team-rbac-routes-"));
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = tmpRoot;
process.env.DSH_HOME = path.join(tmpRoot, "dsh");
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });

const cron = await import("../cron.js");
const chatHistory = await import("../chat-history.js");
const dbModule = await import("../db.js");
const engine = await import("../task-engine.js");
const { createFleetDatabase, setFleetDatabase } = await import("../server/routes/fleets-db.js");
const { createFleetRoutes } = await import("../server/routes/fleets.js");

await dbModule.initDb();
await chatHistory.initChatHistory();
fs.writeFileSync(path.join(tmpRoot, "jobs.json"), "[]");
await engine.initTaskEngine({
  broadcast: () => {},
  runTurn: async () => ({ ok: true }),
  isBusy: () => false,
});

test.after(async () => {
  cron.shutdown?.();
  await engine.idle();
  await new Promise((r) => setTimeout(r, 50));
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

let fleetDb;
beforeEach(() => {
  fleetDb = createFleetDatabase({
    file: path.join(tmpRoot, `fleets-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.db`),
  });
  setFleetDatabase(fleetDb);
});

const ALIVE = (m) => ({ alive: m?.targetId !== "ghost", label: m?.targetId ?? "?", clusterName: null });

function rbacManifest() {
  return {
    agents: [{ id: "tpl-pub", name: "Publisher" }],
    mcpServers: [{ registryName: "fd-memory", allowTools: ["memory_query"] }],
    fleet: {
      name: "RBAC 路由队",
      members: [
        {
          ref: "publisher",
          title: "Publisher",
          target: { kind: "pack-preset", packId: "pack_rbac_route", presetId: "tpl-pub" },
          rbac: [
            { action: "update", resource: "api:packs/publish" },
            { action: "call", resource: "tool:memory_query" },
          ],
        },
      ],
      rbac: {
        userPreferences: [
          { action: "update", resource: "api:packs/*" },
          { action: "call", resource: "tool:memory_query" },
        ],
        teamGrants: [
          { action: "update", resource: "api:packs/publish" },
          { action: "call", resource: "tool:*" },
        ],
      },
    },
  };
}

test("routes: from-template compiles RBAC; authorize allow -> revoke -> deny with opposite decision records", async () => {
  const manifest = rbacManifest();
  dbModule.upsertInstalledPack({
    packId: "pack_rbac_route",
    name: manifest.fleet.name,
    version: "1.0.0",
    manifest,
    report: { agents: [{ id: "tpl-pub", status: "installed" }], skills: [] },
  });

  const app = express();
  app.use(express.json());
  createFleetRoutes(app, { authEnabled: false, cellUserEmail: "owner@test", fleetTargetResolver: ALIVE });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (method, p, body) =>
    fetch(`${base}${p}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

  try {
    const created = await call("POST", "/api/fleets/from-template", { packId: "pack_rbac_route" });
    assert.equal(created.status, 201);
    assert.equal(created.body.ok, true);
    const fleetId = created.body.fleet.id;
    const member = fleetDb.listMembers(fleetId)[0];
    assert.ok(member.rbac, "compiled RBAC landed on member");
    assert.deepEqual(
      member.rbac.permissions.map((p) => `${p.action} ${p.resource}`).sort(),
      ["call tool:memory_query", "update api:packs/publish"],
    );

    const read = await call("GET", `/api/fleets/${fleetId}/members/${member.id}/rbac`);
    assert.equal(read.status, 200);
    assert.equal(read.body.rbac.permissions.length, 2);

    const allow = await call("POST", `/api/fleets/${fleetId}/members/${member.id}/rbac/authorize`, {
      action: "update",
      resource: "api:packs/publish",
    });
    assert.equal(allow.status, 200);
    assert.equal(allow.body.allowed, true);
    assert.equal(allow.body.verdict, "allow");

    const outOfScope = await call("POST", `/api/fleets/${fleetId}/members/${member.id}/rbac/authorize`, {
      action: "delete",
      resource: "api:packs/publish",
    });
    assert.equal(outOfScope.status, 403);
    assert.equal(outOfScope.body.error, "RBAC_DENIED");
    assert.equal(outOfScope.body.record.principalId, member.id);
    assert.equal(outOfScope.body.record.resource, "api:packs/publish");
    assert.ok(outOfScope.body.record.reason);

    const revoke = await call("DELETE", `/api/fleets/${fleetId}/members/${member.id}/rbac`, {
      action: "update",
      resource: "api:packs/publish",
    });
    assert.equal(revoke.status, 200);
    assert.equal(revoke.body.removed, 1);

    const deny = await call("POST", `/api/fleets/${fleetId}/members/${member.id}/rbac/authorize`, {
      action: "update",
      resource: "api:packs/publish",
    });
    assert.equal(deny.status, 403);
    assert.equal(deny.body.allowed, false);
    assert.equal(deny.body.verdict, "default-deny");

    const decisions = await call("GET", `/api/fleets/${fleetId}/members/${member.id}/rbac/decisions?limit=10`);
    assert.equal(decisions.status, 200);
    assert.equal(decisions.body.decisions.length, 3);
    assert.equal(decisions.body.decisions.some((d) => d.verdict === "allow"), true);
    assert.equal(decisions.body.decisions.some((d) => d.decision === false), true);
    assert.equal(decisions.body.decisions.some((d) => d.verdict === "default-deny"), true);
  } finally {
    server.close();
  }
});
test("routes: template conditions compile into member rbac; authorize uses args/context; revoke takes effect next call", async () => {
  const manifest = {
    agents: [{ id: "tpl-cond", name: "Conditional Publisher" }],
    mcpServers: [{ registryName: "erp", allowTools: ["erp.post_event"] }],
    fleet: {
      name: "条件 RBAC 路由队",
      members: [
        {
          ref: "publisher",
          title: "Publisher",
          target: { kind: "pack-preset", packId: "pack_rbac_cond_route", presetId: "tpl-cond" },
          rbac: [
            { action: "call", resource: "tool:erp.post_event", conditions: { field: "args.amount", op: "lte", value: 1000 } },
            { action: "update", resource: "api:packs/publish" },
          ],
        },
      ],
      rbac: {
        userPreferences: [
          { action: "call", resource: "tool:erp.*", conditions: { field: "args.amount", op: "lte", value: 1500 } },
          { action: "update", resource: "api:packs/*" },
        ],
        teamGrants: [
          { action: "call", resource: "tool:erp.post_event", conditions: { field: "env.tenant", op: "eq", value: "acme" } },
          { action: "update", resource: "api:packs/publish" },
        ],
      },
    },
  };
  dbModule.upsertInstalledPack({
    packId: "pack_rbac_cond_route",
    name: manifest.fleet.name,
    version: "1.0.0",
    manifest,
    report: { agents: [{ id: "tpl-cond", status: "installed" }], skills: [] },
  });

  const app = express();
  app.use(express.json());
  createFleetRoutes(app, { authEnabled: false, cellUserEmail: "owner@test", fleetTargetResolver: ALIVE });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (method, p, body) =>
    fetch(`${base}${p}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

  try {
    const created = await call("POST", "/api/fleets/from-template", { packId: "pack_rbac_cond_route" });
    assert.equal(created.status, 201);
    assert.equal(created.body.ok, true);
    const fleetId = created.body.fleet.id;
    const member = fleetDb.listMembers(fleetId)[0];
    const toolPerm = member?.rbac?.permissions?.find((p) => p.action === "call" && p.resource === "tool:erp.post_event");
    assert.ok(toolPerm, `成员 rbac 缺工具权限：${JSON.stringify(member?.rbac?.permissions)}`);
    const condJson = JSON.stringify(toolPerm.conditions ?? null);
    assert.ok(condJson.includes("args.amount") && condJson.includes("env.tenant"), `交集后条件丢失：${condJson}`);

    const authUrl = `/api/fleets/${fleetId}/members/${member.id}/rbac/authorize`;
    const authBody = (extra = {}) => ({ action: "call", resource: "tool:erp.post_event", ...extra });
    const allow = await call("POST", authUrl, authBody({ args: { amount: 500 }, context: { env: { tenant: "acme" } } }));
    assert.equal(allow.status, 200, `满足条件应 200，实得 ${allow.status} ${JSON.stringify(allow.body)}`);
    assert.equal(allow.body.allowed, true);
    assert.equal(allow.body.verdict, "allow");

    const over = await call("POST", authUrl, authBody({ args: { amount: 5000 }, context: { env: { tenant: "acme" } } }));
    assert.equal(over.status, 403);
    assert.equal(over.body.error, "RBAC_DENIED");
    assert.equal(over.body.verdict, "default-deny");

    const wrongTenant = await call("POST", authUrl, authBody({ args: { amount: 500 }, context: { env: { tenant: "other" } } }));
    assert.equal(wrongTenant.status, 403);
    assert.equal(wrongTenant.body.verdict, "default-deny");

    const noContext = await call("POST", authUrl, authBody());
    assert.equal(noContext.status, 403);
    assert.equal(noContext.body.verdict, "default-deny");

    const revoke = await call("DELETE", `/api/fleets/${fleetId}/members/${member.id}/rbac`, {
      action: "call",
      resource: "tool:erp.post_event",
    });
    assert.equal(revoke.status, 200);
    assert.ok(revoke.body.removed >= 1);

    const afterRevoke = await call("POST", authUrl, authBody({ args: { amount: 500 }, context: { env: { tenant: "acme" } } }));
    assert.equal(afterRevoke.status, 403, "撤销后下一请求即拒");
    assert.equal(afterRevoke.body.verdict, "default-deny");

    const decisions = await call("GET", `/api/fleets/${fleetId}/members/${member.id}/rbac/decisions?limit=50`);
    assert.equal(decisions.status, 200);
    assert.ok(decisions.body.decisions.some((d) => d.verdict === "allow"));
    assert.ok(decisions.body.decisions.some((d) => d.verdict === "default-deny"));
  } finally {
    server.close();
  }
});
