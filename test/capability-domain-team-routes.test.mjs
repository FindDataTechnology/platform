// HTTP + real-disk persistence acceptance for yizuo-cluster · us-yzc-compose-team
// (capability-domain teams):
//   A1: POST compose → members bind role+domain → POST start → on_duty，sqlite 落盘跨重开可见
//   A2: 某成员引用的能力域不可用 → POST start 409 member_config_missing（点名成员/角色/能力域），
//       团队仍为 stopped、duty=null（不启动残缺团队）；域恢复后再次 start 进入 on_duty。
//
// Run: node --test test/capability-domain-team-routes.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";

import { createCapabilityDomainTeamDatabase } from "../server/routes/capability-domain-teams-db.js";
import {
  createCapabilityDomainTeamRoutes,
  loadCapabilityDomainCatalog,
} from "../server/routes/capability-domain-teams.js";
import { MEMBER_CONFIG_MISSING } from "../lib/capability-domain-team.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REAL_CATALOG = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, "site-plaza/capability-domains.json"), "utf8"),
);

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "capability-domain-team-routes-"));
test.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

function buildApp({ store, catalog, now, idFactory, authEnabled = false, cellUserEmail = "owner@test" }) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const who = req.headers["x-test-user"];
    if (who) req.user = { email: String(who), groups: [] };
    next();
  });
  createCapabilityDomainTeamRoutes(
    app,
    { authEnabled, cellUserEmail },
    { store, loadCatalog: () => catalog, now, idFactory },
  );
  return app;
}

