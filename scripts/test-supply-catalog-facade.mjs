// ── Facade species absorbs AgentCards (unify-supply-spine-lineage 5.1/5.2) ───
//
//   node --test scripts/test-supply-catalog-facade.mjs
//
// 钉住三条：
//   1. 每个 facade 行都有 `runnable`（installable|reachable）与 `deployment.state`；
//   2. 「只注册未部署」的 AgentCard 出现在目录里（state=undeployed），
//      而不是因为「没有 serving 记录」被丢掉——那会把「有什么」和「跑什么」
//      变成同一个集合，正是本物种存在的理由；
//   3. 同一 agent 不得出现两条（部署面优先），否则 facade 计数会与任何拿
//      服务面做对账的闸不一致。
//
// 装配的是 server 实际用的纯函数（facet/supply-catalog.js），不是复制品。
import { test } from "node:test";
import assert from "node:assert/strict";

import { projectFacadeEntries, UNDEPLOYED, zhFallbackAnnotation } from "../facet/supply-catalog.js";

const served = [
  { slug: "live-one", name: "Live One", description: "serving", status: "idle" },
  { slug: "live-two", name: "Live Two", description: "serving", status: "serving" },
];

test("every facade row carries runnable and deployment.state", () => {
  const { facades } = projectFacadeEntries(served, { asOf: "2026-11-21" });
  assert.equal(facades.length, 2);
  for (const f of facades) {
    assert.ok(["installable", "reachable"].includes(f.runnable), `${f.id} runnable`);
    assert.ok(f.deployment && typeof f.deployment.state === "string", `${f.id} deployment.state`);
  }
});

test("a registered-but-undeployed agent appears as an undeployed facade", () => {
  // registry-bridge sets deploymentState="undeployed" only for no-url agents;
  // a card carrying it must render undeployed (task 1.2 negative case).
  const { facades } = projectFacadeEntries([], {
    registrations: [{ slug: "card-only", name: "Card Only", description: "registered", deploymentState: "undeployed" }],
    asOf: "2026-11-21",
  });
  assert.equal(facades.length, 1);
  const f = facades[0];
  assert.equal(f.id, "card-only");
  assert.equal(f.runnable, "reachable");
  assert.equal(f.deployment.state, UNDEPLOYED);
  assert.equal(f.deployment.provenance, "registry-agentcard");
});

test("an AgentCard whose slug is in the deployment ledger is not reported undeployed", () => {
  // 2026-12-04 live defect: 5 of 32 facade rows said deployment.state
  // "undeployed" while packs.db.pack_deployments held their slug — the fallback
  // loop never consulted the ledger. A ledger hit must render unknown (the
  // ledger carries no live state) and keep its bookkeeping, never "undeployed".
  const bySlug = new Map([
    ["packs-4fhjskpibrr2d0_9bxacqq-wx-alpha", { packId: "packs-4FHjSKpibRr2d0_9BXaCqQ", agentId: "wx-alpha", deployedAt: 1730000000000 }],
  ]);
  const { facades } = projectFacadeEntries([], {
    bySlug,
    registrations: [{ slug: "packs-4FHjSKpibRr2d0_9BXaCqQ-wx-alpha", name: "Alpha" }],
    asOf: "2026-12-04",
  });
  assert.equal(facades.length, 1);
  const f = facades[0];
  assert.notEqual(f.deployment.state, UNDEPLOYED, "ledger has a row: must not claim never-deployed");
  assert.equal(f.deployment.state, "unknown", "ledger reports no live state, so unknown");
  assert.match(f.deployment.provenance, /ledger/, "provenance must name the deployment ledger");
  assert.equal(f.deployment.packId, "packs-4FHjSKpibRr2d0_9BXaCqQ");
  assert.equal(f.deployment.agentId, "wx-alpha");
  assert.equal(f.deployment.deployedAt, 1730000000000);
});

test("case-mixed AgentCards hit the same ledger row and produce one facade", () => {
  const bySlug = new Map([
    ["packs-abc-wx-alpha", { packId: "packs-ABC", agentId: "wx-alpha", deployedAt: 7 }],
  ]);
  const { facades } = projectFacadeEntries([], {
    bySlug,
    registrations: [
      { slug: "packs-ABC-wx-alpha", name: "Alpha" },
      { slug: "packs-abc-wx-alpha", name: "Alpha dup" },
    ],
    asOf: "2026-12-04",
  });
  assert.equal(facades.length, 1, "one agent, one row");
  assert.notEqual(facades[0].deployment.state, UNDEPLOYED);
  assert.equal(facades[0].deployment.packId, "packs-ABC");
});

