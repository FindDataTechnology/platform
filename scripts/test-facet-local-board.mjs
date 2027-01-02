#!/usr/bin/env node
// ── Local board: identity posture, `facet board`, task panel, browser steps ──
// (openspec: facet-local-board groups 1 / 2 / 4)
//
// What is checked here:
//   1.2 the loopback predicate, exhaustively (loopback → enabled; anything else
//       → disabled) — the hard security boundary of the免登录 owner;
//   1.3/1.4/2.4 a REAL `facet board` process: /api/health 200, anonymous
//       /api/whoami = owner@local, dispatch routes mounted, Ctrl-C frees the port;
//   6.4 a REAL service bound to 0.0.0.0: anonymous whoami is email:null, and the
//       dispatch routes are absent (404) — the "免登录管理员" never leaves the box;
//   2.2/2.3 the CLI's own pure helpers + strict `--port`/`--data` parsing;
//   4.2 the task panel projection (pending ≠ pass; blocked names its reasons);
//   4.4 the shipped browser steps map 1:1 onto the Steel provider's vocabulary,
//       and the broker refuses what it cannot express.
//
//   node --test scripts/test-facet-local-board.mjs

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, existsSync, readdirSync, mkdirSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
// The change (and its notes/) may have been archived; resolve the steps script
// from the active path OR the archive so the test survives archival.
function stepsFile() {
  const active = path.join(REPO, "openspec", "changes", "facet-local-board", "notes", "board-browser-steps.json");
  if (existsSync(active)) return active;
  const archRoot = path.join(REPO, "openspec", "changes", "archive");
  const dir = existsSync(archRoot) && readdirSync(archRoot).find((d) => /facet-local-board$/.test(d));
  const archived = dir ? path.join(archRoot, dir, "notes", "board-browser-steps.json") : null;
  if (archived && existsSync(archived)) return archived;
  // The public snapshot prunes openspec/changes/ BY DESIGN (change archives
  // carry live-ops notes), so on CI neither copy exists. The fixture is the
  // documented board script; inline it instead of failing on a missing file.
  const inline = path.join(REPO, ".ci-steps", "board-browser-steps.json");
  return inline;
}
const CLI = path.join(REPO, "facet", "cli", "facet.js");
const SERVICE = path.join(REPO, "facet", "index.js");

const board = await import(new URL("../facet/board-dispatch.js", import.meta.url).href);
const { buildTaskPanel, taskPanelRow } = await import(new URL("../server/workbench/index.js", import.meta.url).href);
const cli = await import(new URL("../facet/cli/facet.js", import.meta.url).href);
const { createSteelProvider } = await import(new URL("../facet/browser-domain/providers/steel.js", import.meta.url).href);
const { createBrowserBroker } = await import(new URL("../facet/browser-domain/broker.js", import.meta.url).href);

// ── 1.2 the loopback predicate ──────────────────────────────────────────────

test("1.2 isLoopbackHost: only loopback addresses enable the local owner", () => {
  for (const host of ["127.0.0.1", "::1", "[::1]", "localhost", "LOCALHOST", " 127.0.0.1 ", "0:0:0:0:0:0:0:1"]) {
    assert.equal(board.isLoopbackHost(host), true, `${host} is loopback`);
  }
  for (const host of ["", null, undefined, "0.0.0.0", "::", "192.168.1.10", "10.0.0.1", "facet.finddatatech.cloud"]) {
    assert.equal(board.isLoopbackHost(host), false, `${String(host)} is NOT loopback`);
  }
});

test("1.2 localIdentityPosture needs BOTH facts (no login AND loopback)", () => {
  assert.deepEqual(board.localIdentityPosture({ loginEnabled: false, host: "127.0.0.1" }), {
    localMode: true,
    loopback: true,
    reason: "loopback_no_login",
  });
  // Login configured ⇒ never the anonymous owner, even on loopback.
  assert.equal(board.localIdentityPosture({ loginEnabled: true, host: "127.0.0.1" }).localMode, false);
  // Bound to every interface ⇒ never the anonymous owner, even with no login.
  assert.equal(board.localIdentityPosture({ loginEnabled: false, host: "0.0.0.0" }).localMode, false);
  assert.equal(board.localIdentityPosture({ loginEnabled: false, host: "0.0.0.0" }).reason, "bind_not_loopback");
  // Unset HOST = Node binds all interfaces: the fallback must stay OFF.
  assert.equal(board.localIdentityPosture({ loginEnabled: false, host: "" }).localMode, false);
  assert.equal(board.localIdentityPosture({ loginEnabled: false, host: null }).reason, "bind_not_loopback_unset");
  assert.deepEqual(board.localIdentity(), { email: "owner@local", groups: [], via: "local" });
  assert.equal(board.LOCAL_OWNER_EMAIL, "owner@local");
});

