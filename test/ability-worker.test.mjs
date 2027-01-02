import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { clampLimit } from "../scripts/ability-worker.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKER = path.resolve(HERE, "..", "scripts", "ability-worker.mjs");

/** 起真子进程，按 id 收响应（worker 允许乱序，id 必须原样带回）。 */
function session(env = {}) {
  const child = spawn(process.execPath, [WORKER], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...env } });
  const pending = new Map();
  const notes = [];
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let idx = buffer.indexOf("\n");
    while (idx >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      idx = buffer.indexOf("\n");
      if (!line) continue;
      let msg = null;
      try {
        msg = JSON.parse(line);
      } catch {
        notes.push(line);
        continue;
      }
      const entry = pending.get(msg.id);
      if (entry) {
        pending.delete(msg.id);
        entry(msg);
      }
    }
  });
  let seq = 0;
  const call = (tool, args = {}) => new Promise((resolve, reject) => {
    seq += 1;
    const id = `r${seq}`;
    const timer = setTimeout(() => reject(new Error(`超时未回：${tool}`)), 10_000);
    timer.unref?.();
    const entry = (msg) => { clearTimeout(timer); resolve(msg); };
    entry.rejectOnce = (err) => { clearTimeout(timer); reject(err); };
    pending.set(id, entry);
    child.stdin.write(`${JSON.stringify({ schema: "ability-worker-request/1", id, tool, args })}\n`);
  });
  const close = () => {
    for (const [, entry] of pending) entry.rejectOnce?.(new Error("worker 已关闭"));
    pending.clear();
    try { child.stdin.destroy(); } catch { /* 已经关掉 */ }
    child.removeAllListeners();
    child.kill("SIGKILL");
    child.unref();
  };
  return { child, call, notes, close };
}

function fixtureDb(file, sql) {
  const db = new DatabaseSync(file);
  db.exec(sql);
  db.close();
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ability-worker-"));
}

test("clampLimit：默认 100、封顶 2000、非法值回落默认", () => {
  assert.equal(clampLimit(undefined), 100);
  assert.equal(clampLimit(0), 100);
  assert.equal(clampLimit(-5), 100);
  assert.equal(clampLimit("abc"), 100);
  assert.equal(clampLimit(50), 50);
  assert.equal(clampLimit(999999), 2000);
});

test("echo / describe：真子进程，pid 对得上，工具表含 dataset.query", async () => {
  const s = session({ FACET_DATA_ROOT: tempDir() });
  try {
    const echo = await s.call("echo", { text: "hi" });
    assert.equal(echo.ok, true);
    assert.equal(echo.result.text, "hi");

    const desc = await s.call("describe", {});
    assert.equal(desc.ok, true);
    assert.equal(desc.result.workerPid, s.child.pid);
    assert.ok(desc.result.tools.includes("dataset.query"));
    assert.ok(desc.result.datasets.some((d) => d.id === "facet-registry"));
  } finally {
    s.close();
  }
});

test("dataset.query：按声明视图查只读库，limit 封顶且 truncated 可见", async () => {
  const dir = tempDir();
  const file = path.join(dir, "custom.db");
  fixtureDb(file, `
    CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT);
    INSERT INTO items (name) VALUES ('a'), ('b'), ('c');
  `);
  const manifest = path.join(dir, "datasets.json");
  fs.writeFileSync(manifest, JSON.stringify({ datasets: { demo: {
    kind: "sqlite",
    file,
    title: "演示库",
    views: { items: { sql: "SELECT id, name FROM items ORDER BY id LIMIT ?", params: ["limit"], columns: ["id", "name"] } },
  } } }));

  const s = session({ ABILITY_DATASETS_FILE: manifest });
  try {
    const list = await s.call("dataset.list", {});
    assert.equal(list.ok, true);
    assert.equal(list.result.datasets[0].id, "demo");

    const all = await s.call("dataset.query", { dataset: "demo", view: "items", limit: 50 });
    assert.equal(all.ok, true);
    assert.equal(all.result.rowCount, 3);
    assert.deepEqual(all.result.rows.map((r) => r.name), ["a", "b", "c"]);
    assert.equal(all.result.truncated, false);

    const capped = await s.call("dataset.query", { dataset: "demo", view: "items", limit: 2 });
    assert.equal(capped.result.rowCount, 2);
    assert.equal(capped.result.truncated, true, "行数碰到 limit 要显式告诉调用方被截断");
  } finally {
    s.close();
  }
});

