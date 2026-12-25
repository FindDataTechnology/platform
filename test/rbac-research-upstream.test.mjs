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
