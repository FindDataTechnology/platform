// Solution-ops read model: pack-declared capabilities + upstream ops report +
// live public probes, exposed anonymously at GET /api/solutions/:id/ops.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";
import Database from "better-sqlite3";
import {
  buildSolutionOps,
  registerSolutionRoutes,
  resolvePublishedDashboardAsset,
} from "../facet/solution-routes.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-solution-ops-"));

// Local fake upstream ops + probe targets.
const upstreamServer = http.createServer((req, res) => {
  if (req.url === "/learn/api/ops") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      schema: "solution-ops/v1",
      generated_at: "2026-12-26T00:00:00Z",
      evaluation: { available: true, status: "pass", simulated: true, checks: [{ id: "c1", label: "check", ok: true }] },
      monitoring: { health: { graph_valid: true }, graph: { knowledge_points: 208 } },
      metrics: [{ id: "graph_valid", label: "图谱", value: "通过", status: "pass", threshold: "0", source: "test" }],
    }));
    return;
  }
  if (req.url === "/health") {
    res.writeHead(200); res.end("ok"); return;
  }
  if (req.url === "/mcp") {
    res.writeHead(401); res.end("unauthorized"); return;
  }
  res.writeHead(404); res.end("not found");
});
await new Promise((r) => upstreamServer.listen(0, "127.0.0.1", r));
const upBase = `http://127.0.0.1:${upstreamServer.address().port}`;

const packRows = [
  {
    packId: "pack-teacher",
    name: "启材 · 备课套件",
    version: 7,
    visibility: "public",
    manifest: {
      mcpServers: [{ registryName: "edu-catalog", allowTools: ["edu_search", "edu_overview"] }],
      toolkits: [
        {
          id: "lesson-kit",
          title: "备课教学套件",
          description: "检索、课标与学情",
          mcpServers: [{ registryName: "edu-catalog", allowTools: ["edu_search", "edu_overview"] }],
        },
      ],
      dashboards: [
        {
          id: "edu-ops",
          title: "启材教育方案看板",
          description: "看评估与监控",
          entry: "boards/edu-ops/index.html",
          assetsDir: "boards/edu-ops",
          height: 760,
          files: {
            "boards/edu-ops/index.html": "<!doctype html><h1>board</h1>",
            "boards/edu-ops/board.js": "console.log('board');",
          },
        },
      ],
    },
  },
  {
    packId: "pack-learner",
    name: "启材 · 学习伙伴",
    version: 2,
    visibility: "public",
    manifest: {
      toolkits: [],
      dashboards: [],
    },
  },
];

const ops = await buildSolutionOps({
  domainId: "education",
  packRows,
  config: {
    opsUrl: `${upBase}/learn/api/ops`,
    probes: [
      { id: "qicai", label: "启材首页", url: `${upBase}/health`, expectStatus: 200 },
      { id: "mcp", label: "MCP 端点", url: `${upBase}/mcp`, expectStatus: [401, 405] },
    ],
  },
  now: Date.parse("2026-12-26T01:00:00Z"),
});

assert.equal(ops.schema, "solution-ops/v1");
assert.equal(ops.available, true);
assert.equal(ops.toolkits.length, 1);
assert.equal(ops.toolkits[0].id, "lesson-kit");
assert.deepEqual(ops.toolkits[0].mcpServers[0].allowTools, ["edu_search", "edu_overview"]);
assert.equal(ops.dashboards.length, 1);
assert.equal(ops.dashboards[0].id, "edu-ops");
assert.equal(
  ops.dashboards[0].href,
  "/api/solutions/education/pack-dashboard/pack-teacher/edu-ops/"
);
assert.equal(ops.dashboards[0].title, "启材教育方案看板");
assert.equal(ops.evaluation.available, true);
assert.equal(ops.monitoring.graph.knowledge_points, 208);
assert.equal(ops.monitoring.status, "pass");
assert.ok(ops.monitoring.signals.length >= 1);
assert.match(ops.monitoring.source, /health-normalized/);
assert.equal(ops.probes.length, 2);
assert.equal(ops.probes[0].ok, true);
assert.equal(ops.probes[1].ok, true);
assert.equal(ops.metrics[0].id, "service_probes");
assert.equal(ops.metrics[0].value, "2/2 可达");
assert.equal(ops.metrics[0].status, "pass");
assert.equal(ops.upstream.ok, true);
console.log("ok 1 buildSolutionOps projects toolkits/dashboards + evaluation + metrics");

// Upstream down + probe mismatch: still returns honest unavailable readings.
const degraded = await buildSolutionOps({
  domainId: "education",
  packRows,
  config: {
    opsUrl: "http://127.0.0.1:1/unreachable",
    probes: [{ id: "down", label: "down", url: "http://127.0.0.1:1/x", expectStatus: 200, timeoutMs: 300 }],
  },
});
assert.equal(degraded.available, true);
assert.equal(degraded.evaluation.available, false);
assert.match(degraded.evaluation.reason, /fetch failed|ECONNREFUSED|abort/i);
assert.equal(degraded.probes[0].ok, false);
assert.equal(degraded.metrics[0].status, "fail");
assert.equal(degraded.upstream.ok, false);
console.log("ok 2 degraded upstream/probe never fakes green");