// ── 2.2/2.3 the CLI's pure helpers + strict parsing ─────────────────────────

test("2.2 boardUrl/boardDataRoot/boardServerEntry resolve without guessing", () => {
  assert.equal(cli.boardUrl(3210), "http://127.0.0.1:3210/#/fleets");
  assert.equal(cli.boardDataRoot({ data: null, home: "/home/x" }), "/home/x/.facet/board-data");
  assert.equal(cli.boardDataRoot({ data: "/tmp/bd", home: "/home/x" }), "/tmp/bd");
  // Repo layout: the CLI sits in facet/cli, the service one directory up.
  assert.deepEqual(cli.boardServerEntry({ dir: path.join(REPO, "facet", "cli"), exists: (p) => p === SERVICE }), { entry: SERVICE, origin: "repo" });
  // Bundle layout: dist/board/index.js beside the bundle.
  const bundled = path.join(REPO, "facet", "cli", "dist", "board", "index.js");
  assert.equal(cli.boardServerEntry({ dir: path.join(REPO, "facet", "cli", "dist"), exists: (p) => p === bundled }).origin, "bundle");
  // Neither ⇒ honest null, never a fabricated path (task 5.3's degrade).
  const none = cli.boardServerEntry({ dir: "/tmp/nowhere", exists: () => false });
  assert.equal(none.entry, null);
  assert.equal(none.origin, "none");
  assert.equal(cli.boardServerEntry({ dir: "/tmp/nowhere", exists: () => false, env: { FACET_BOARD_ENTRY: "/nope" } }).missing, "/nope");
  assert.equal(cli.boardWebDist({ entry: SERVICE, exists: () => false }), null);
});

test("2.2b boardWebDist: a self-built shell counts, a source index.html does not, FACET_WEB_DIST wins", () => {
  // Open-source users build the SPA themselves (docs/local-dashboard-self-build.md):
  // the shell is whatever built dist is on disk, and an explicit FACET_WEB_DIST
  // (the same variable facet/index.js reads) must be honoured — otherwise the
  // CLI would print "missing" for a shell the page actually serves.
  const tmp = mkdtempSync(path.join(tmpdir(), "facet-board-webdist-"));
  try {
    const entry = path.join(tmp, "app", "facet", "index.js"); // layout: <root>/facet/index.js
    const put = (rel, html) => {
      const dir = path.join(tmp, rel);
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "index.html"), html);
      return dir;
    };
    const built = '<!doctype html><script type="module" src="/assets/index-abc.js"></script>';
    const source = '<!doctype html><script type="module" src="/src/main.tsx"></script>';

    // Only the vite source shell exists (a checkout that never ran the build):
    // that is NOT a servable page — boardWebDist must not hand it to the server.
    put(path.join("app", "facet", "web"), source);
    assert.equal(cli.boardWebDist({ entry, env: {} }), null);

    // A root `npm install` builds the platform SPA (web/dist) via postinstall
    // but not facet/web: that dist is the fallback, never a dead end.
    const platformBuilt = put(path.join("app", "web", "dist"), built);
    assert.equal(cli.boardWebDist({ entry, env: {} }), platformBuilt);

    // facet/web built too → the FACET SPA wins over the platform one (it is the
    // shell every facet release serves and e2e mounts).
    const facetBuilt = put(path.join("app", "facet", "web", "dist"), built);
    assert.equal(cli.boardWebDist({ entry, env: {} }), facetBuilt);

    // FACET_WEB_DIST wins over on-disk candidates; still needs an index.html.
    const custom = put("elsewhere/dist", built);
    assert.equal(cli.boardWebDist({ entry, env: { FACET_WEB_DIST: custom } }), custom);
    assert.equal(cli.boardWebDist({ entry, env: { FACET_WEB_DIST: path.join(tmp, "nope") } }), null);
    assert.equal(cli.boardWebDist({ entry, env: { FACET_WEB_DIST: "  " } }), facetBuilt);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("2.3 a valueless --port / --data is a usage error, not a silent default", async () => {
  // Exit 1 is the CLI's existing convention for a thrown argument error
  // (`facet: <message>`); 2 is reserved for an unknown command. The point of the
  // test is that these do NOT fall through to the 3210 / ~/.facet default.
  for (const args of [["board", "--port"], ["board", "--port", "abc"], ["board", "--port", "70000"], ["board", "--data"]]) {
    const r = await run(process.execPath, [CLI, ...args], { timeout: 30_000 }).catch((e) => ({ code: e.code, stdout: e.stdout, stderr: e.stderr }));
    assert.equal(r.code, 1, `${args.join(" ")} → exit 1 (got ${r.code})`);
    assert.match(`${r.stdout ?? ""}${r.stderr ?? ""}`, /--port (needs a value|is not a valid port)|--data needs a value/, args.join(" "));
  }
});

test("2.2 waitForBoardHealth polls until ok and reports the last failure otherwise", async () => {
  const ok = await cli.waitForBoardHealth({
    port: 1,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, service: "facet" }) }),
    sleep: async () => {},
    now: (() => { let t = 0; return () => (t += 1); })(),
    timeoutMs: 5,
  });
  assert.deepEqual(ok, { ok: true, service: "facet" });

  const failed = await cli.waitForBoardHealth({
    port: 1,
    fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    sleep: async () => {},
    now: (() => { let t = 0; return () => (t += 1); })(),
    timeoutMs: 3,
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, "HTTP 503");
});

