// fix-fleet-promotion-forks-running-state — the promotion draft forks the
// RUNNING instance (member rows + orchestration), never the installed pack's
// template manifest. Red-then-green: written before the endpoint stopped
// reading getInstalledPack(...).manifest.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { createFleetDatabase, setFleetDatabase } from "../server/routes/fleets-db.js";
import { createFleetRoutes } from "../server/routes/fleets.js";
import { buildPromotionContent } from "../server/fleet-template.js";

const FLEET = {
  id: "f1",
  name: "Ops Team",
  ownerEmail: "owner@local",
  sourceTemplate: { packId: "pack-x", version: 3 },
  orchestration: { edges: [{ from: "m1", to: "m2" }] },
};
const MEMBERS = [
  {
    id: "m1",
    fleetId: "f1",
    title: "分析师",
    targetKind: "persona",
    targetId: "p1",
    model: "gpt-5",
    fallbackModel: "gpt-4",
    effort: "high",
    cadence: { cron: "0 9 * * *", tz: "Asia/Shanghai", promptTemplate: "跑晨报" },
    kpiSlots: [{ key: "cov", label: "覆盖" }],
    workbench: "auto",
    sortKey: 1,
  },
  {
    id: "m2",
    fleetId: "f1",
    title: "审校",
    targetKind: "persona",
    targetId: "p2",
    model: "claude-x",
    cadence: { cron: "0 18 * * *", tz: "Asia/Shanghai", promptTemplate: "复核" },
    kpiSlots: [],
    sortKey: 2,
  },
];
// A template manifest that WOULD leak `{{param}}` and stale config — the draft
// must ignore its fleet/agents segments entirely.
const TEMPLATE = {
  description: "模板",
  fleet: { name: "{{team}}", members: [{ ref: "m1", title: "{{role}}", cadence: { promptTemplate: "{{goal}}" } }] },
  agents: [{ id: "m1", name: "{{role}}", persona: "{{goal}}", model: "template-model" }],
  skills: [{ name: "plain-skill", content: "no placeholders here" }],
  mcpServers: [{ id: "mcp-a" }],
};

test("草稿取运行态：模型的调优/节奏/KPI 槽保留，模板 {{param}} 不泄漏", () => {
  const content = buildPromotionContent({
    fleet: FLEET,
    members: MEMBERS,
    installedManifest: TEMPLATE,
    installedVersion: 3,
    promotedBy: "owner@local",
  });
  // Running tuning wins over the template.
  assert.equal(content.fleet.name, "Ops Team");
  assert.equal(content.agents[0].model, "gpt-5");
  assert.equal(content.agents[0].fallbackModel, "gpt-4");
  assert.equal(content.agents[0].effort, "high");
  assert.equal(content.agents[0].cadence.promptTemplate, "跑晨报");
  assert.deepEqual(content.agents[0].kpiSlots, [{ key: "cov", label: "覆盖" }]);
  assert.equal(content.agents[0].workbench, "auto");
  assert.equal(content.agents[1].model, "claude-x");
  // Orchestration travels.
  assert.deepEqual(content.fleet.orchestration, FLEET.orchestration);
  // No template placeholder survives anywhere in the draft.
  assert.equal(JSON.stringify(content).includes("{{"), false);
  // Mounted pack segments still ride along.
  assert.deepEqual(content.skills, TEMPLATE.skills);
  assert.deepEqual(content.mcpServers, TEMPLATE.mcpServers);
  // Provenance.
  const p = content._promotion;
  assert.equal(p.sourceFleetId, "f1");
  assert.equal(p.sourcePackId, "pack-x");
  assert.equal(p.sourcePackVersion, 3);
  assert.equal(p.promotedBy, "owner@local");
  assert.deepEqual(p.excluded, ["记忆", "会话历史"]);
  assert.ok(p.promotedAt);
});

function startFacet() {
  const app = express();
  app.use(express.json());
  const seen = [];
  app.post("/api/blueprints", (req, res) => {
    seen.push(req.body);
    res.json({ blueprint: { id: "bp1" } });
  });
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      resolve({
        seen,
        base: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-promote-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  db.createFleet(FLEET);
  for (const m of MEMBERS) db.createMember(m);
  setFleetDatabase(db);
  const app = express();
  app.use(express.json());
  createFleetRoutes(app, { cellUserEmail: "owner@local" });
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      resolve({
        db,
        post: (p, body) =>
          fetch(`http://127.0.0.1:${server.address().port}${p}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body ?? {}),
          }),
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

test("晋升端点：pack 已卸载（manifest 不可读）仍按运行态出草稿，无 {{param}}", async () => {
  const facet = await startFacet();
  const prevBase = process.env.FACET_BASE_URL;
  process.env.FACET_BASE_URL = facet.base;
  const h = await setup();
  try {
    const res = await h.post("/api/fleets/f1/promote", {});
    assert.equal(res.status, 200, "manifest unreadable must not block promotion");
    const posted = facet.seen[0];
    assert.ok(posted, "the draft was sent to Studio");
    const content = posted.content;
    assert.equal(content.agents[0].model, "gpt-5");
    assert.equal(content.agents[0].cadence.promptTemplate, "跑晨报");
    assert.equal(JSON.stringify(content).includes("{{"), false);
    assert.equal(content._promotion.sourceFleetId, "f1");
  } finally {
    await h.close();
    await facet.close();
    if (prevBase === undefined) delete process.env.FACET_BASE_URL;
    else process.env.FACET_BASE_URL = prevBase;
  }
});

test("五语 fleets.promote 键集一致且非空；基线不再豁免", () => {
  const locales = ["zh-CN", "en", "ja", "fr", "es"];
  const expected = ["action", "body", "forked", "noOrigin", "notConfigured", "notForked", "ok", "title"].sort();
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  for (const loc of locales) {
    const data = JSON.parse(fs.readFileSync(path.join(root, "web", "src", "locales", loc, "common.json"), "utf8"));
    const promote = data.fleets?.promote;
    assert.ok(promote && typeof promote === "object", `${loc}: fleets.promote missing`);
    assert.deepEqual(Object.keys(promote).sort(), expected, `${loc}: key set drift`);
    for (const [k, v] of Object.entries(promote)) {
      assert.equal(typeof v, "string", `${loc}.fleets.promote.${k} must be a string`);
      assert.ok(v.trim().length > 0, `${loc}.fleets.promote.${k} must not be empty`);
    }
    assert.ok(promote.title.includes("{{name}}"), `${loc}: title must interpolate {{name}}`);
  }
  const baseline = fs.readFileSync(path.join(root, "scripts", "locale-coverage-baseline.txt"), "utf8");
  assert.equal(/^fleets\.promote\./m.test(baseline), false, "baseline must no longer exempt fleets.promote.*");
});
