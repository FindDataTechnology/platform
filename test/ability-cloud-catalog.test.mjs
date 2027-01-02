// 云端能力目录：本机先"看见"哪些能力云端真能承担，再决定调不调。
// Run: node --test test/ability-cloud-catalog.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";

import { buildCloudCatalog, ABILITY_CLOUD_CATALOG_SCHEMA } from "../lib/ability-cloud-catalog.js";
import { registerAbilityCloudAccessRoutes } from "../facet/ability-cloud-access-routes.js";
import { createMemoryCloudAccessStore } from "../lib/ability-cloud-access-store.js";
import { createAbilityCloudClient } from "../lib/ability-cloud-client.js";

const NOW = 1_790_000_000_000;

const deviceService = {
  schema: "ability-service/1",
  resourceProfile: "device",
  endpoint: { name: "device-farm", transport: "http", authRef: "svc.device-farm" },
  auth: "device-identity",
  tools: [{ name: "tap", quota: { rpm: 60 } }, { name: "screenshot" }],
  residency: { mode: "on-demand", warm: "warm", idleReleaseSec: 120 },
  dataBoundary: { residency: "tenant", exportMode: "results-only" },
  metering: ["call", "duration"],
  degrade: { mode: "degraded", degradedTools: ["screenshot"] },
};

const row = (over) => ({
  abilityId: "phone-farm",
  version: "1.2.0",
  digest: "sha256:phone1",
  manifest: { name: "手机农场", hostProfile: { residency: "service" }, service: deviceService },
  ...over,
});

test("目录只收云端真能承担的：有驻留档 + 服务面自洽；跳过的带原因，不静默丢", () => {
  const out = buildCloudCatalog({
    abilities: [
      row(),
      row({ abilityId: "legal-research", version: "1.0.0", digest: "sha256:legal", manifest: { hostProfile: { residency: "on-demand" } } }),
      row({ abilityId: "no-profile", version: "1.0.0", manifest: {} }),
      row({ abilityId: "bad-service", version: "1.0.0", manifest: { hostProfile: { residency: "service" }, service: { ...deviceService, tools: [{ name: "shell" }] } } }),
      { abilityId: "", version: "1.0.0", manifest: {} },
    ],
    now: NOW,
    hostProfileId: "cheap-ts",
  });

  assert.equal(out.schema, ABILITY_CLOUD_CATALOG_SCHEMA);
  assert.deepEqual(out.abilities.map((a) => a.ability.id), ["legal-research", "phone-farm"]);
  assert.equal(out.count, 2);
  assert.equal(out.heavyCount, 1);
  assert.equal(out.hostProfileId, "cheap-ts");

  // 重件：服务面 device、驻留取服务面的 on-demand、要登录
  const heavy = out.abilities.find((a) => a.ability.id === "phone-farm");
  assert.equal(heavy.heavy, true);
  assert.equal(heavy.serviceFace, "device");
  assert.equal(heavy.residency, "on-demand");
  assert.equal(heavy.residencyDeclared, "service");
  assert.deepEqual(heavy.tools, ["screenshot", "tap"]);
  assert.equal(heavy.eval.loginRequired, true);

  // 普通能力：没有服务面，不当重件
  const light = out.abilities.find((a) => a.ability.id === "legal-research");
  assert.equal(light.heavy, false);
  assert.equal(light.serviceFace, null);

  const codes = out.skipped.map((s) => s.code).sort();
  assert.deepEqual(codes, ["ability_identity_missing", "ability_residency_undeclared", "ability_service_invalid"]);
  assert.match(out.skipped.find((s) => s.code === "ability_service_invalid").reason, /ABILITY_SERVICE_UNSAFE_TOOL/);
});

test("GET /cloud-access/catalog：未登录 401；登录后拿到目录；客户端 catalog() 直接可用", async () => {
  let loggedIn = false;
  const store = createMemoryCloudAccessStore({ now: () => NOW });
  const app = express();
  app.use(express.json());
  registerAbilityCloudAccessRoutes(app, {
    store,
    resolveUser: () => (loggedIn ? { email: "buyer@example.com" } : null),
    secret: "catalog-secret",
    now: () => NOW,
    listHosted: () => [row()],
    hostProfileId: "cheap-ts",
  });

  const server = createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const anon = createAbilityCloudClient({ baseUrl, bearer: null });
    const denied = await anon.catalog().catch((e) => e);
    assert.equal(denied.code, "ability_login_required");

    loggedIn = true;
    const client = createAbilityCloudClient({ baseUrl, bearer: "app-token" });
    const out = await client.catalog();
    assert.equal(out.ok, true);
    assert.equal(out.catalog.count, 1);
    assert.equal(out.catalog.abilities[0].ability.id, "phone-farm");
    assert.equal(out.catalog.abilities[0].serviceFace, "device");
  } finally {
    await new Promise((r) => server.close(r));
  }
});
