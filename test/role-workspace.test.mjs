// Role-assembled workspace (product-blueprints/yizuo.yaml
// us-yz-role-assembled-workspace). The two acceptance scenarios:
//
//   A1 — given a role definition (the legal recipe), opening a workspace with
//        that role provisions its pack, default expert and first screen
//        (layout preset + landing) in one first-run pass, and the resolved
//        layout chain actually opens on that first screen.
//
//   A2 — a role with no published pack (no recipe, or a recipe whose pack the
//        deployment's market resolves to nothing) is refused with an explicit
//        `role_config_missing` answer and NO side effects: no role write, no
//        pack install, no expert switch, no stage advance — never a
//        half-assembled empty workspace.
//
// Real express loopback + the real onboarding route + real layout resolution;
// only the DB rows and the market/install/expert seams are fakes.
//
// Run: node --test test/role-workspace.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { registerOnboardingRoutes } from "../server/routes/onboarding.js";
import { buildPlan, readIntent, roleWorkspaceReadiness } from "../server/onboarding.js";
import { resolveForUser } from "../server/layout.js";
import { resolveAssignment } from "../server/roles.js";

const LEGAL_REF = "识律 · 合同审查套件";

function fakeDb({ installed = [] } = {}) {
  const deployment = new Map();
  const prefs = new Map();
  let packs = [...installed];
  return {
    isDbReady: () => true,
    getDeploymentConfig: (k) => deployment.get(k) ?? null,
    setDeploymentConfig: (k, v) => deployment.set(k, String(v)),
    getPreference: (k) => prefs.get(k) ?? null,
    setPreference: (k, v) => prefs.set(k, String(v)),
    listInstalledPacks: () => packs.map((packId) => ({ packId })),
    _install: (packId) => {
      if (!packs.includes(packId)) packs.push(packId);
    },
    _prefs: prefs,
    _deployment: deployment,
  };
}

function legalMarket() {
  return {
    findByName: (name) => (name === LEGAL_REF ? [{ id: "PK1", name: LEGAL_REF }] : []),
    getLatest: (packId) =>
      packId === "PK1"
        ? {
            version: 3,
            manifest: { name: LEGAL_REF, version: 3, skills: [], agents: [{ id: "pack-contract-reviewer", name: "合同审查官" }] },
          }
        : null,
  };
}

function makeApp({
  db,
  localPackMarket = null,
  installs = [],
  switches = [],
  installFails = false,
  chatAgentIds = ["local", "pack-contract-reviewer"],
}) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { email: "a@b.c", groups: [] };
    next();
  });
  registerOnboardingRoutes({
    app,
    db,
    broadcast: () => {},
    authEnabled: true,
    localPackMarket,
    catalogChatAgentIds: () => new Set(chatAgentIds),
    switchAgentTo: async (id) => {
      switches.push(id);
      return true;
    },
    installPackHook: async ({ packId }) => {
      if (installFails) throw new Error("install failed");
      installs.push(packId);
      db._install(packId);
    },
  });
  return app;
}

async function withApp(app, fn) {
  const srv = http.createServer(app);
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    return await fn(async (path, { method = "GET", body } = {}) => {
      const r = await fetch(base + path, {
        method,
        headers: body === undefined ? {} : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: r.status, json: await r.json().catch(() => null) };
    });
  } finally {
    await new Promise((r) => srv.close(r));
  }
}

function withMarketplace(value, fn) {
  const prev = process.env.PACK_MARKETPLACE;
  if (value === undefined) delete process.env.PACK_MARKETPLACE;
  else process.env.PACK_MARKETPLACE = value;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (prev === undefined) delete process.env.PACK_MARKETPLACE;
      else process.env.PACK_MARKETPLACE = prev;
    });
}

test("roleWorkspaceReadiness: recipe missing, no pack, marketplace off, unresolved, usable", () => {
  assert.deepEqual(roleWorkspaceReadiness({ role: "screenplay", plan: null }), {
    ok: false,
    code: "role_config_missing",
    reason: "recipe_missing",
    missing: [],
  });
  assert.equal(
    roleWorkspaceReadiness({ role: "legal", plan: buildPlan({ role: "legal", marketplaceOff: true }), marketplaceOff: true }).reason,
    "marketplace_off",
  );
  const unresolved = buildPlan({ role: "legal" });
  const noPublished = roleWorkspaceReadiness({ role: "legal", plan: unresolved });
  assert.equal(noPublished.ok, false);
  assert.equal(noPublished.code, "role_config_missing");
  assert.equal(noPublished.reason, "no_published_pack");
  assert.deepEqual(noPublished.missing, [{ ref: LEGAL_REF, status: "unavailable" }]);

  const resolved = buildPlan({ role: "legal", resolved: { [LEGAL_REF]: { packId: "PK1", name: LEGAL_REF } } });
  assert.equal(resolved.landing, "/boards/lex", "plan carries the role's first screen landing");
  const ready = roleWorkspaceReadiness({ role: "legal", plan: resolved });
  assert.equal(ready.ok, true);
  assert.equal(ready.role, "legal");
  assert.equal(ready.usable.length, 1);

  const installed = buildPlan({
    role: "legal",
    installed: ["PK1"],
    resolved: { [LEGAL_REF]: { packId: "PK1", name: LEGAL_REF } },
  });
  assert.equal(roleWorkspaceReadiness({ role: "legal", plan: installed }).ok, true);
});

