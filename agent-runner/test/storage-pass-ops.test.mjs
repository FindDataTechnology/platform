// Storage-pass ops trigger (sh6-fleetops B / reclaim-orphaned-agent-homes 5.3).
//
// Proves the REAL runner path over a REAL directory tree: the orphan sample is
// emitted for disk bytes, the reclaim deletes only aged orphans, the warm-status
// entry's home (registry-known but no live child — manager.health() calls that
// "warm") survives, and every delete leaves an audit event. Also proves the ops
// route is mounted only with a token and refuses a wrong one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import http from "node:http";
import { ChildManager } from "../manager.js";
import { createOpsApp } from "../a2a.js";

function home() {
  const homeRoot = execSync("mktemp -d", { encoding: "utf8" }).trim();
  mkdirSync(path.join(homeRoot, "ws"), { recursive: true });
  return homeRoot;
}

function dirWithBytes(dir, bytes, mtimeMs) {
  mkdirSync(dir, { recursive: true });
  const f = path.join(dir, "blob.bin");
  writeFileSync(f, Buffer.alloc(bytes, 7));
  const s = mtimeMs / 1000;
  utimesSync(dir, s, s);
  utimesSync(f, s, s);
}

// `du -sk` reports ALLOCATED blocks, so the directory's own block joins the
// total and the number is filesystem-specific (an APFS directory is 0 B, an
// ext4/overlayfs directory is 4 KiB). Ask du for the expectation instead of
// hardcoding 12_288: the hardcoded value passed on macOS and failed on the
// Linux runner, which is a test defect, not a measurement defect.
function measuredBytes(dir) {
  const kb = Number(String(execSync(`du -sk ${JSON.stringify(dir)}`, { encoding: "utf8" })).trim().split(/\s+/)[0]);
  return kb * 1024;
}

const quiet = { log: () => {}, warn: () => {}, error: () => {} };

function managerFor(homeRoot, events, served = []) {
  return new ChildManager({
    config: { homeRoot, maxChildren: 1, orphanHomeRetainDays: 0 },
    registryClient: { listServedAgents: async () => served, feedOwner: "" },
    clientFactory: () => () => ({ stop() {} }),
    log: quiet,
    events: (ev) => events.push(ev),
  });
}

test("measure-only (retainDays=0): orphan bytes emitted, nothing deleted, warm home untouched", async () => {
  const homeRoot = home();
  const now = Date.now();
  const OLD = now - 10 * 86_400_000;
  dirWithBytes(path.join(homeRoot, "sh6-orphan-home"), 12_288, OLD);
  dirWithBytes(path.join(homeRoot, "ws", "sh6-ws-orphan"), 8_192, OLD);
  dirWithBytes(path.join(homeRoot, "warm-entry"), 4_096, OLD);
  const events = [];
  const manager = managerFor(homeRoot, events);
  // The poll path populates `entries`; a entry with no live child is health state
  // "warm" (manager.health() five-state vocabulary).
  manager.entries.set("warm-entry", { path: "/packs/sh6/warm", metadata: {} });
  try {
    const out = await manager.storagePassNow();
    assert.equal(out.retainDays, 0);
    assert.deepEqual(out.reclaimed, []);
    assert.ok(existsSync(path.join(homeRoot, "sh6-orphan-home")), "measure-only must not delete");
    assert.ok(existsSync(path.join(homeRoot, "ws", "sh6-ws-orphan")), "measure-only must not delete ws/");
    // Observation face: the real bytes ride the orphan_home event. Compare
    // against du on the same tree (same measurement口径), and separately assert
    // the sample covers the file bytes so a "0-byte sample" regression still reds.
    const orphanEv = events.filter((e) => e.kind === "orphan_home");
    const homeBytes = measuredBytes(path.join(homeRoot, "sh6-orphan-home"));
    const wsBytes = measuredBytes(path.join(homeRoot, "ws", "sh6-ws-orphan"));
    assert.ok(orphanEv.some((e) => e.agent === "home:sh6-orphan-home" && e.payload.bytes === homeBytes));
    assert.ok(orphanEv.some((e) => e.agent === "home:ws/sh6-ws-orphan" && e.payload.bytes === wsBytes));
    assert.ok(homeBytes >= 12_288, `orphan sample must cover the 12_288 B blob, got ${homeBytes}`);
    assert.ok(wsBytes >= 8_192, `ws orphan sample must cover the 8_192 B blob, got ${wsBytes}`);
    // The warm entry never shows up as an orphan (retention whitelist).
    assert.ok(!orphanEv.some((e) => e.agent === "home:warm-entry"));
    assert.equal(manager.health().agents.find((a) => a.key === "warm-entry").state, "warm");
    // Remaining list is the same predicate's view (warm home absent).
    assert.deepEqual(out.remaining.map((o) => o.key).sort(), ["sh6-orphan-home", "ws/sh6-ws-orphan"]);
  } finally {
    rmSync(homeRoot, { recursive: true, force: true });
  }
});