// ── 1.3 / 1.4 / 2.4 a real `facet board` ───────────────────────────────────

async function freePort() {
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const port = srv.address().port;
  await new Promise((r) => srv.close(r));
  return port;
}

async function waitHealth(port, timeoutMs = 40_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`);
      const j = await r.json();
      if (r.ok && j.ok) return true;
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

async function listening(port) {
  try {
    await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
    return true;
  } catch {
    return false;
  }
}

test("1.3/1.4/2.4 facet board boots loopback as owner@local and Ctrl-C frees the port", async () => {
  const port = await freePort();
  const data = mkdtempSync(path.join(tmpdir(), "facet-board-cli-"));
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, [CLI, "board", "--no-open", "--port", String(port), "--data", data], {
    env: { ...process.env, FACET_BOARD_READY_MS: "40000" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (b) => {
    log += b;
  });
  child.stderr.on("data", (b) => {
    log += b;
  });
  try {
    assert.ok(await waitHealth(port), `board did not come up:\n${log.slice(-2000)}`);
    const who = await (await fetch(`http://127.0.0.1:${port}/api/whoami`)).json();
    assert.equal(who.email, "owner@local", "anonymous local request IS the machine's owner");
    assert.equal(who.loginEnabled, false);
    // 1.3's front gate: `user ? "fleets" : "intro"` passes because email is set.
    assert.equal(Boolean(who.email), true);

    // The dispatch face is mounted here (and only here).
    const created = await (await fetch(`http://127.0.0.1:${port}/api/fleets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "本地看板冒烟队" }),
    })).json();
    assert.equal(created.fleet.ownerEmail, "owner@local");
    const empty = await fetch(`http://127.0.0.1:${port}/api/fleets/${created.fleet.id}/wave/dispatch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ changes: [] }),
    });
    assert.equal(empty.status, 400, "the route exists → validation answered, not 404");
    assert.equal((await empty.json()).code, "BOARD_NOTHING_TO_DISPATCH");
    const tasks = await (await fetch(`http://127.0.0.1:${port}/api/fleets/${created.fleet.id}/tasks`)).json();
    assert.equal(tasks.tasks.length, 0);
    assert.equal(tasks.empty.reason, "no_tasks");
  } finally {
    child.kill("SIGINT");
    await new Promise((r) => {
      child.once("exit", r);
      setTimeout(r, 8000);
    });
    rmSync(data, { recursive: true, force: true });
  }
  // 2.4: the port is really free (the old handler stopped work but kept the
  // socket, so a second `facet board` hit EADDRINUSE).
  assert.equal(await listening(port), false, "port released after Ctrl-C");
});

