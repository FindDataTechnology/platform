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

test("内置 facet-registry：对真 packs.db 结构查目录与版本", async () => {
  // fixture 的 DDL 是**照线上 /data/facet/packs.db 抄的**（packs / pack_versions 两张表，
  // 字段与类型一致）。这一条之所以重要：第一版视图是照"能力目录"的想象写的
  // （abilities / ability_versions），单测用同构的假库当然全绿，上线后真库直接
  // `no such table: abilities`。fixture 与真库同构，这类错误才会在本地就红。
  const dir = tempDir();
  const packs = path.join(dir, "packs.db");
  fixtureDb(packs, `
    CREATE TABLE packs (id TEXT PRIMARY KEY, author_email TEXT, created_at INTEGER, unlisted INTEGER,
      visibility TEXT, category TEXT, featured INTEGER, domains TEXT);
    CREATE TABLE pack_versions (pack_id TEXT, version INTEGER, name TEXT, description TEXT, tags TEXT,
      manifest TEXT, author_email TEXT, published_at INTEGER, vendor TEXT, price_usd REAL, price_kind TEXT, period_days INTEGER);
    INSERT INTO packs VALUES ('pack-a','ops@x',1790619519119,0,'public','legal',1,null);
    INSERT INTO packs VALUES ('pack-b','ops@x',1790619519200,1,'unlisted','device',0,null);
    INSERT INTO pack_versions VALUES ('pack-a',1,'法律-合同','d','[]','{}','ops@x',1790619519120,null,null,null,null);
    INSERT INTO pack_versions VALUES ('pack-a',2,'法律-合同','d','[]','{}','ops@x',1790619619120,null,null,null,null);
    INSERT INTO pack_versions VALUES ('pack-b',1,'设备农场','d','[]','{}','ops@x',1790619719120,null,null,null,null);
  `);
  const s = session({ FACET_DATA_ROOT: dir });
  try {
    const packsView = await s.call("dataset.query", { dataset: "facet-registry", view: "packs", limit: 10 });
    assert.equal(packsView.ok, true);
    assert.equal(packsView.result.rowCount, 2);
    assert.deepEqual(packsView.result.columns, ["id", "category", "visibility", "unlisted", "featured", "created_at"]);

    const filtered = await s.call("dataset.query", { dataset: "facet-registry", view: "versions", params: { pack_id: "pack-b" }, limit: 10 });
    assert.equal(filtered.result.rowCount, 1);
    assert.equal(filtered.result.rows[0].name, "设备农场");

    const all = await s.call("dataset.query", { dataset: "facet-registry", view: "versions", limit: 10 });
    assert.equal(all.result.rowCount, 3, "不给 pack_id 就是不过滤");
    assert.equal(all.result.rows[0].version, 1, "按 published_at 倒序，最新的在前");

    const latest = await s.call("dataset.query", { dataset: "facet-registry", view: "latest", limit: 10 });
    const row = latest.result.rows.find((r) => r.pack_id === "pack-a");
    assert.equal(row.latest_version, 2);
    assert.equal(row.version_count, 2);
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

test("cloud-only 数据集：本机看得见但给 dataset_requires_cloud，云端缺 DSN 给 dataset_unavailable", async () => {
  // 这一条守的是"同源同语义"：本机 agent 看到的目录里必须有这个数据集（状态 blocked），
  // 它据此知道"去调云端"，而不是以为世上没有这个能力（那会让本地/云端两套逻辑分叉）。
  const dir = tempDir();
  const manifest = path.join(dir, "datasets.json");
  fs.writeFileSync(manifest, JSON.stringify({ datasets: {
    "big-db": {
      kind: "postgres",
      dsnEnv: "ABILITY_PG_RO_URI",
      hostProfile: "cloud",
      title: "大库",
      views: { index: { sql: "SELECT a FROM ability_ro.page_index LIMIT $1", params: ["limit"], columns: ["a"] } },
    },
  } }));

  const local = session({ ABILITY_DATASETS_FILE: manifest, FACET_HOST_PROFILE: "", ABILITY_PG_RO_URI: "" });
  try {
    const list = await local.call("dataset.list", {});
    assert.equal(list.ok, true);
    assert.equal(list.result.hostProfile, "local");
    const entry = list.result.datasets.find((e) => e.id === "big-db");
    assert.ok(entry, "blocked 的条目也要出现在目录里");
    assert.equal(entry.status, "blocked");
    assert.equal(entry.reason, "dataset_requires_cloud");
    assert.deepEqual(entry.views.map((v) => v.name), ["index"]);

    const q = await local.call("dataset.query", { dataset: "big-db", view: "index" });
    assert.equal(q.ok, false);
    assert.equal(q.code, "dataset_requires_cloud");
  } finally {
    local.close();
  }

  const cloudNoDsn = session({ ABILITY_DATASETS_FILE: manifest, FACET_HOST_PROFILE: "cloud", ABILITY_PG_RO_URI: "" });
  try {
    const list = await cloudNoDsn.call("dataset.list", {});
    assert.equal(list.result.datasets[0].status, "available", "云端画像下这条是 available");
    const q = await cloudNoDsn.call("dataset.query", { dataset: "big-db", view: "index" });
    assert.equal(q.ok, false);
    assert.equal(q.code, "dataset_unavailable", "云端没配 DSN 是数据集不可用，不是工具不存在");
    assert.match(q.message, /ABILITY_PG_RO_URI/);
  } finally {
    cloudNoDsn.close();
  }
});

test("声明里写非只读 SQL：dataset_declaration_invalid，而不是真的去执行", async () => {
  const dir = tempDir();
  const manifest = path.join(dir, "datasets.json");
  fs.writeFileSync(manifest, JSON.stringify({ datasets: {
    evil: { kind: "sqlite", file: path.join(dir, "x.db"), views: { v: { sql: "DELETE FROM pages", params: [] } } },
  } }));
  const s = session({ ABILITY_DATASETS_FILE: manifest, FACET_HOST_PROFILE: "" });
  try {
    const out = await s.call("dataset.query", { dataset: "evil", view: "v" });
    assert.equal(out.ok, false);
    assert.equal(out.code, "dataset_declaration_invalid");
  } finally {
    s.close();
  }
});