test("status_as_of passes through verbatim when the serving plane reports it", () => {
  const { facades } = projectFacadeEntries(
    [{ slug: "live-one", name: "Live One", description: "d", status: "idle", status_as_of: "2026-12-04T01:02:03.000Z" }],
    { asOf: "2026-11-21" },
  );
  assert.equal(facades[0].status_as_of, "2026-12-04T01:02:03.000Z", "reported value passes through byte-for-byte");
});

test("status_as_of is absent when the serving plane does not report it", () => {
  const { facades } = projectFacadeEntries([{ slug: "live-one", name: "Live One", description: "d", status: "idle" }], { asOf: "x" });
  assert.equal("status_as_of" in facades[0], false, "absence is not filled with a fabricated instant");
});

test("a deployed agent is not also added from its AgentCard", () => {
  const { facades } = projectFacadeEntries(served, {
    registrations: [
      { slug: "live-one", name: "Duplicate name" },
      { slug: "card-only", name: "Card Only" },
    ],
    asOf: "2026-11-21",
  });
  const ids = facades.map((f) => f.id);
  assert.equal(ids.filter((i) => i === "live-one").length, 1, "one row per agent");
  assert.equal(facades.find((f) => f.id === "live-one").name, "Live One", "serving plane wins");
  assert.equal(facades.length, 3);
});

test("a serving status is not overwritten by the undeployed default", () => {
  const { facades } = projectFacadeEntries(served, { asOf: "2026-11-21" });
  const one = facades.find((f) => f.id === "live-one");
  assert.equal(one.deployment.state, "idle", "the serving plane's reported status is authoritative");
  assert.notEqual(one.deployment.state, UNDEPLOYED);
});

test("the species enumeration is append-only and versioned", async () => {
  const mod = await import("../facet/supply-catalog.js");
  // v4 (platform-blueprint-catalog): the three blueprint species are APPENDED;
  // the earlier seven keep their order and meaning.
  assert.deepEqual(mod.SUPPLY_SPECIES, ["pack", "skill", "mcp", "facade", "data-anchor", "bench-asset", "plugin", "component", "domain", "capability"]);
  assert.equal(mod.SUPPLY_SPECIES_VERSION, 4);
});

test("the fallback annotation never yields an empty whenToUse", () => {
  // The plaza export's G2 gate requires every material to carry one. Returning
  // null here fails the whole export (2026-11-21: 27 facades, surfaces frozen).
  const a = zhFallbackAnnotation({ name: "N", summary: "第一句。第二句。", source: "s", updatedAt: "d" });
  assert.equal(a.whenToUse, "第一句");
  const b = zhFallbackAnnotation({ name: "OnlyName", summary: "", source: "s", updatedAt: "d" });
  assert.equal(b.whenToUse, "OnlyName");
  const c = zhFallbackAnnotation({ name: "N", summary: "s", whenToUse: "  ", source: "s", updatedAt: "d" });
  assert.ok(c.whenToUse.trim().length > 0, "whitespace-only is not a value");
});

test("buildCatalog keeps the facade's two fields (whitelist regression)", async () => {
  // buildCatalog rebuilds every entry from a destructuring whitelist; a key not
  // in it is dropped SILENTLY. 2026-11-21: annotateFacade produced runnable and
  // deployment, the API served them, and catalog.json had neither — three
  // rounds of debugging to find this one line.
  const { buildCatalog } = await import("../scripts/plaza-export.mjs");
  const cat = buildCatalog([
    {
      id: "f1", slug: "facade-f1", category: "facade", tags: [],
      canonical: { brief: "b" }, human: { zh: { name: "n", summary: "s" } },
      whenToUse: "w", badges: {}, provenance: { source: "s", updatedAt: "d" },
      runnable: "reachable", deployment: { state: "serving" },
    },
  ]);
  const e = cat.materials[0];
  assert.equal(e.runnable, "reachable");
  assert.equal(e.deployment.state, "serving");
});
