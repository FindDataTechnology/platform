// runner lifecycle: a killed process releases the claim it holds.
//
// Two layers, on purpose:
//   1. the exit-hook semantics with an injected settle (fast, deterministic);
//   2. a REAL child process that claims a row in a REAL sqlite ledger, gets
//      SIGTERM'd, and leaves a released claim behind — the defect was an exit
//      path, so only a real exit is real evidence (harden-tide-runner-lifecycle 1.2).
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClaimReleaser, installExitClaimRelease } from "../lib/tide-runner-lifecycle.js";

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

function fakeProc() {
  const handlers = new Map();
  const exits = [];
  return {
    on(kind, fn) { handlers.set(kind, fn); },
    exit(code) { exits.push(code); },
    emit(kind, arg) { const h = handlers.get(kind); return h ? h(arg) : undefined; },
    handlers,
    exits,
  };
}

function fakeSettle() {
  const calls = [];
  const settle = (taskId, opts) => {
    calls.push({ taskId, ...opts });
    return { ok: true, next: "ready" };
  };
  settle.calls = calls;
  return settle;
}

test("SIGTERM releases every held claim and exits 143", () => {
  const settle = fakeSettle();
  const claims = createClaimReleaser({ settle });
  const proc = fakeProc();
  installExitClaimRelease({ proc, claims, closeSessions: null, log: { warn() {} } });

  claims.hold("bl-a", "backlog-doubao");
  claims.hold("bl-b", "backlog-doubao");
  proc.emit("SIGTERM");

  assert.deepEqual(settle.calls.map((c) => c.taskId).sort(), ["bl-a", "bl-b"]);
  for (const call of settle.calls) {
    assert.equal(call.reason, "interrupted", "release must settle as interrupted (re-runnable)");
    assert.equal(call.agent, "backlog-doubao", "settle must carry the claiming agent or it is not_holder");
  }
  assert.deepEqual(proc.exits, [143]);
  assert.deepEqual(claims.held(), []);
});

test("SIGINT releases and exits 130", () => {
  const settle = fakeSettle();
  const claims = createClaimReleaser({ settle });
  const proc = fakeProc();
  installExitClaimRelease({ proc, claims, closeSessions: () => {}, log: { warn() {} } });
  claims.hold("bl-a", "agent");
  proc.emit("SIGINT");
  assert.equal(settle.calls.length, 1);
  assert.deepEqual(proc.exits, [130]);
});

test("uncaught throw releases before exiting 1", () => {
  const settle = fakeSettle();
  const claims = createClaimReleaser({ settle });
  const proc = fakeProc();
  installExitClaimRelease({ proc, claims, log: { warn() {}, error() {} } });
  claims.hold("bl-a", "agent");
  proc.emit("uncaughtException", new Error("boom"));
  assert.equal(settle.calls.length, 1);
  assert.deepEqual(proc.exits, [1]);
});

test("release is idempotent: claim_not_active is a no-op, not a failure", () => {
  const calls = [];
  const settle = (taskId) => {
    calls.push(taskId);
    return { ok: false, code: "claim_not_active", status: "ready" };
  };
  const claims = createClaimReleaser({ settle });
  const proc = fakeProc();
  const hooks = installExitClaimRelease({ proc, claims, log: { warn() {} } });
  claims.hold("bl-a", "agent");

  assert.equal(claims.release("bl-a").ok, true);
  assert.equal(claims.release("bl-a").code, "not_held");
  hooks.teardown(); // nothing held left: must not settle a second time
  assert.equal(calls.length, 1, "one settle per held claim, ever");
});

test("a throwing settle never masks the exit", () => {
  const warnings = [];
  const settle = () => { throw new Error("db is gone"); };
  const claims = createClaimReleaser({ settle, log: { warn: (m) => warnings.push(m) } });
  const proc = fakeProc();
  installExitClaimRelease({ proc, claims, log: { warn: (m) => warnings.push(m) } });
  claims.hold("bl-a", "agent");
  proc.emit("SIGTERM");
  assert.deepEqual(proc.exits, [143], "exit still happens");
  assert.ok(warnings.some((w) => w.includes("bl-a")), "the failure is named, not silent");
});