test("A1: opening a workspace with the legal role provisions pack, expert and first screen", async () => {
  await withMarketplace("1", async () => {
    const db = fakeDb();
    const installs = [];
    const switches = [];
    const app = makeApp({ db, localPackMarket: legalMarket(), installs, switches });
    await withApp(app, async (req) => {
      const res = await req("/api/onboarding/role-workspace", { method: "POST", body: { role: "legal" } });
      assert.equal(res.status, 200);
      assert.equal(res.json.ok, true);
      assert.equal(res.json.role, "legal");
      // 1) the role's pack was installed through the real market resolution
      assert.deepEqual(res.json.results, [{ packId: "PK1", name: LEGAL_REF, status: "installed", version: 3 }]);
      assert.deepEqual(installs, ["PK1"]);
      // 2) the role's default expert was selected
      assert.deepEqual(res.json.expert, { status: "selected", id: "pack-contract-reviewer" });
      assert.deepEqual(switches, ["pack-contract-reviewer"]);
      // 3) the role's first screen (layout preset + landing)
      assert.deepEqual(res.json.firstScreen, { layoutPreset: "simple", landing: "/boards/lex" });
      assert.equal(res.json.layoutPreset, "simple");
      assert.equal(res.json.landing, "/boards/lex");

      // The workspace is now on the provisioned surface with the role assigned.
      const intent = readIntent({ db, email: "a@b.c" });
      assert.equal(intent.stage, "provisioned");
      assert.equal(intent.roles[0], "legal");
      assert.equal(resolveAssignment({ user: { email: "a@b.c" }, db, env: {} }).primary, "legal");

      // "Opens on the work surface": the real layout chain resolves that landing.
      const { layout } = resolveForUser({
        db,
        env: { LINE_BOARDS_ENABLED: "1" },
        roles: { primary: "legal", secondary: [] },
        facts: {},
      });
      assert.equal(layout.landing, "/boards/lex");

      // Re-entry is idempotent: no duplicate install, same three deliverables.
      const again = await req("/api/onboarding/role-workspace", { method: "POST", body: { role: "legal" } });
      assert.equal(again.status, 200);
      assert.deepEqual(again.json.results, [{ packId: "PK1", name: LEGAL_REF, status: "already-installed" }]);
      assert.deepEqual(installs, ["PK1"]);
      assert.deepEqual(again.json.firstScreen, { layoutPreset: "simple", landing: "/boards/lex" });
    });
  });
});

test("A1: the questionnaire plan and provision report the same landing and first screen", async () => {
  await withMarketplace("1", async () => {
    const db = fakeDb();
    const app = makeApp({ db, localPackMarket: legalMarket() });
    await withApp(app, async (req) => {
      const answers = await req("/api/onboarding/answers", { method: "POST", body: { roles: ["legal"] } });
      assert.equal(answers.status, 200);
      assert.equal(answers.json.plan.landing, "/boards/lex");
      assert.deepEqual(answers.json.plan.packs, [{ ref: LEGAL_REF, packId: "PK1", name: LEGAL_REF, status: "install" }]);
      const provision = await req("/api/onboarding/provision", { method: "POST" });
      assert.equal(provision.status, 200);
      assert.deepEqual(provision.json.expert, { status: "selected", id: "pack-contract-reviewer" });
      assert.deepEqual(provision.json.firstScreen, { layoutPreset: "simple", landing: "/boards/lex" });
      assert.equal(provision.json.landing, "/boards/lex");
    });
  });
});