test("retainDays>0: aged orphans reclaimed with audit events; warm home survives", async () => {
  const homeRoot = home();
  const now = Date.now();
  dirWithBytes(path.join(homeRoot, "sh6-orphan-home"), 12_288, now - 10 * 86_400_000);
  dirWithBytes(path.join(homeRoot, "ws", "sh6-ws-orphan"), 8_192, now - 10 * 86_400_000);
  dirWithBytes(path.join(homeRoot, "young-orphan"), 4_096, now - 1 * 86_400_000);
  dirWithBytes(path.join(homeRoot, "warm-entry"), 4_096, now - 10 * 86_400_000);
  const events = [];
  const manager = managerFor(homeRoot, events, [{ path: "/warm-entry", metadata: { packId: "sh6-warm-pack" } }]);
  manager.entries.set("warm-entry", { path: "/packs/sh6/warm", metadata: {} });
  manager.config.orphanHomeRetainDays = 5; // the env knob this drill flips
  try {
    const out = await manager.storagePassNow();
    assert.equal(out.retainDays, 5);
    assert.deepEqual(out.reclaimed.map((r) => r.key).sort(), ["sh6-orphan-home", "ws/sh6-ws-orphan"]);
    assert.ok(!existsSync(path.join(homeRoot, "sh6-orphan-home")), "aged orphan deleted");
    assert.ok(!existsSync(path.join(homeRoot, "ws", "sh6-ws-orphan")), "aged ws orphan deleted");
    assert.ok(existsSync(path.join(homeRoot, "young-orphan")), "inside the retain window: kept");
    assert.ok(existsSync(path.join(homeRoot, "warm-entry")), "warm home kept");
    // Audit: one orphan_home_reclaimed per deleted home, carrying bytes + time.
    const audit = events.filter((e) => e.kind === "orphan_home_reclaimed");
    assert.equal(audit.length, 2);
    for (const a of audit) assert.ok(a.payload.bytes > 0 && a.payload.at);
    assert.ok(!audit.some((a) => a.agent === "home:warm-entry"));
    // Second pass is idempotent: nothing left to reclaim.
    const again = await manager.storagePassNow();
    assert.deepEqual(again.reclaimed, []);
  } finally {
    rmSync(homeRoot, { recursive: true, force: true });
  }
});

test("registry unreachable: reclaim refuses to guess-delete", async () => {
  const homeRoot = home();
  dirWithBytes(path.join(homeRoot, "sh6-orphan-home"), 4_096, Date.now() - 10 * 86_400_000);
  const manager = managerFor(homeRoot, []);
  manager.registryClient = { listServedAgents: async () => { throw new Error("registry down"); }, feedOwner: "" };
  manager.config.orphanHomeRetainDays = 5;
  try {
    const out = await manager.storagePassNow();
    assert.deepEqual(out.reclaimed, []);
    assert.ok(existsSync(path.join(homeRoot, "sh6-orphan-home")), "no delete on an unconfirmed served set");
  } finally {
    rmSync(homeRoot, { recursive: true, force: true });
  }
});

test("ops route: unmounted without a token, 401 with a wrong one, runs the pass with the right one", async () => {
  const homeRoot = home();
  dirWithBytes(path.join(homeRoot, "sh6-orphan-home"), 4_096, Date.now() - 10 * 86_400_000);
  const manager = managerFor(homeRoot, []);
  manager.config.orphanHomeRetainDays = 5;

  const saved = process.env.AGENT_RUNNER_OPS_TOKEN;
  delete process.env.AGENT_RUNNER_OPS_TOKEN;
  const bare = createOpsApp({ manager });
  const bareSrv = http.createServer(bare).listen(0, "127.0.0.1");
  await new Promise((r) => bareSrv.once("listening", r));
  const barePort = bareSrv.address().port;
  try {
    const r404 = await fetch(`http://127.0.0.1:${barePort}/ops/storage-pass`, { method: "POST" });
    assert.equal(r404.status, 404, "no token = route absent (rollback-safe)");
    bareSrv.close();

    process.env.AGENT_RUNNER_OPS_TOKEN = "sh6-secret";
    const app = createOpsApp({ manager });
    const srv = http.createServer(app).listen(0, "127.0.0.1");
    await new Promise((r) => srv.once("listening", r));
    const port = srv.address().port;
    const r401 = await fetch(`http://127.0.0.1:${port}/ops/storage-pass`, {
      method: "POST",
      headers: { authorization: "Bearer wrong" },
    });
    assert.equal(r401.status, 401);
    const ok = await fetch(`http://127.0.0.1:${port}/ops/storage-pass`, {
      method: "POST",
      headers: { authorization: "Bearer sh6-secret" },
    });
    const body = await ok.json();
    assert.equal(ok.status, 200);
    assert.equal(body.ok, true);
    assert.deepEqual(body.reclaimed.map((r) => r.key), ["sh6-orphan-home"]);
    srv.close();
  } finally {
    if (saved === undefined) delete process.env.AGENT_RUNNER_OPS_TOKEN;
    else process.env.AGENT_RUNNER_OPS_TOKEN = saved;
    rmSync(homeRoot, { recursive: true, force: true });
  }
});