// ── real kill: real ledger, real signal, real exit ──────────────────────────
test("kill the runner: claim is released and a re-dispatch is allowed", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rlc-kill-"));
  const dbPath = path.join(dir, "tide.db");
  const childFile = path.join(dir, "child.mjs");
  fs.writeFileSync(
    childFile,
    `import path from "node:path";
const REPO = process.env.LIFECYCLE_REPO;
process.env.TIDE_DB = process.env.TIDE_DB_PATH;
const m = await import(path.join(REPO, "lib", "wave-ledger.js"));
m.configureWaveLedgerDb(process.env.TIDE_DB_PATH);
const { createClaimReleaser, installExitClaimRelease } = await import(path.join(REPO, "lib", "tide-runner-lifecycle.js"));
const w = m.createWave({ capacity: 2 });
m.createTask({
  taskId: "bl-killed", waveId: w.waveId, changeId: "c", repo: process.cwd(),
  baseSha: "abc123", branch: "b", fileWhitelist: ["./"],
  acceptance: [{ id: "ticks", kind: "file-contains", target: "x", expect: "y" }], card: {},
});
m.offerTask("bl-killed");
const c = m.claimTask("bl-killed", { agent: "backlog-doubao" });
if (!c.ok) { console.log("CLAIM_FAILED " + JSON.stringify(c)); process.exit(9); }
const claims = createClaimReleaser({ settle: m.settleTask });
claims.hold("bl-killed", "backlog-doubao");
installExitClaimRelease({ claims, closeSessions: null });
console.log("HOLDING");
setInterval(() => {}, 1000);
`,
  );

  const child = spawn(process.execPath, [childFile], {
    env: { ...process.env, LIFECYCLE_REPO: REPO, TIDE_DB_PATH: dbPath, TIDE_TASK_LEDGER_DISABLED: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (b) => { stdout += b.toString(); });
  child.stderr.on("data", (b) => { stderr += b.toString(); });

  // wait for the claim to exist before killing it (the real race in the bug)
  let sawClaim = false;
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`child never claimed:\n${stdout}\n${stderr}`)), 20_000);
      const tick = setInterval(() => {
        if (stdout.includes("HOLDING") || stdout.includes("CLAIM_FAILED")) {
          clearInterval(tick);
          clearTimeout(t);
          sawClaim = true;
          resolve();
        }
      }, 25);
    });
  } catch (err) {
    child.kill("SIGKILL"); // never leave a stray runner holding a tmp ledger
    throw err;
  }
  assert.equal(sawClaim, true, `child claimed first: ${stdout} ${stderr}`);

  const killedAt = Date.now();
  // Attach BEFORE the signal: a fast child can exit inside kill() and the event
  // would be lost, hanging the test on a promise that never settles.
  const exited = new Promise((resolve) => child.on("exit", (c, sig) => resolve({ c, sig })));
  child.kill("SIGTERM");
  const { c: code } = await exited;
  assert.equal(code, 143, `SIGTERM exit code (stdout=${stdout} stderr=${stderr})`);

  // The claim must be gone the moment the process is.
  const m = await import("../lib/wave-ledger.js");
  m.configureWaveLedgerDb(dbPath);
  const task = m.getTask("bl-killed");
  assert.equal(task.status, "ready", "interrupted lands re-runnable, not done/failed");
  const del = m.deleteTask("bl-killed");
  assert.equal(del.ok, true, `no active claim left behind (got ${del.code})`);
  assert.ok(Date.now() - killedAt < 5000, "release within the 5s budget");
});

test("SIGHUP (dying shell) releases every held claim and exits 129", () => {
  // A lane launched with `&` and no nohup receives SIGHUP when its shell exits.
  // Before this hook that killed the runner with claims held AND the wave open,
  // so the next dispatch on the same fleet was refused (2026-12-11).
  const settle = fakeSettle();
  const claims = createClaimReleaser({ settle });
  const proc = fakeProc();
  let closed = 0;
  installExitClaimRelease({ proc, claims, closeSessions: () => { closed += 1; }, log: { warn() {} } });

  claims.hold("bl-a", "backlog-doubao");
  proc.emit("SIGHUP");

  assert.deepEqual(settle.calls.map((c) => c.taskId), ["bl-a"]);
  assert.equal(closed, 1, "closeSessions (budget + wave) must run on SIGHUP too");
  assert.deepEqual(proc.exits, [129]);
  assert.deepEqual(claims.held(), []);
});