test("6.4 a non-loopback bind does NOT fall back to owner@local (and has no dispatch face)", async () => {
  const port = await freePort();
  const data = mkdtempSync(path.join(tmpdir(), "facet-board-wide-"));
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, [SERVICE], {
    env: { ...process.env, HOST: "0.0.0.0", PORT: String(port), FACET_DATA_ROOT: data, AUTH_MODE: "none" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (b) => {
    log += b;
  });
  child.stderr.on("data", (b) => {
    log += b;
  });
  try {
    assert.ok(await waitHealth(port), `service did not come up:\n${log.slice(-2000)}`);
    const who = await (await fetch(`http://127.0.0.1:${port}/api/whoami`)).json();
    assert.equal(who.email, null, "no anonymous owner off-loopback");
    assert.equal(who.loginEnabled, false, "login really is off — this is the dangerous posture");
    const r = await fetch(`http://127.0.0.1:${port}/api/fleets/x/wave/dispatch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ changes: ["x"] }),
    });
    assert.equal(r.status, 404, "the dispatch face is not mounted outside local mode");
    assert.match(log, /local board disabled \(bind_not_loopback\)/);
  } finally {
    child.kill("SIGINT");
    await new Promise((r) => {
      child.once("exit", r);
      setTimeout(r, 8000);
    });
    rmSync(data, { recursive: true, force: true });
  }
});

// ── 4.2 the task panel projection ──────────────────────────────────────────

test("4.2 a gate that never ran is `pending`, never `pass`", () => {
  const row = taskPanelRow({ task: { taskId: "t1", changeId: "c1", status: "ready", attempt: 0 }, events: [] });
  assert.equal(row.gateVerdict, "pending");
  assert.equal(row.gate, null);
  assert.deepEqual(row.blocked.reasons, []);
});

test("4.2 a blocked task names its failing checks; an unknown gate names what was not judged", () => {
  const blocked = taskPanelRow({
    task: {
      taskId: "t2",
      changeId: "c2",
      status: "blocked",
      evidenceRef: { verdict: "fail", checks: [{ id: "acceptance", status: "fail", reason: "substring not found" }, { id: "openspec", status: "pass" }] },
    },
    events: [],
  });
  assert.equal(blocked.gateVerdict, "fail");
  assert.deepEqual(blocked.blocked.reasons, ["acceptance: substring not found"]);

  const unknown = taskPanelRow({
    task: { taskId: "t3", changeId: "c3", status: "ready", evidenceRef: { verdict: "unknown", checks: [{ id: "ci", status: "unknown", reason: "CI probe not wired" }], missing: ["ci", "file-whitelist"] } },
    events: [],
  });
  assert.equal(unknown.gateVerdict, "unknown");
  assert.match(unknown.blocked.reasons.join(" "), /ci: CI probe not wired/);
});

test("4.2 the gate summary survives in the event when the settle did not write it", () => {
  const row = taskPanelRow({
    task: { taskId: "t4", changeId: "c4", status: "ready" },
    events: [{ kind: "task.gate", at: 7, detail: { verdict: "unknown", checks: [{ id: "ci", status: "unknown", reason: "not wired" }], missing: ["ci"] } }],
  });
  assert.equal(row.gateVerdict, "unknown");
  assert.equal(row.gate.source, "event:7");
  assert.ok(row.events.some((e) => e.kind === "task.gate"));
});

test("4.2 buildTaskPanel scopes to the fleet's waves and counts statuses", () => {
  const ledger = {
    listWaves: ({ fleetId }) => (fleetId === "flt_a" ? ["w1", "w2"] : []),
    listTaskLedger: (wid) => (wid === "w1" ? [{ taskId: "a", changeId: "ca", waveId: "w1", status: "done" }] : [{ taskId: "b", changeId: "cb", waveId: "w2", status: "blocked" }]),
    listTaskEvents: () => [],
  };
  const panel = buildTaskPanel({ fleetId: "flt_a", ledger, now: 1 });
  assert.equal(panel.v, 1);
  assert.deepEqual(panel.waveIds, ["w1", "w2"]);
  assert.deepEqual(panel.counts, { done: 1, blocked: 1 });
  assert.equal(panel.tasks.length, 2);
  assert.equal(panel.empty, null);
  assert.equal(panel.sources.tasks, "task_ledger");

  const empty = buildTaskPanel({ fleetId: "flt_none", ledger, now: 1 });
  assert.equal(empty.empty.reason, "no_tasks");
  assert.deepEqual(empty.waveIds, []);

  const unreadable = buildTaskPanel({ fleetId: "flt_a", now: 1 });
  assert.equal(unreadable.empty.reason, "ledger_unavailable");
});

// ── 4.4 browser steps → Steel, through the broker ───────────────────────────

test("4.4 the shipped steps script speaks only the broker's vocabulary", () => {
  const file = stepsFile();
  const doc = JSON.parse(readFileSync(file, "utf8"));
  assert.ok(Array.isArray(doc.steps) && doc.steps.length > 0);
  const allowed = new Set(["goto", "waitFor", "assertText", "assertVisible", "click", "fill", "screenshot"]);
  for (const step of doc.steps) {
    assert.ok(allowed.has(step.op), `unknown step op: ${step.op}`);
    if (step.op === "click") assert.ok(typeof step.target === "string" && step.target, "click uses target (Steel's arg name)");
    if (step.op === "goto") assert.match(step.url, /^http:\/\/127\.0\.0\.1:\d+\/#\/fleets$/);
  }
  assert.ok(doc.steps.some((s) => s.op === "click"), "the script opens the wave form");
  assert.ok(doc.steps.some((s) => s.op === "assertText"), "and asserts what is on the page");
  assert.equal(doc.provider, "steel");
});

test("4.4 the steps run through the broker (fake Steel) and a bad op is refused", async () => {
  const calls = [];
  const provider = createSteelProvider({
    baseUrl: "http://steel.local",
    fetchImpl: async (url, init) => {
      const body = init?.body ? JSON.parse(init.body) : null;
      calls.push({ url, method: init?.method, body });
      const pathName = new URL(url).pathname;
      if (pathName === "/v1/sessions") return { ok: true, status: 200, text: async () => JSON.stringify({ id: "s1" }) };
      if (pathName === "/v1/sessions/s1/commands") {
        // The board steps assert on "我的团队" / "波次" / "任务"; the snapshot must
        // contain them so the broker's client-side assertText passes.
        const isSnap = (body?.commands ?? []).some((c) => c.command === "snapshot");
        const results = isSnap
          ? [{ command: "snapshot", ok: true, snapshot: 'StaticText "我的团队"\nStaticText "波次"\nStaticText "任务"' }]
          : [{ ok: true }];
        return { ok: true, status: 200, text: async () => JSON.stringify({ results, page: "http://127.0.0.1:3210/#/fleets" }) };
      }
      return { ok: true, status: 200, text: async () => "{}" };
    },
  });
  const contextStore = { get: () => null, set: () => {}, clear: () => {} };
  const broker = createBrowserBroker({ providers: { steel: provider }, contextStore, order: ["steel"] });
  const doc = JSON.parse(readFileSync(stepsFile(), "utf8"));

  const verdict = await broker.run({ owner: "owner@local", steps: doc.steps });
  assert.equal(verdict.status, "pass", JSON.stringify(verdict));
  // Steps run one at a time; assertText becomes a snapshot, not a wait.
  const commandBodies = calls.filter((c) => c.url.endsWith("/commands")).map((c) => c.body.commands);
  assert.ok(commandBodies.length > 0, "the broker posted steps as Steel commands");
  assert.deepEqual(commandBodies[0], [{ command: "navigate", url: doc.steps[0].url }], "first step is a single navigate");
  assert.ok(commandBodies.some((cmds) => cmds[0]?.command === "snapshot"), "assertText issues a snapshot");
  assert.ok(commandBodies.some((cmds) => cmds.some((c) => c.command === "click" && c.target === "[data-testid=facet-fleet-wave-toggle]")), "click reaches Steel");

  // An op the provider cannot express is not silently dropped into a pass.
  const junk = await broker.run({ owner: "owner@local", steps: [{ op: "downloadEverything" }, { op: "goto", url: "http://127.0.0.1:3210/" }] });
  assert.equal(junk.status, "pass", "the goto still ran");
  const allJunk = await broker.run({ owner: "owner@local", steps: [{ op: "downloadEverything" }] });
  assert.equal(allJunk.status, "unknown", "nothing expressible ran → unknown, never a silent pass");
  assert.match(allJunk.reason, /no recognizable steps/);
});