// Opt-in derived operability evaluation (no domain-owned ops upstream yet):
// facts FACET can observe (probes + declared capabilities) are reported as an
// explicitly labelled derived snapshot and checked for pass/fail.
const derived = await buildSolutionOps({
  domainId: "bench",
  packRows,
  config: {
    deriveEvaluation: true,
    probes: [
      { id: "entry", label: "入口", url: `${upBase}/health`, expectStatus: 200 },
      { id: "mcp", label: "MCP", url: `${upBase}/mcp`, expectStatus: [401, 405] },
    ],
  },
  now: Date.parse("2026-12-26T02:00:00Z"),
});
assert.equal(derived.evaluation.available, true);
assert.equal(derived.evaluation.source, "derived:operability");
assert.equal(derived.evaluation.status, "pass");
assert.equal(derived.evaluation.checks.length, 4);
assert.equal(derived.monitoring.available, true);
assert.equal(derived.monitoring.status, "pass");
assert.equal(derived.metrics.find((m) => m.id === "toolkits_total").value, 1);
assert.equal(derived.metrics.find((m) => m.id === "dashboards_total").value, 1);
assert.equal(derived.metrics.find((m) => m.id === "evaluation_checks_passed").value, "4/4");
assert.equal(derived.upstream.derived, true);
assert.equal(derived.upstream.ok, true);
console.log("ok 2b deriveEvaluation reports explicit operability checks + metrics");

const derivedFail = await buildSolutionOps({
  domainId: "empty",
  packRows: [],
  config: { deriveEvaluation: true },
});
assert.equal(derivedFail.evaluation.available, true);
assert.equal(derivedFail.evaluation.source, "derived:operability");
assert.equal(derivedFail.evaluation.status, "fail");
assert.equal(derivedFail.evaluation.checks.length, 3);
assert.equal(derivedFail.metrics.find((m) => m.id === "evaluation_checks_passed").value, "0/3");
console.log("ok 2c derived evaluation stays honest red when capabilities are missing");

const notDerived = await buildSolutionOps({
  domainId: "no-derive",
  packRows,
  config: { probes: [{ id: "entry", label: "入口", url: `${upBase}/health`, expectStatus: 200 }] },
});
assert.equal(notDerived.evaluation.available, false);
assert.equal(notDerived.evaluation.reason, "no_ops_url_configured");
assert.equal(notDerived.upstream, null);
console.log("ok 2d without deriveEvaluation the legacy unavailable reading is unchanged");

// Platform/infrastructure domains can opt into an explicit check subset so a
// guide-only pack without toolkits/dashboards is evaluated on what it actually
// promises (public surface + resolvable backup pack), never silently 4/4.
const scoped = await buildSolutionOps({
  domainId: "yizuo-platform",
  packRows: [packRows[1]],
  config: {
    deriveEvaluation: true,
    deriveChecks: ["public_surfaces", "backing_pack"],
    probes: [{ id: "entry", label: "入口", url: `${upBase}/health`, expectStatus: 200 }],
  },
});
assert.equal(scoped.evaluation.status, "pass");
assert.deepEqual(scoped.evaluation.checks.map((c) => c.id), ["public_surfaces", "backing_pack"]);
assert.deepEqual(scoped.evaluation.scope, ["public_surfaces", "backing_pack"]);
assert.equal(scoped.evaluation.summary.startsWith("2/2"), true);
assert.equal(scoped.metrics.find((m) => m.id === "evaluation_checks_passed").value, "2/2");
assert.equal(scoped.metrics.find((m) => m.id === "toolkits_total").status, "pass");
assert.match(scoped.metrics.find((m) => m.id === "toolkits_total").threshold, /不强制/);
console.log("ok 2e deriveChecks scopes checks honestly for platform infrastructure domains");

// Route arm: runtime-mounted DOMAINS_CATALOG_FILE + SOLUTION_OPS_FILE, public + CORS.
const catalogFile = path.join(tmp, "domains.json");
const opsFile = path.join(tmp, "solution-ops.json");
fs.writeFileSync(catalogFile, JSON.stringify({
  schema: "domains-site/v1",
  domains: [
    { id: "education", label: "教育", backing: { kind: "pack", packs: ["启材 · 备课套件"], packBindings: [] } },
    { id: "no-ops", label: "无配置", backing: { kind: "none" } },
  ],
}));
fs.writeFileSync(opsFile, JSON.stringify({
  schema: "solution-ops-config/v1",
  domains: {
    education: {
      opsUrl: `${upBase}/learn/api/ops`,
      probes: [{ id: "qicai", label: "启材首页", url: `${upBase}/health`, expectStatus: 200 }],
    },
  },
}));
process.env.DOMAINS_CATALOG_FILE = catalogFile;
process.env.SOLUTION_OPS_FILE = opsFile;