test("dataset.query：未知数据集/未知视图/缺文件/配置坏 各有自己的码", async () => {
  const dir = tempDir();
  const missing = path.join(dir, "nope.db");
  const manifest = path.join(dir, "datasets.json");
  fs.writeFileSync(manifest, JSON.stringify({ datasets: {
    ghost: { kind: "sqlite", file: missing, views: { v: { sql: "SELECT 1 AS one LIMIT ?", params: ["limit"] } } },
  } }));

  const s = session({ ABILITY_DATASETS_FILE: manifest });
  try {
    const noDs = await s.call("dataset.query", { dataset: "unknown", view: "v" });
    assert.equal(noDs.ok, false);
    assert.equal(noDs.code, "dataset_not_found");

    const noView = await s.call("dataset.query", { dataset: "ghost", view: "unknown" });
    assert.equal(noView.code, "dataset_view_not_found");

    const noFile = await s.call("dataset.query", { dataset: "ghost", view: "v" });
    assert.equal(noFile.code, "dataset_unavailable", "文件不在要说清楚是数据集不可用，不是工具不存在");
  } finally {
    s.close();
  }

  const broken = session({ ABILITY_DATASETS_FILE: path.join(dir, "not-json.json") });
  try {
    fs.writeFileSync(path.join(dir, "not-json.json"), "{ not json");
    const out = await broken.call("dataset.query", { dataset: "x", view: "y" });
    assert.equal(out.code, "dataset_unavailable");
  } finally {
    broken.close();
  }
});

test("内置 facet-registry：对真 packs.db 结构查能力目录", async () => {
  const dir = tempDir();
  const packs = path.join(dir, "packs.db");
  fixtureDb(packs, `
    CREATE TABLE abilities (id TEXT PRIMARY KEY, name TEXT, description TEXT, i18n TEXT, owner TEXT, domain TEXT,
      latest_version TEXT, stable_version TEXT, digest TEXT, deprecated INTEGER DEFAULT 0, created_at TEXT, updated_at TEXT);
    CREATE TABLE ability_versions (ability_id TEXT, version TEXT, digest TEXT, manifest TEXT, published_at TEXT, published_by TEXT);
    INSERT INTO abilities VALUES ('phone-farm','手机农场','x',null,null,'device','1.2.0','1.2.0','sha256:a',0,'2027-01-01','2027-01-02');
    INSERT INTO ability_versions VALUES ('phone-farm','1.2.0','sha256:a','{}','2027-01-02','ops');
    INSERT INTO ability_versions VALUES ('data-face','0.1.0','sha256:b','{}','2027-01-01','ops');
  `);
  const s = session({ FACET_DATA_ROOT: dir });
  try {
    const ab = await s.call("dataset.query", { dataset: "facet-registry", view: "abilities", limit: 10 });
    assert.equal(ab.ok, true);
    assert.equal(ab.result.rowCount, 1);
    assert.equal(ab.result.rows[0].id, "phone-farm");

    const filtered = await s.call("dataset.query", { dataset: "facet-registry", view: "versions", params: { ability_id: "data-face" }, limit: 10 });
    assert.equal(filtered.result.rowCount, 1);
    assert.equal(filtered.result.rows[0].ability_id, "data-face");

    const all = await s.call("dataset.query", { dataset: "facet-registry", view: "versions", limit: 10 });
    assert.equal(all.result.rowCount, 2, "不给 ability_id 就是不过滤");
  } finally {
    s.close();
  }
});

test("失败码可分：未知工具 / 参数非法 / 故意失败，各有各的码", async () => {
  const s = session({ FACET_DATA_ROOT: tempDir() });
  try {
    const unknown = await s.call("nope", {});
    assert.equal(unknown.code, "ability_tool_not_found");

    const badArgs = await s.call("count", { n: -1 });
    assert.equal(badArgs.code, "ability_tool_invalid_args");

    const failed = await s.call("fail", { message: "断网了" });
    assert.equal(failed.code, "ability_tool_error");
    assert.match(failed.message, /断网了/);

    const counted = await s.call("count", { n: 1000 });
    assert.equal(counted.result.counted, 1000);
  } finally {
    s.close();
  }
});
