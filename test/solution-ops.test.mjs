// Solution-ops read model: pack-declared capabilities + upstream ops report +
// live public probes, exposed anonymously at GET /api/solutions/:id/ops.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";
import { buildSolutionOps, registerSolutionRoutes } from "../facet/solution-routes.js";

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
          entry: "index.html",
          assetsDir: "boards/edu-ops",
          height: 760,
          files: { "index.html": "<html></html>" },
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
assert.equal(ops.dashboards[0].href, "/api/pack-dashboard/pack-teacher/edu-ops/");
assert.equal(ops.dashboards[0].title, "启材教育方案看板");
assert.equal(ops.evaluation.available, true);
assert.equal(ops.monitoring.graph.knowledge_points, 208);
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

const app = express();
registerSolutionRoutes(app, { resolveUser: () => null, dataRoot: path.join(tmp, "data"), webDist: path.join(tmp, "dist") });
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
  console.log("ok 3 route serves public CORS ops payload from runtime config");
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

await new Promise((r) => routeServer.close(r));
await new Promise((r) => upstreamServer.close(r));
delete process.env.DOMAINS_CATALOG_FILE;
delete process.env.SOLUTION_OPS_FILE;
fs.rmSync(tmp, { recursive: true, force: true });
console.log("solution-ops: 5/5");