async function withServer(app, fn) {
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (method, p, body, headers = {}) =>
    fetch(`${base}${p}`, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  try {
    return await fn(call);
  } finally {
    server.close();
  }
}

test("default catalog loader reads the shipped site-plaza/capability-domains.json", () => {
  const catalog = loadCapabilityDomainCatalog({ env: {} });
  assert.ok(catalog);
  assert.equal(catalog.file, path.join(REPO_ROOT, "site-plaza/capability-domains.json"));
  assert.equal(catalog.domains.length, 13);
  assert.equal(catalog.bySlug.get("yizuo-cluster").available, true);
});

test("A1: compose capability domains by role then start into on-duty (persisted across reopen)", async () => {
  const dbFile = path.join(tmpRoot, "a1-teams.db");
  const store = createCapabilityDomainTeamDatabase({ file: dbFile });
  let idSeq = 0;
  const nowMs = Date.parse("2026-12-27T10:00:00Z");
  const app = buildApp({
    store,
    catalog: REAL_CATALOG,
    now: () => nowMs,
    idFactory: () => `cdt_a1_${++idSeq}`,
  });
  try {
    await withServer(app, async (call) => {
      const domains = await call("GET", "/api/capability-domain-teams/domains");
      assert.equal(domains.status, 200);
      assert.equal(domains.body.ok, true);
      const slugs = domains.body.domains.map((d) => d.slug);
      for (const need of ["data-intelligence", "artifact-studio", "yongyi-memory"]) assert.ok(slugs.includes(need));

      const created = await call("POST", "/api/capability-domain-teams", {
        name: "运行值守队",
        members: [
          { id: "m-collect", role: "数据采编", domain: "data-intelligence" },
          { id: "m-memory", role: "记忆官", domain: "yongyi-memory" },
          { id: "m-artifact", role: "看板制作", domain: "artifact-studio" },
        ],
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.equal(created.body.ok, true);
      assert.deepEqual(created.body.warnings, []);
      const team = created.body.team;
      assert.equal(team.id, "cdt_a1_1");
      assert.equal(team.status, "stopped");
      assert.equal(team.duty, null);
      assert.equal(team.members.length, 3);
      for (const m of team.members) {
        assert.ok(m.role);
        assert.ok(m.domain);
        assert.equal(m.domainAvailable, true);
        assert.ok(m.domainLabel);
      }
      assert.equal(team.canStart, true);

      const started = await call("POST", `/api/capability-domain-teams/${team.id}/start`);
      assert.equal(started.status, 200, JSON.stringify(started.body));
      assert.equal(started.body.ok, true);
      assert.equal(started.body.team.status, "on_duty");
      assert.equal(started.body.team.duty.startedAt, "2026-12-27T10:00:00.000Z");
      assert.deepEqual(started.body.team.duty.memberIds, ["m-collect", "m-memory", "m-artifact"]);

      const list = await call("GET", "/api/capability-domain-teams");
      assert.equal(list.status, 200);
      assert.equal(list.body.teams.length, 1);
      assert.equal(list.body.teams[0].status, "on_duty");
    });
  } finally {
    store.close();
  }

  // reopen the same sqlite file: the composed bindings + on_duty state are durable
  const reopened = createCapabilityDomainTeamDatabase({ file: dbFile });
  try {
    const app2 = buildApp({
      store: reopened,
      catalog: REAL_CATALOG,
      now: () => nowMs + 60_000,
      idFactory: () => "unused",
    });
    await withServer(app2, async (call) => {
      const read = await call("GET", "/api/capability-domain-teams/cdt_a1_1");
      assert.equal(read.status, 200);
      assert.equal(read.body.team.status, "on_duty");
      assert.equal(read.body.team.duty.startedAt, "2026-12-27T10:00:00.000Z");
      assert.deepEqual(
        read.body.team.members.map((m) => [m.id, m.role, m.domain]),
        [
          ["m-collect", "数据采编", "data-intelligence"],
          ["m-memory", "记忆官", "yongyi-memory"],
          ["m-artifact", "看板制作", "artifact-studio"],
        ],
      );
    });
  } finally {
    reopened.close();
  }
});

test("A2: start refuses member_config_missing when a member's capability domain is unavailable", async () => {
  const dbFile = path.join(tmpRoot, "a2-teams.db");
  const store = createCapabilityDomainTeamDatabase({ file: dbFile });
  let catalog = JSON.parse(JSON.stringify(REAL_CATALOG));
  let idSeq = 0;
  const nowMs = Date.parse("2026-12-27T11:00:00Z");
  // Getter-backed catalog so the test can flip availability mid-flight.
  const appDynamic = express();
  appDynamic.use(express.json());
  createCapabilityDomainTeamRoutes(
    appDynamic,
    { authEnabled: false, cellUserEmail: "owner@test" },
    {
      store,
      loadCatalog: () => catalog,
      now: () => nowMs,
      idFactory: () => `cdt_a2_${++idSeq}`,
    },
  );
  try {
    await withServer(appDynamic, async (call) => {
      const created = await call("POST", "/api/capability-domain-teams", {
        name: "残缺队",
        members: [
          { id: "m-collect", role: "数据采编", domain: "data-intelligence" },
          { id: "m-ghost", role: "审校", domain: "ghost-domain" },
        ],
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.equal(created.body.team.status, "stopped");
      assert.equal(created.body.team.canStart, false);
      assert.equal(created.body.warnings.length, 1);
      assert.equal(created.body.warnings[0].code, MEMBER_CONFIG_MISSING);
      assert.equal(created.body.warnings[0].memberId, "m-ghost");
      const teamId = created.body.team.id;

      const refused = await call("POST", `/api/capability-domain-teams/${teamId}/start`);
      assert.equal(refused.status, 409, JSON.stringify(refused.body));
      assert.equal(refused.body.ok, false);
      assert.equal(refused.body.code, MEMBER_CONFIG_MISSING);
      assert.equal(refused.body.missingMembers.length, 1);
      assert.deepEqual(
        {
          id: refused.body.missingMembers[0].id,
          role: refused.body.missingMembers[0].role,
          domain: refused.body.missingMembers[0].domain,
        },
        { id: "m-ghost", role: "审校", domain: "ghost-domain" },
      );
      assert.match(refused.body.error, /m-ghost/);
      assert.match(refused.body.error, /审校/);
      assert.match(refused.body.error, /ghost-domain/);
      assert.equal(refused.body.team.status, "stopped");
      assert.equal(refused.body.team.duty, null);

      // nothing was persisted as started — still stopped on read
      const stillStopped = await call("GET", `/api/capability-domain-teams/${teamId}`);
      assert.equal(stillStopped.status, 200);
      assert.equal(stillStopped.body.team.status, "stopped");
      assert.equal(stillStopped.body.team.duty, null);
      assert.equal(stillStopped.body.team.canStart, false);

      // make the referenced domain available: start now succeeds into on_duty
      catalog = {
        ...REAL_CATALOG,
        domains: [
          ...REAL_CATALOG.domains,
          { slug: "ghost-domain", labels: { "zh-CN": "恢复域" }, entry: { kind: "internal" } },
        ],
      };
      const started = await call("POST", `/api/capability-domain-teams/${teamId}/start`);
      assert.equal(started.status, 200, JSON.stringify(started.body));
      assert.equal(started.body.ok, true);
      assert.equal(started.body.team.status, "on_duty");
      assert.equal(started.body.team.duty.startedAt, "2026-12-27T11:00:00.000Z");
    });

    // invalid composition is rejected structurally with 400
    await withServer(appDynamic, async (call) => {
      const bad = await call("POST", "/api/capability-domain-teams", {
        name: "坏队",
        members: [{ role: "甲", domain: "" }],
      });
      assert.equal(bad.status, 400);
      assert.equal(bad.body.ok, false);
      assert.ok(bad.body.issues.some((i) => i.code === "missing_domain"));
    });
  } finally {
    store.close();
  }
});

test("auth + ownership: anonymous 401, foreign team answers 404 (no id probe)", async () => {
  const dbFile = path.join(tmpRoot, "auth-teams.db");
  const store = createCapabilityDomainTeamDatabase({ file: dbFile });
  try {
    let idSeq = 0;
    const app = buildApp({
      store,
      catalog: REAL_CATALOG,
      now: () => Date.parse("2026-12-27T12:00:00Z"),
      idFactory: () => `cdt_auth_${++idSeq}`,
      authEnabled: true,
      cellUserEmail: "owner@test",
    });
    await withServer(app, async (call) => {
      const anon = await call("GET", "/api/capability-domain-teams");
      assert.equal(anon.status, 401);

      const created = await call(
        "POST",
        "/api/capability-domain-teams",
        { name: "my team", members: [{ role: "甲", domain: "data-intelligence" }] },
        { "x-test-user": "alice@test" },
      );
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const id = created.body.team.id;

      const foreign = await call("GET", `/api/capability-domain-teams/${id}`, undefined, { "x-test-user": "bob@test" });
      assert.equal(foreign.status, 404);
      const foreignStart = await call("POST", `/api/capability-domain-teams/${id}/start`, undefined, {
        "x-test-user": "bob@test",
      });
      assert.equal(foreignStart.status, 404);

      const mine = await call("GET", `/api/capability-domain-teams/${id}`, undefined, { "x-test-user": "alice@test" });
      assert.equal(mine.status, 200);
      assert.equal(mine.body.team.id, id);
    });
  } finally {
    store.close();
  }
});