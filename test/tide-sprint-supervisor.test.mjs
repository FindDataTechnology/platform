import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const SUPERVISOR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../scripts/tide-sprint-supervisor.mjs");

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function waitFor(fn, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      let value = null;
      try { value = fn(); } catch { /* keep waiting */ }
      if (value) { clearInterval(timer); resolve(value); return; }
      if (Date.now() - started > timeoutMs) { clearInterval(timer); reject(new Error("timed out waiting")); }
    }, 50);
  });
}

test("tide-sprint-supervisor runs one loop, writes heartbeat, and idles in tide mode", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tide-sprint-sup-"));
  const dispatch = path.join(root, "dispatch");
  const store = path.join(root, "store");
  const repo = path.join(root, "repo");
  const fakeCli = path.join(root, "fake-facet.mjs");
  fs.mkdirSync(dispatch, { recursive: true });
  fs.mkdirSync(store, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(fakeCli, `import fs from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
const get = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const id = get("--id");
const dir = get("--dir") || process.env.FACET_SPRINT_DIR;
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, id + ".json"), JSON.stringify({ schema: "facet-sprint/1", sprintId: id, status: "integrated", packets: [], cleanup: { pending: 0, scheduled: 1, started: 1, completed: 1, failed: 0, timedOut: 0 } }));
fs.appendFileSync(process.env.FAKE_ARGS_LOG, JSON.stringify(args) + "\\n");
setTimeout(() => {
  console.log(JSON.stringify({ ok: true, mode: "loop", sprintId: id, ran: 0, skipped: true, reason: "no runnable packets", stats: { total: 0, byStatus: {} } }));
  process.exit(0);
}, 5600);
`, "utf8");
  const argsLog = path.join(root, "args.log");
  let child = null;
  try {
    child = spawn(process.execPath, [SUPERVISOR], {
      env: {
        ...process.env,
        TIDE_DRIVE_REPO: repo,
        TIDE_DISPATCH_DIR: dispatch,
        FACET_SPRINT_DIR: store,
        TIDE_FACET_CLI: fakeCli,
        TIDE_SPRINT_SUPERVISOR_INTERVAL: "1",
        FACET_SPRINT_MIN_FREE_MB: "0",
        FAKE_ARGS_LOG: argsLog,
      },
      stdio: ["ignore", "ignore", "ignore"],
    });
    const hb = await waitFor(() => {
      try { return JSON.parse(fs.readFileSync(path.join(dispatch, "sprint.heartbeat"), "utf8")); } catch { return null; }
    });
    assert.equal(hb.mode, "sprint");
    assert.equal(hb.devMode, "fast-sprint");
    await waitFor(() => {
      try { return fs.readFileSync(argsLog, "utf8").trim().split("\n").length >= 1; } catch { return false; }
    });
    const firstArgs = JSON.parse(fs.readFileSync(argsLog, "utf8").trim().split("\n")[0]);
    assert.ok(firstArgs.includes("loop"));
    assert.ok(firstArgs.includes("--mode"));
    assert.equal(firstArgs[firstArgs.indexOf("--mode") + 1], "fast-sprint");
    assert.ok(firstArgs.includes("--auto-integrate"));
    assert.ok(firstArgs.includes("--auto-land"));
    assert.ok(firstArgs.includes("--include-changes"));
    assert.ok(firstArgs.includes("--capacity"));
    assert.equal(firstArgs[firstArgs.indexOf("--capacity") + 1], "18");
    const withCleanup = await waitFor(() => {
      try {
        const cur = JSON.parse(fs.readFileSync(path.join(dispatch, "sprint.heartbeat"), "utf8"));
        return cur.phase === "running" && cur.record?.cleanup?.completed === 1 && cur.cleanup?.completed === 1 ? cur : null;
      } catch { return null; }
    }, 8000);
    assert.equal(withCleanup.record.cleanup.pending, 0);

    // Switch to tide mode: supervisor must stop spawning new sprints.
    fs.writeFileSync(path.join(dispatch, "pump-mode"), "tide\n", "utf8");
    await waitFor(() => {
      try {
        const cur = JSON.parse(fs.readFileSync(path.join(dispatch, "sprint.heartbeat"), "utf8"));
        return cur.mode === "tide" && cur.phase === "idle_mode";
      } catch { return false; }
    }, 12000);
    await new Promise((resolve) => setTimeout(resolve, 1300));
    assert.equal(fs.readFileSync(argsLog, "utf8").trim().split("\n").length, 1, "no new sprint spawned in tide mode");
  } finally {
    if (child && child.pid) {
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const runnerState = (() => { try { return JSON.parse(fs.readFileSync(path.join(dispatch, "sprint-runner.json"), "utf8")); } catch { return null; } })();
    if (runnerState?.pid && pidAlive(runnerState.pid)) { try { process.kill(runnerState.pid, "SIGTERM"); } catch { /* ignore */ } }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("tide-sprint-supervisor rotates past an interrupted-only sprint into a fresh batch", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tide-sprint-sup-rotate-"));
  const dispatch = path.join(root, "dispatch");
  const store = path.join(root, "store");
  const repo = path.join(root, "repo");
  const fakeCli = path.join(root, "fake-facet.mjs");
  fs.mkdirSync(dispatch, { recursive: true });
  fs.mkdirSync(store, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(store, "old-interrupted.json"), JSON.stringify({
    schema: "facet-sprint/1",
    sprintId: "old-interrupted",
    status: "partially_integrated",
    packets: [{ id: "pkt-001", status: "interrupted", candidateId: "story:alpha:one" }],
    stats: { total: 1, byStatus: { interrupted: 1 } },
  }), "utf8");
  fs.writeFileSync(fakeCli, `import fs from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
const get = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const id = get("--id");
const dir = get("--dir") || process.env.FACET_SPRINT_DIR;
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, id + ".json"), JSON.stringify({ schema: "facet-sprint/1", sprintId: id, status: "running", packets: [{ id: "pkt-001", status: "queued" }] }));
fs.appendFileSync(process.env.FAKE_ARGS_LOG, JSON.stringify(args) + "\\n");
console.log(JSON.stringify({ ok: true, mode: "loop", sprintId: id, ran: 0, planned: { total: 1, byStatus: { queued: 1 } }, stats: { total: 1, byStatus: { queued: 1 } } }));
`, "utf8");
  const argsLog = path.join(root, "args.log");
  let child = null;
  try {
    child = spawn(process.execPath, [SUPERVISOR], {
      env: {
        ...process.env,
        TIDE_DRIVE_REPO: repo,
        TIDE_DISPATCH_DIR: dispatch,
        FACET_SPRINT_DIR: store,
        TIDE_FACET_CLI: fakeCli,
        TIDE_SPRINT_SUPERVISOR_INTERVAL: "1",
        FACET_SPRINT_MIN_FREE_MB: "0",
        TIDE_DEV_MODE: "auto",
        FAKE_ARGS_LOG: argsLog,
      },
      stdio: ["ignore", "ignore", "ignore"],
    });
    const hbAuto = await waitFor(() => {
      try {
        const cur = JSON.parse(fs.readFileSync(path.join(dispatch, "sprint.heartbeat"), "utf8"));
        return cur.devMode === "auto" ? cur : null;
      } catch { return null; }
    });
    assert.equal(hbAuto.devMode, "auto");
    await waitFor(() => {
      try { return fs.readFileSync(argsLog, "utf8").trim().split("\n").length >= 1; } catch { return false; }
    });
    const firstArgs = JSON.parse(fs.readFileSync(argsLog, "utf8").trim().split("\n")[0]);
    const id = firstArgs[firstArgs.indexOf("--id") + 1];
    assert.equal(firstArgs[firstArgs.indexOf("--mode") + 1], "auto", "auto selector must pass through to sprint loop");
    assert.notEqual(id, "old-interrupted", "interrupted-only sprint must not pin the pump");
    assert.match(id, /^sprint-\d{8}-\d{6}/);
    assert.ok(firstArgs.includes("--include-changes"));
  } finally {
    if (child && child.pid) {
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const runnerState = (() => { try { return JSON.parse(fs.readFileSync(path.join(dispatch, "sprint-runner.json"), "utf8")); } catch { return null; } })();
    if (runnerState?.pid && pidAlive(runnerState.pid)) { try { process.kill(runnerState.pid, "SIGTERM"); } catch { /* ignore */ } }
    fs.rmSync(root, { recursive: true, force: true });
  }
});
