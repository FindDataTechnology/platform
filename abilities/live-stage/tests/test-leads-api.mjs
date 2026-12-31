import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 真起 hall.mjs + 真落盘：leads 的读取面（重载、查询、去重、令牌门槛）都在真进程上验。
const STAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HALL = path.join(STAGE, "hall.mjs");

function startHall(env) {
  const child = spawn(process.execPath, [HALL], { cwd: STAGE, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  const port = new Promise((resolve, reject) => {
    let buf = "";
    const to = setTimeout(() => reject(new Error("hall did not report port: " + buf)), 10_000);
    child.stdout.on("data", (c) => {
      buf += c;
      const m = buf.match(/listening on (\d+)/);
      if (m) { clearTimeout(to); resolve(Number(m[1])); }
    });
    child.stderr.on("data", (c) => { buf += c; });
    child.on("exit", (code) => { clearTimeout(to); reject(new Error(`hall exited ${code}: ${buf}`)); });
  });
  return { child, port };
}

function seedRoot(leads) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hall-leads-"));
  fs.copyFileSync(path.join(STAGE, "kb.json"), path.join(dir, "kb.json"));
  fs.copyFileSync(path.join(STAGE, "intro.mjs"), path.join(dir, "intro.mjs"));
  fs.cpSync(path.join(STAGE, "content"), path.join(dir, "content"), { recursive: true });
  fs.writeFileSync(path.join(dir, "hall-config.json"), JSON.stringify({ publicBase: "http://127.0.0.1/hall" }));
  if (leads.length) fs.writeFileSync(path.join(dir, "hall-leads.jsonl"), leads.map((r) => JSON.stringify(r)).join("\n") + "\n");
  return dir;
}

test("leads API reloads the file, filters by q and collapses duplicate (sid, contact)", async () => {
  const root = seedRoot([
    { sid: "s_a", contact: "a@x.com", ts: 1, identity: "dev" },
    { sid: "s_a", contact: "A@X.com  ", ts: 2, identity: "dev" }, // 同一 (sid, contact) 不同大小写/空格
    { sid: "s_b", contact: "b@x.com", ts: 3, identity: "founder" },
  ]);
  const { child, port } = startHall({ LIVE_STAGE_ROOT: root, HALL_PORT: "0" });
  try {
    const p = await port;
    const all = await (await fetch(`http://127.0.0.1:${p}/hall/api/leads`)).json();
    assert.equal(all.raw, 3);
    assert.equal(all.count, 2, "duplicate (sid, contact) must collapse");
    const keys = all.leads.map((r) => `${r.sid}|${String(r.contact).trim().toLowerCase()}`);
    assert.equal(new Set(keys).size, keys.length);
    const q = await (await fetch(`http://127.0.0.1:${p}/hall/api/leads?q=b@x`)).json();
    assert.equal(q.count, 1);
    assert.equal(q.leads[0].sid, "s_b");
    const bySid = await (await fetch(`http://127.0.0.1:${p}/hall/api/leads?q=s_a`)).json();
    assert.equal(bySid.count, 1, "sid query must match both rows then dedupe to one");
  } finally {
    child.kill("SIGKILL");
  }
});

test("empty leads file yields an empty, well-formed payload", async () => {
  const root = seedRoot([]);
  const { child, port } = startHall({ LIVE_STAGE_ROOT: root, HALL_PORT: "0" });
  try {
    const p = await port;
    const o = await (await fetch(`http://127.0.0.1:${p}/hall/api/leads`)).json();
    assert.deepEqual({ count: o.count, raw: o.raw, leads: o.leads }, { count: 0, raw: 0, leads: [] });
  } finally {
    child.kill("SIGKILL");
  }
});
