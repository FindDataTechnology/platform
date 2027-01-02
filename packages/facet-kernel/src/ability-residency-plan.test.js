import test from "node:test";
import assert from "node:assert/strict";
import { planAbilityResidency, ABILITY_RESIDENCY_PLAN_SCHEMA } from "./ability-residency-plan.js";

const catalog = {
  abilities: [
    {
      ability: { id: "phone-farm", version: "1.2.0", digest: "sha256:p" },
      residency: "on-demand",
      serviceFace: "device",
      heavy: true,
      eval: { loginRequired: true, anonymousAllowed: false },
    },
    {
      ability: { id: "legal-research", version: "1.0.0", digest: "sha256:l" },
      residency: "on-demand",
      serviceFace: null,
      heavy: false,
      eval: { loginRequired: true, anonymousAllowed: false },
    },
    {
      ability: { id: "public-weather", version: "2.0.0", digest: "sha256:w" },
      residency: "resident",
      serviceFace: null,
      heavy: false,
      eval: { loginRequired: false, anonymousAllowed: true },
    },
  ],
};

test("同一个挂载声明：本地装得下的走本地，本地没有的走云端，两边都没有的 blocked", () => {
  const out = planAbilityResidency({
    bindings: [{ id: "legal-research", range: "^1.0.0" }, "phone-farm", { id: "mystery-kit" }],
    local: ["legal-research"],
    catalog,
    grants: [{ abilityId: "phone-farm", tools: ["screenshot", "tap"] }],
  });

  assert.equal(out.schema, ABILITY_RESIDENCY_PLAN_SCHEMA);
  assert.deepEqual(out.counts, { local: 1, cloud: 1, blocked: 1 });
  assert.equal(out.summary, "本地 1 · 云端 1 · 不通 1");

  const byId = Object.fromEntries(out.plan.map((p) => [p.ability.id, p]));
  assert.equal(byId["legal-research"].mode, "local");
  assert.equal(byId["legal-research"].ability.range, "^1.0.0");

  assert.equal(byId["phone-farm"].mode, "cloud");
  assert.equal(byId["phone-farm"].requires, "login");
  assert.equal(byId["phone-farm"].reason, "cloud-heavy-service-face");
  assert.deepEqual(byId["phone-farm"].tools, ["screenshot", "tap"]);
  assert.equal(byId["phone-farm"].cloud.serviceFace, "device");
  assert.equal(byId["phone-farm"].cloud.heavy, true);

  assert.equal(byId["mystery-kit"].mode, "blocked");
  assert.equal(byId["mystery-kit"].code, "ability_not_available");
});

test("云端有但没授权 ≠ 可用：标 blocked + ability_not_granted，并说明还需不需要登录", () => {
  const out = planAbilityResidency({
    bindings: ["phone-farm", "public-weather"],
    catalog,
    grants: [],
  });

  const byId = Object.fromEntries(out.plan.map((p) => [p.ability.id, p]));
  assert.equal(byId["phone-farm"].mode, "blocked");
  assert.equal(byId["phone-farm"].code, "ability_not_granted");
  assert.equal(byId["phone-farm"].requires, "login");
  assert.equal(byId["public-weather"].requires, null, "匿名可用的能力不该被要登录");
  assert.equal(byId["public-weather"].code, "ability_not_granted");
  assert.deepEqual(out.counts, { local: 0, cloud: 0, blocked: 2 });
});

test("匿名可用的云端能力：授权后直接 cloud，requires=null（本地不用登录也能用）", () => {
  const out = planAbilityResidency({
    bindings: ["public-weather"],
    catalog,
    grants: [{ abilityId: "public-weather", tools: [] }],
  });
  assert.equal(out.plan[0].mode, "cloud");
  assert.equal(out.plan[0].requires, null);
  assert.equal(out.plan[0].reason, "cloud-hosted");
  assert.equal(out.plan[0].tools.length, 0);
});

test("空绑定 / 空目录不抛错，给出空计划", () => {
  const out = planAbilityResidency({});
  assert.deepEqual(out.counts, { local: 0, cloud: 0, blocked: 0 });
  assert.equal(out.plan.length, 0);
});
