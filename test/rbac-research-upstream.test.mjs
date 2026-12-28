import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function startUpstream(dbPath) {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(ROOT, "scripts/rbac-research-upstream.mjs"), "--db", dbPath, "--port", String(port)], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
  let err = "";
  child.stderr.on("data", (d) => { err += d; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`upstream 启动超时: ${err}`)), 10000);
    child.stdout.on("data", (d) => {
      if (String(d).includes("RESEARCH_UPSTREAM_READY")) { clearTimeout(timer); resolve(); }
    });
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`upstream 退出 code=${code}: ${err}`)); });
  });
  return { base: `http://127.0.0.1:${port}`, child };
}

test("research REST façade：空库自动建表种子，9 个端点提供真实读写", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rbac-research-up-"));
  const { base, child } = await startUpstream(path.join(dir, "daas.db"));
  try {
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);

    const list = await (await fetch(`${base}/api/research/series?limit=2`)).json();
    assert.ok(Array.isArray(list.series) && list.series.length > 0, "series 列表非空");
    const id = list.series[0].id;

    const detail = await fetch(`${base}/api/research/series/${encodeURIComponent(id)}`);
    assert.equal(detail.status, 200);
    assert.equal((await detail.json()).id, id);

    const q = await (await fetch(`${base}/api/research/query`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ series_id: id, limit: 2 }) })).json();
    assert.equal(q.results[0].count, 2);

    const created = await fetch(`${base}/api/research/alerts`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "auto-alert", condition: "value > 1" }) });
    assert.equal(created.status, 201);
    const alert = await created.json();
    assert.ok(Number.isInteger(alert.id) && alert.enabled === true);
    const alerts = await (await fetch(`${base}/api/research/alerts`)).json();
    assert.ok(alerts.alerts.some((a) => a.id === alert.id));
    const del = await fetch(`${base}/api/research/alerts/${alert.id}`, { method: "DELETE" });
    assert.equal(del.status, 200);
    assert.equal((await del.json()).deleted, true);

    const dcreate = await fetch(`${base}/api/research/dashboards`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug: "auto-dash", name: "Auto Dash" }) });
    assert.equal(dcreate.status, 201);
    const dash = await dcreate.json();
    assert.equal(dash.slug, "auto-dash");
    const dget = await fetch(`${base}/api/research/dashboards/auto-dash`);
    assert.equal((await dget.json()).dashboard.name, "Auto Dash");
    const dput = await fetch(`${base}/api/research/dashboards/auto-dash`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Auto Dash v2" }) });
    assert.equal(dput.status, 200);
    assert.equal((await dput.json()).name, "Auto Dash v2");
  } finally {
    child.kill("SIGTERM");
    await new Promise((r) => child.once("exit", r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("research 清单 enforce + 四业务角色动作隔离", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services/research.json"), "utf8"));
  assert.equal(manifest.schema, "rbac-service/v1");
  assert.equal(manifest.service, "research");
  assert.equal(manifest.kind, "external");
  assert.equal(manifest.mode, "enforce");
  assert.equal(manifest.rollout.stage, "enforce");
  assert.equal(manifest.identity.require, true);
  assert.equal(manifest.identity.audience, "research");
  assert.equal(manifest.guard.unmatched, "deny");
  assert.equal(manifest.actions.length, 9);
  assert.deepEqual(
    manifest.actions.map((a) => `${a.method} ${a.path}`).sort(),
    [
      "DELETE /api/research/alerts/{alert_id}",
      "GET /api/research/alerts",
      "GET /api/research/dashboards/{dashboard_id}",
      "GET /api/research/series",
      "GET /api/research/series/{series_id}",
      "POST /api/research/alerts",
      "POST /api/research/dashboards",
      "POST /api/research/query",
      "PUT /api/research/dashboards/{dashboard_id}",
    ],
  );
  const roles = new Map(manifest.roles.map((r) => [r.id, r.actions]));
  const readOnly = ["series-list", "series-read", "data-query", "alert-list", "dashboard-read"];
  assert.deepEqual(roles.get("viewer"), readOnly);
  assert.deepEqual(roles.get("alert_operator"), [...readOnly, "alert-subscribe", "alert-unsubscribe"]);
  assert.deepEqual(roles.get("dashboard_editor"), [...readOnly, "dashboard-create", "dashboard-update"]);
  assert.deepEqual(roles.get("analyst"), [
    "series-list", "series-read", "data-query", "alert-list",
    "alert-subscribe", "alert-unsubscribe",
    "dashboard-read", "dashboard-create", "dashboard-update",
  ]);
  assert.deepEqual(roles.get("admin"), ["*"]);
  // viewer 只读；alert_operator 告警不可建看板；dashboard_editor 看板不可建告警；analyst 可查询取数
  assert.ok(!roles.get("viewer").some((a) => a.includes("subscribe") || a.includes("create") || a.includes("update")));
  assert.ok(roles.get("alert_operator").includes("alert-subscribe") && !roles.get("alert_operator").includes("dashboard-create"));
  assert.ok(roles.get("dashboard_editor").includes("dashboard-create") && !roles.get("dashboard_editor").includes("alert-subscribe"));
  assert.ok(roles.get("analyst").includes("data-query"));
});

test("本地整套运行栈纳入 research 上游与 9 项角色隔离探针", () => {
  const stack = fs.readFileSync(path.join(ROOT, "scripts/rbac-local-stack.mjs"), "utf8");
  assert.match(stack, /scripts\/rbac-research-upstream\.mjs/);
  assert.match(stack, /research\/daas\.db/);
  assert.match(stack, /DAAS\/daas\.db/);
  assert.match(stack, /service: "research", port: 3268, upstream: "http:\/\/127\.0\.0\.1:8247", read: "\/api\/research\/series\?limit=5"/);
  const fn = stack.match(/async function verifyResearchRoles\(\) \{([\s\S]*?)\n\}\n/);
  assert.ok(fn, "verifyResearchRoles() 必须存在");
  assert.equal((fn[1].match(/await check\(/g) || []).length, 9);
  for (const name of [
    "research viewer 读系列列表",
    "research viewer 建告警（应拒）",
    "research alert_operator 订阅告警（allow 201）",
    "research alert_operator 取消告警（allow 200）",
    "research alert_operator 建看板（越面应拒）",
    "research dashboard_editor 建看板（allow 201）",
    "research dashboard_editor 改看板（allow 200）",
    "research dashboard_editor 建告警（越面应拒）",
    "research analyst 取数查询（allow 200）",
  ]) {
    assert.ok(fn[1].includes(name), `verifyResearchRoles 缺少检查项：${name}`);
  }
});