test("A1: an expert missing from the catalog is substituted by local and both ids are reported", async () => {
  await withMarketplace("1", async () => {
    const db = fakeDb();
    const switches = [];
    const app = makeApp({
      db,
      localPackMarket: legalMarket(),
      switches,
      chatAgentIds: ["local"],
    });
    await withApp(app, async (req) => {
      const res = await req("/api/onboarding/role-workspace", { method: "POST", body: { role: "legal" } });
      assert.equal(res.status, 200);
      assert.deepEqual(res.json.expert, {
        status: "substituted",
        requested: "pack-contract-reviewer",
        selected: "local",
        reason: "expert-not-in-catalog",
      });
      assert.deepEqual(switches, ["local"]);
      // The pack and first screen still landed; the substitution is reported, not hidden.
      assert.equal(res.json.results[0].status, "installed");
      assert.equal(res.json.firstScreen.landing, "/boards/lex");
    });
  });
});

test("A2: a role with no published pack reports role_config_missing and opens nothing", async () => {
  await withMarketplace("1", async () => {
    // Marketplace on but the legal pack is not published/resolvable for this viewer.
    const db = fakeDb();
    const installs = [];
    const switches = [];
    const app = makeApp({ db, localPackMarket: { findByName: () => [], getLatest: () => null }, installs, switches });
    await withApp(app, async (req) => {
      const res = await req("/api/onboarding/role-workspace", { method: "POST", body: { role: "legal" } });
      assert.equal(res.status, 422);
      assert.equal(res.json.ok, false);
      assert.equal(res.json.code, "role_config_missing");
      assert.equal(res.json.reason, "no_published_pack");
      assert.equal(res.json.role, "legal");
      assert.match(res.json.error, /角色配置缺失/);
      assert.deepEqual(res.json.missing, [{ ref: LEGAL_REF, status: "unavailable" }]);
    });
    // No side effects: nothing installed, no expert switched, no role/intent/stage.
    assert.deepEqual(installs, []);
    assert.deepEqual(switches, []);
    const intent = readIntent({ db, email: "a@b.c" });
    assert.deepEqual(intent.roles, []);
    assert.equal(intent.answeredAt, null);
    assert.equal(intent.stage, null);
    assert.equal(resolveAssignment({ user: { email: "a@b.c" }, db, env: {} }).primary, "standard");
  });
});

test("A2: a role without a recipe, a marketplace-off deployment and an unknown role all refuse cleanly", async () => {
  await withMarketplace("1", async () => {
    const db = fakeDb();
    const installs = [];
    const switches = [];
    const app = makeApp({ db, localPackMarket: legalMarket(), installs, switches });
    await withApp(app, async (req) => {
      const noRecipe = await req("/api/onboarding/role-workspace", { method: "POST", body: { role: "screenplay" } });
      assert.equal(noRecipe.status, 422);
      assert.equal(noRecipe.json.code, "role_config_missing");
      assert.equal(noRecipe.json.reason, "recipe_missing");

      delete process.env.PACK_MARKETPLACE;
      const off = await req("/api/onboarding/role-workspace", { method: "POST", body: { role: "legal" } });
      assert.equal(off.status, 422);
      assert.equal(off.json.code, "role_config_missing");
      assert.equal(off.json.reason, "marketplace_off");

      process.env.PACK_MARKETPLACE = "1";
      const bad = await req("/api/onboarding/role-workspace", { method: "POST", body: { role: "wizard" } });
      assert.equal(bad.status, 400);
      assert.equal(bad.json.code, "unknown_role");
    });
    assert.deepEqual(installs, []);
    assert.deepEqual(switches, []);
    assert.equal(readIntent({ db, email: "a@b.c" }).stage, null);
    assert.equal(readIntent({ db, email: "a@b.c" }).answeredAt, null);
  });
});

test("A2: a failing pack install refuses the workspace instead of opening it empty", async () => {
  await withMarketplace("1", async () => {
    const db = fakeDb();
    const switches = [];
    const app = makeApp({ db, localPackMarket: legalMarket(), switches, installFails: true });
    await withApp(app, async (req) => {
      const res = await req("/api/onboarding/role-workspace", { method: "POST", body: { role: "legal" } });
      assert.equal(res.status, 502);
      assert.equal(res.json.ok, false);
      assert.equal(res.json.code, "role_assembly_failed");
      assert.deepEqual(res.json.results, [
        { packId: "PK1", name: LEGAL_REF, status: "failed", error: "install failed" },
      ]);
    });
    assert.deepEqual(switches, [], "no expert switch after a failed assembly");
    const intent = readIntent({ db, email: "a@b.c" });
    assert.equal(intent.stage, null);
    assert.deepEqual(intent.roles, []);
    assert.equal(resolveAssignment({ user: { email: "a@b.c" }, db, env: {} }).primary, "standard");
  });
});