// Seed a tiny packs registry so the route arm reads pack-declared toolkits /
// dashboards from the same latest-published-pack lookup production uses.
const dataRoot = path.join(tmp, "data");
fs.mkdirSync(dataRoot, { recursive: true });
{
  const pdb = new Database(path.join(dataRoot, "packs.db"));
  pdb.exec("CREATE TABLE packs (id TEXT PRIMARY KEY, visibility TEXT, unlisted INTEGER DEFAULT 0)");
  pdb.exec("CREATE TABLE pack_versions (pack_id TEXT, version INTEGER, name TEXT, manifest TEXT, published_at INTEGER, PRIMARY KEY (pack_id, version))");
  pdb.prepare("INSERT INTO packs (id, visibility) VALUES (?, ?)").run("pack-teacher", "public");
  pdb.prepare("INSERT INTO pack_versions (pack_id, version, name, manifest, published_at) VALUES (?, ?, ?, ?, ?)")
    .run("pack-teacher", 7, "启材 · 备课套件", JSON.stringify(packRows[0].manifest), 1);
  pdb.close();
}

const app = express();
registerSolutionRoutes(app, { resolveUser: () => null, dataRoot, webDist: path.join(tmp, "dist") });
const routeServer = http.createServer(app);
await new Promise((r) => routeServer.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${routeServer.address().port}`;
{
  const res = await fetch(`${base}/api/solutions/education/ops`);
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.equal(body.available, true);
  assert.equal(body.evaluation.available, true);
  assert.equal(body.probes[0].ok, true);
  assert.equal(body.dashboards[0].href, "/api/solutions/education/pack-dashboard/pack-teacher/edu-ops/");
  console.log("ok 3 route serves public CORS ops payload from runtime config");
}
{
  const page = await fetch(`${base}/api/solutions/education/pack-dashboard/pack-teacher/edu-ops/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy") || "", /sandbox allow-scripts/);
  assert.match(await page.text(), /<h1>board<\/h1>/);
  const script = await fetch(`${base}/api/solutions/education/pack-dashboard/pack-teacher/edu-ops/board.js`);
  assert.equal(script.status, 200);
  assert.match(script.headers.get("content-type") || "", /javascript/);
  assert.match(await script.text(), /console\.log/);
  const escaped = await fetch(`${base}/api/solutions/education/pack-dashboard/pack-teacher/edu-ops/..%2Fsecret`, { redirect: "manual" });
  assert.ok([403, 404].includes(escaped.status), `escaped status ${escaped.status}`);
  const unknownPack = await fetch(`${base}/api/solutions/education/pack-dashboard/not-bound/edu-ops/`);
  assert.equal(unknownPack.status, 404);
  const noDecl = await fetch(`${base}/api/solutions/education/pack-dashboard/pack-teacher/nope/`);
  assert.equal(noDecl.status, 404);
  console.log("ok 6 route hosts published-pack dashboard assets with sandbox CSP and 404s unbound packs");
}
{
  const res = await fetch(`${base}/api/solutions/no-ops/ops`);
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.available, false);
  assert.equal(body.reason, "no_solution_ops_declared");
  console.log("ok 4 unconfigured domain reports available:false (no crash)");
}
{
  const res = await fetch(`${base}/api/solutions/missing/ops`);
  assert.equal(res.status, 404);
  console.log("ok 5 unknown domain 404");
}

{
  const manifest = packRows[0].manifest;
  const index = resolvePublishedDashboardAsset({ manifest, dashboardId: "edu-ops", urlPath: "" });
  assert.equal(index.ok, true);
  assert.equal(index.path, "boards/edu-ops/index.html");
  assert.match(index.headers["Content-Security-Policy"], /sandbox allow-scripts/);
  assert.equal(index.headers["Access-Control-Allow-Origin"], "*");
  assert.match(index.body, /<h1>board<\/h1>/);
  const js = resolvePublishedDashboardAsset({ manifest, dashboardId: "edu-ops", urlPath: "board.js" });
  assert.equal(js.ok, true);
  assert.equal(js.path, "boards/edu-ops/board.js");
  assert.match(js.headers["Content-Type"], /javascript/);
  const escaped = resolvePublishedDashboardAsset({ manifest, dashboardId: "edu-ops", urlPath: "../secret" });
  assert.equal(escaped.ok, false);
  assert.equal(escaped.status, 403);
  const dotfile = resolvePublishedDashboardAsset({ manifest, dashboardId: "edu-ops", urlPath: ".env" });
  assert.equal(dotfile.ok, false);
  assert.equal(dotfile.status, 403);
  const missing = resolvePublishedDashboardAsset({ manifest, dashboardId: "edu-ops", urlPath: "nope.html" });
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 404);
  const undeclared = resolvePublishedDashboardAsset({ manifest, dashboardId: "nope", urlPath: "" });
  assert.equal(undeclared.ok, false);
  assert.equal(undeclared.status, 404);
  console.log("ok 6 published-pack dashboard assets: declared files only, sandbox headers, traversal refused");
}

await new Promise((r) => routeServer.close(r));
await new Promise((r) => upstreamServer.close(r));
delete process.env.DOMAINS_CATALOG_FILE;
delete process.env.SOLUTION_OPS_FILE;
fs.rmSync(tmp, { recursive: true, force: true });
console.log("solution-ops: 7/7");