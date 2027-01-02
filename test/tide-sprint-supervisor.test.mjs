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
    assert.ok(!firstArgs.includes("--auto-land"), "supervisor must not pass removed --auto-land");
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

test("tide-sprint-supervisor fills tail slots with an overlapping successor sprint", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tide-sprint-sup-overlap-"));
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
const cap = Number(get("--capacity") || 18);
const dir = get("--dir") || process.env.FACET_SPRINT_DIR;
fs.mkdirSync(dir, { recursive: true });
const packets = cap >= 18
  ? [{ id: "pkt-001", status: "running" }, { id: "pkt-002", status: "running" }]
  : Array.from({ length: cap }, (_, i) => ({ id: "pkt-" + String(i + 1).padStart(3, "0"), status: "queued" }));
fs.writeFileSync(path.join(dir, id + ".json"), JSON.stringify({ schema: "facet-sprint/1", sprintId: id, status: "running", packets }));
fs.appendFileSync(process.env.FAKE_ARGS_LOG, JSON.stringify(args) + "\\n");
setTimeout(() => process.exit(0), 12000);
`, "utf8");
  const argsLog = path.join(root, "args.log");
  let child = null;
  const killRunners = () => {
    for (const file of ["sprint-runners.json", "sprint-runner.json"]) {
      try {
        const data = JSON.parse(fs.readFileSync(path.join(dispatch, file), "utf8"));
        const pids = Array.isArray(data?.runners) ? data.runners.map((r) => r.pid) : [data?.pid];
        for (const pid of pids) {
          if (pid && pidAlive(Number(pid))) { try { process.kill(Number(pid), "SIGTERM"); } catch { /* ignore */ } }
        }
      } catch { /* ignore */ }
    }
  };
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
        TIDE_SPRINT_SYNC_BEFORE_PLAN: "0",
        FAKE_ARGS_LOG: argsLog,
      },
      stdio: ["ignore", "ignore", "ignore"],
    });
    await waitFor(() => {
      try { return fs.readFileSync(argsLog, "utf8").trim().split("\n").length >= 2; } catch { return false; }
    }, 8000);
    const calls = fs.readFileSync(argsLog, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const caps = calls.map((a) => Number(a[a.indexOf("--capacity") + 1]));
    assert.equal(caps[0], 18);
    assert.equal(caps[1], 16, "successor capacity must be the free tail slots (18 - 2 running)");
    assert.notEqual(calls[0][calls[0].indexOf("--id") + 1], calls[1][calls[1].indexOf("--id") + 1]);
    const hb = await waitFor(() => {
      try {
        const cur = JSON.parse(fs.readFileSync(path.join(dispatch, "sprint.heartbeat"), "utf8"));
        return cur.activeRunners?.length === 2 && cur.totalLoad === 18 && cur.freeSlots === 0 ? cur : null;
      } catch { return null; }
    }, 8000);
    assert.equal(hb.activeRunners.length, 2);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.equal(fs.readFileSync(argsLog, "utf8").trim().split("\n").length, 2, "no third runner once all 18 slots are accounted for");
  } finally {
    if (child && child.pid) {
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    killRunners();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("tide-sprint-supervisor schedules multiple pinned-mode workstreams in parallel", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tide-sprint-sup-ws-"));
  const dispatch = path.join(root, "dispatch");
  const store = path.join(root, "store");
  const repo = path.join(root, "repo");
  const wsDir = path.join(dispatch, "workstreams");
  const fakeCli = path.join(root, "fake-facet.mjs");
  fs.mkdirSync(wsDir, { recursive: true });
  fs.mkdirSync(store, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  for (const [id, mode, strategy] of [["tdd-a", "tdd", "per-item"], ["fast-b", "fast-sprint", "batch"]]) {
    fs.writeFileSync(path.join(wsDir, `${id}.json`), JSON.stringify({
      schema: "tide-workstream/1",
      id,
      name: id,
      repo,
      mode,
      strategy,
      label: strategy === "per-item" ? "TDD 循环" : "Sprint",
      maxSlots: strategy === "per-item" ? 1 : 18,
      maxItems: strategy === "per-item" ? 1 : 18,
      ...(id === "tdd-a" ? { verifyCommand: "npm test" } : {}),
      scope: { blueprint: "alpha", domain: null, includeChanges: false },
      status: "active",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }), "utf8");
  }
  fs.writeFileSync(fakeCli, `import fs from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
const get = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const id = get("--id");
const dir = get("--dir") || process.env.FACET_SPRINT_DIR;
fs.appendFileSync(process.env.FAKE_ARGS_LOG, JSON.stringify(args) + "\\n");
if (args[0] === "workstream" && args[1] === "tick") {
  const runId = "run-" + id;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, runId + ".json"), JSON.stringify({ schema: "facet-sprint/1", sprintId: runId, workstreamId: id, runKind: id.startsWith("tdd") ? "item" : "sprint", modeLabel: id.startsWith("tdd") ? "TDD 循环" : "Sprint", mode: id.startsWith("tdd") ? "tdd" : "fast-sprint", status: "running", packets: [{ id: "pkt-001", status: "queued" }] }));
  console.log(JSON.stringify({ ok: true, workstreamId: id, planned: true, created: [{ runId, mode: id.startsWith("tdd") ? "tdd" : "fast-sprint", capacity: id.startsWith("tdd") ? 1 : 18, total: 1 }], activeRuns: [runId] }));
  process.exit(0);
}
if (args[0] === "sprint" && args[1] === "loop") {
  setTimeout(() => process.exit(0), 10000);
} else {
  process.exit(0);
}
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
        TIDE_SPRINT_SYNC_BEFORE_PLAN: "0",
        TIDE_SPRINT_VERIFY_COMMAND: "echo global",
        FAKE_ARGS_LOG: argsLog,
      },
      stdio: ["ignore", "ignore", "ignore"],
    });
    const hb = await waitFor(() => {
      try {
        const cur = JSON.parse(fs.readFileSync(path.join(dispatch, "sprint.heartbeat"), "utf8"));
        return cur.workstreamMode && Array.isArray(cur.workstreams) && cur.workstreams.length === 2 && cur.runners?.length === 2 ? cur : null;
      } catch { return null; }
    }, 8000);
    assert.equal(hb.phase, "running");
    assert.equal(hb.workstreams.length, 2);
    assert.equal(hb.runners.length, 2);
    assert.deepEqual(hb.workstreams.map((w) => w.id).sort(), ["fast-b", "tdd-a"]);
    await waitFor(() => {
      try {
        const current = fs.readFileSync(argsLog, "utf8").trim().split("\n").map((l) => JSON.parse(l));
        return current.filter((a) => a[0] === "sprint" && a[1] === "loop").length >= 2;
      } catch { return false; }
    }, 5000);
    const lines = fs.readFileSync(argsLog, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const loops = lines.filter((a) => a[0] === "sprint" && a[1] === "loop");
    assert.equal(loops.length, 2);
    assert.deepEqual(loops.map((a) => a[a.indexOf("--workstream-id") + 1]).sort(), ["fast-b", "tdd-a"]);
    const tddLoop = loops.find((a) => a.includes("tdd-a"));
    assert.equal(tddLoop[tddLoop.indexOf("--mode") + 1], "tdd");
    assert.equal(tddLoop[tddLoop.indexOf("--capacity") + 1], "1");
    assert.equal(tddLoop[tddLoop.indexOf("--limit") + 1], "1");
    assert.equal(tddLoop[tddLoop.indexOf("--verify-command") + 1], "npm test");
    assert.ok(!tddLoop.includes("--include-changes"), "scoped workstreams do not scan repo-wide changes by default");
    const fastLoop = loops.find((a) => a.includes("fast-b"));
    assert.equal(fastLoop[fastLoop.indexOf("--capacity") + 1], "18");
    assert.equal(fastLoop[fastLoop.indexOf("--verify-command") + 1], "echo global");
    assert.equal(hb.workstreams.find((w) => w.id === "tdd-a").verifyCommand, "npm test");
    assert.equal(hb.workstreams.find((w) => w.id === "fast-b").verifyCommand, null);
    const runnersRaw = JSON.parse(fs.readFileSync(path.join(dispatch, "workstream-runners.json"), "utf8"));
    assert.equal(runnersRaw.runners.length, 2);
  } finally {
    if (child && child.pid) {
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    try {
      const runnersRaw = JSON.parse(fs.readFileSync(path.join(dispatch, "workstream-runners.json"), "utf8"));
      for (const r of runnersRaw.runners ?? []) {
        if (r.pid && pidAlive(r.pid)) { try { process.kill(r.pid, "SIGTERM"); } catch { /* ignore */ } }
      }
    } catch { /* ignore */ }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("tide-sprint-supervisor ticks a batch workstream once the active run's queue drains, so freed slots refill", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tide-sprint-sup-batch-refill-"));
  const dispatch = path.join(root, "dispatch");
  const store = path.join(root, "store");
  const repo = path.join(root, "repo");
  const wsDir = path.join(dispatch, "workstreams");
  const fakeCli = path.join(root, "fake-facet.mjs");
  fs.mkdirSync(wsDir, { recursive: true });
  fs.mkdirSync(store, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(wsDir, "fast-refill.json"), JSON.stringify({
    schema: "tide-workstream/1",
    id: "fast-refill",
    name: "fast-refill",
    repo,
    mode: "fast-sprint",
    strategy: "batch",
    label: "Sprint",
    maxSlots: 18,
    maxItems: 54,
    scope: { blueprint: "alpha", domain: null, includeChanges: false },
    status: "active",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }), "utf8");
  // The active batch run has drained its own queue: one packet still running.
  fs.writeFileSync(path.join(store, "run-existing.json"), JSON.stringify({
    schema: "facet-sprint/1",
    sprintId: "run-existing",
    workstreamId: "fast-refill",
    runKind: "sprint",
    mode: "fast-sprint",
    status: "running",
    packets: [{ id: "pkt-001", status: "running" }],
  }), "utf8");
  fs.writeFileSync(fakeCli, `import fs from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
const get = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const id = get("--id");
const dir = get("--dir") || process.env.FACET_SPRINT_DIR;
fs.appendFileSync(process.env.FAKE_ARGS_LOG, JSON.stringify(args) + "\\n");
if (args[0] === "workstream" && args[1] === "tick") {
  const runId = "run-refill-1";
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, runId + ".json"), JSON.stringify({ schema: "facet-sprint/1", sprintId: runId, workstreamId: id, runKind: "sprint", mode: "fast-sprint", status: "running", packets: [{ id: "pkt-001", status: "queued" }] }));
  console.log(JSON.stringify({ ok: true, workstreamId: id, planned: true, created: [{ runId, mode: "fast-sprint", capacity: 18, total: 1 }], activeRuns: ["run-existing", runId] }));
  process.exit(0);
}
if (args[0] === "sprint" && args[1] === "loop") {
  setTimeout(() => process.exit(0), 10000);
} else {
  process.exit(0);
}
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
        TIDE_SPRINT_SYNC_BEFORE_PLAN: "0",
        // 夹具模拟一台 18 槽位的主机（maxSlots=18）：槽位总量归 FACET 后要显式声明，
        // 否则会按真实开发机硬件上限（8 核 8GB → 12）裁剪，这一条 run 自己就占满额度。
        FACET_SLOT_TOTAL: "18",
        FAKE_ARGS_LOG: argsLog,
      },
      stdio: ["ignore", "ignore", "ignore"],
    });
    await waitFor(() => {
      try {
        return fs.readFileSync(argsLog, "utf8").split("\n").some((l) => {
          const a = JSON.parse(l);
          return a[0] === "workstream" && a[1] === "tick" && a.includes("fast-refill");
        });
      } catch { return false; }
    }, 8000);
    await waitFor(() => {
      try {
        return fs.readFileSync(argsLog, "utf8").split("\n").some((l) => {
          const a = JSON.parse(l);
          return a[0] === "sprint" && a[1] === "loop" && a.includes("run-refill-1");
        });
      } catch { return false; }
    }, 8000);
    const lines = fs.readFileSync(argsLog, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(lines.filter((a) => a[0] === "workstream" && a[1] === "tick" && a.includes("fast-refill")).length, 1, "ticks once the drained run is seen; a queued successor stops further ticks");
    const refillLoop = lines.find((a) => a[0] === "sprint" && a[1] === "loop" && a.includes("run-refill-1"));
    assert.equal(refillLoop[refillLoop.indexOf("--capacity") + 1], "18");
  } finally {
    if (child && child.pid) {
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    try {
      const runnersRaw = JSON.parse(fs.readFileSync(path.join(dispatch, "workstream-runners.json"), "utf8"));
      for (const r of runnersRaw.runners ?? []) {
        if (r.pid && pidAlive(r.pid)) { try { process.kill(r.pid, "SIGTERM"); } catch { /* ignore */ } }
      }
    } catch { /* ignore */ }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("tide-sprint-supervisor sweeps finished runs and merged worktrees and records maintenance in the heartbeat", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tide-sprint-sup-maint-"));
  const dispatch = path.join(root, "dispatch");
  const store = path.join(root, "store");
  const repo = path.join(root, "repo");
  const wsDir = path.join(dispatch, "workstreams");
  const wtRoot = path.join(root, "finddata");
  const fakeCli = path.join(root, "fake-facet.mjs");
  fs.mkdirSync(wsDir, { recursive: true });
  fs.mkdirSync(store, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(wtRoot, { recursive: true });
  fs.writeFileSync(path.join(wsDir, "ws-maint.json"), JSON.stringify({
    schema: "tide-workstream/1",
    id: "ws-maint",
    name: "ws-maint",
    repo,
    mode: "fast-sprint",
    strategy: "batch",
    label: "Sprint",
    maxSlots: 18,
    maxItems: 18,
    scope: { blueprint: "alpha", domain: null, includeChanges: false },
    status: "active",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }), "utf8");
  fs.writeFileSync(fakeCli, `import fs from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
const get = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
fs.appendFileSync(process.env.FAKE_ARGS_LOG, JSON.stringify(args) + "\\n");
if (args[0] === "sprint" && args[1] === "cleanup") {
  console.log(JSON.stringify({ ok: true, removed: 4, skipped: 2, prunedBranches: 3 }));
  process.exit(0);
}
if (args[0] === "sprint" && args[1] === "worktree") {
  console.log(JSON.stringify({ ok: true, command: "worktree gc", removed: [{ path: "/tmp/x" }], candidates: [{}, {}], skipped: { dirty: 1 } }));
  process.exit(0);
}
const id = get("--id");
const dir = get("--dir") || process.env.FACET_SPRINT_DIR;
if (args[0] === "workstream" && args[1] === "tick") {
  const runId = "run-" + id;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, runId + ".json"), JSON.stringify({ schema: "facet-sprint/1", sprintId: runId, workstreamId: id, runKind: "sprint", mode: "fast-sprint", status: "running", packets: [{ id: "pkt-001", status: "queued" }] }));
  console.log(JSON.stringify({ ok: true, workstreamId: id, planned: true, created: [{ runId, mode: "fast-sprint", capacity: 18, total: 1 }], activeRuns: [runId] }));
  process.exit(0);
}
if (args[0] === "sprint" && args[1] === "loop") {
  setTimeout(() => process.exit(0), 10000);
} else {
  process.exit(0);
}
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
        TIDE_SPRINT_SYNC_BEFORE_PLAN: "0",
        FACET_WORKTREE_GC_ROOT: wtRoot,
        FAKE_ARGS_LOG: argsLog,
      },
      stdio: ["ignore", "ignore", "ignore"],
    });
    const hb = await waitFor(() => {
      try {
        const cur = JSON.parse(fs.readFileSync(path.join(dispatch, "sprint.heartbeat"), "utf8"));
        return cur.workstreamMode && cur.maintenance?.lastRunGc?.ok === true && cur.maintenance?.lastWorktreeGc?.ok === true ? cur : null;
      } catch { return null; }
    }, 10000);
    assert.equal(hb.maintenance.lastRunGc.removed, 4);
    assert.equal(hb.maintenance.lastRunGc.skipped, 2);
    assert.equal(hb.maintenance.lastRunGc.prunedBranches, 3);
    assert.equal(hb.maintenance.lastWorktreeGc.removed, 1);
    assert.equal(hb.maintenance.lastWorktreeGc.candidates, 2);
    assert.equal(typeof hb.maintenance.lastRunGcAt, "number");
    assert.equal(typeof hb.maintenance.lastWorktreeGcAt, "number");
    const lines = fs.readFileSync(argsLog, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const cleanup = lines.find((a) => a[0] === "sprint" && a[1] === "cleanup");
    assert.deepEqual(cleanup, ["sprint", "cleanup", "--all-sprints", "--dir", store, "--prune-branches"]);
    const wtGc = lines.find((a) => a[0] === "sprint" && a[1] === "worktree");
    assert.equal(wtGc[2], "gc");
    assert.equal(wtGc[wtGc.indexOf("--root") + 1], wtRoot);
    assert.ok(wtGc.includes("--apply"), "scheduled worktree gc applies, not just reports");
    assert.ok(wtGc.includes("--json"));
    assert.equal(wtGc[wtGc.indexOf("--protect") + 1], [repo, path.join(os.homedir(), "finddata", "paas-snap-wt")].join(path.delimiter));
    // Intervals throttle the sweeps: no repeat within the same window.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const later = fs.readFileSync(argsLog, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(later.filter((a) => a[0] === "sprint" && a[1] === "cleanup").length, 1, "run sweep is throttled by its interval");
    assert.equal(later.filter((a) => a[0] === "sprint" && a[1] === "worktree").length, 1, "worktree sweep is throttled by its interval");
  } finally {
    if (child && child.pid) {
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    try {
      const runnersRaw = JSON.parse(fs.readFileSync(path.join(dispatch, "workstream-runners.json"), "utf8"));
      for (const r of runnersRaw.runners ?? []) {
        if (r.pid && pidAlive(r.pid)) { try { process.kill(r.pid, "SIGTERM"); } catch { /* ignore */ } }
      }
    } catch { /* ignore */ }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("tide-sprint-supervisor self-heals low disk by sweeping runs and merged worktrees before pausing", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tide-sprint-sup-lowdisk-"));
  const dispatch = path.join(root, "dispatch");
  const store = path.join(root, "store");
  const repo = path.join(root, "repo");
  const wsDir = path.join(dispatch, "workstreams");
  const wtRoot = path.join(root, "finddata");
  const fakeCli = path.join(root, "fake-facet.mjs");
  fs.mkdirSync(wsDir, { recursive: true });
  fs.mkdirSync(store, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(wtRoot, { recursive: true });
  fs.writeFileSync(path.join(wsDir, "ws-lowdisk.json"), JSON.stringify({
    schema: "tide-workstream/1",
    id: "ws-lowdisk",
    name: "ws-lowdisk",
    repo,
    mode: "fast-sprint",
    strategy: "batch",
    label: "Sprint",
    maxSlots: 18,
    maxItems: 18,
    scope: { blueprint: "alpha", domain: null, includeChanges: false },
    status: "active",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }), "utf8");
  fs.writeFileSync(fakeCli, `import fs from "node:fs";
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_ARGS_LOG, JSON.stringify(args) + "\\n");
if (args[0] === "sprint" && args[1] === "cleanup") {
  console.log(JSON.stringify({ ok: true, removed: 5, skipped: 1, prunedBranches: 2 }));
  process.exit(0);
}
if (args[0] === "sprint" && args[1] === "worktree") {
  console.log(JSON.stringify({ ok: true, command: "worktree gc", removed: [{ path: "/tmp/x" }], candidates: [{}], skipped: { young: 1 } }));
  process.exit(0);
}
console.log(JSON.stringify({ ok: false, error: "unexpected command" }));
process.exit(1);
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
        FACET_SPRINT_MIN_FREE_MB: "999999999",
        TIDE_SPRINT_SYNC_BEFORE_PLAN: "0",
        FACET_WORKTREE_GC_ROOT: wtRoot,
        // Never due on the periodic clock: the low-disk branch must force the sweeps itself.
        FACET_RUN_GC_INTERVAL_MS: "9000000000000000",
        FACET_WORKTREE_GC_INTERVAL_MS: "9000000000000000",
        FAKE_ARGS_LOG: argsLog,
      },
      stdio: ["ignore", "ignore", "ignore"],
    });
    const hb = await waitFor(() => {
      try {
        const cur = JSON.parse(fs.readFileSync(path.join(dispatch, "sprint.heartbeat"), "utf8"));
        return cur.phase === "paused_low_disk" && cur.workstreamMode ? cur : null;
      } catch { return null; }
    }, 10000);
    assert.equal(hb.needMb, 999999999);
    assert.ok(typeof hb.freeMb === "number" && hb.freeMb < hb.needMb);
    assert.equal(hb.maintenance.lastRunGc.reason, "low_disk");
    assert.equal(hb.maintenance.lastRunGc.removed, 5);
    assert.equal(hb.maintenance.lastRunGc.prunedBranches, 2);
    assert.equal(hb.maintenance.lastWorktreeGc.reason, "low_disk");
    assert.equal(hb.maintenance.lastWorktreeGc.removed, 1);
    const lines = fs.readFileSync(argsLog, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(lines.length, 2, JSON.stringify(lines));
    assert.deepEqual(lines[0], ["sprint", "cleanup", "--all-sprints", "--dir", store, "--prune-branches"]);
    assert.equal(lines[1][0], "sprint");
    assert.equal(lines[1][1], "worktree");
    assert.equal(lines[1][2], "gc");
    assert.ok(lines[1].includes("--apply"));
    assert.equal(lines[1][lines[1].indexOf("--root") + 1], wtRoot);
    assert.ok(!lines.some((a) => a[0] === "workstream" || (a[0] === "sprint" && a[1] === "loop")), "no work is dispatched while disk stays low");
  } finally {
    if (child && child.pid) {
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    try {
      const runnersRaw = JSON.parse(fs.readFileSync(path.join(dispatch, "workstream-runners.json"), "utf8"));
      for (const r of runnersRaw.runners ?? []) {
        if (r.pid && pidAlive(r.pid)) { try { process.kill(r.pid, "SIGTERM"); } catch { /* ignore */ } }
      }
    } catch { /* ignore */ }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("tide-sprint-supervisor keeps ticking workstreams while slow maintenance runs in the background", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tide-sprint-sup-async-gc-"));
  const dispatch = path.join(root, "dispatch");
  const store = path.join(root, "store");
  const repo = path.join(root, "repo");
  const wsDir = path.join(dispatch, "workstreams");
  const wtRoot = path.join(root, "finddata");
  const fakeCli = path.join(root, "fake-facet.mjs");
  fs.mkdirSync(wsDir, { recursive: true });
  fs.mkdirSync(store, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(wtRoot, { recursive: true });
  fs.writeFileSync(path.join(wsDir, "ws-slow.json"), JSON.stringify({
    schema: "tide-workstream/1",
    id: "ws-slow",
    name: "ws-slow",
    repo,
    mode: "fast-sprint",
    strategy: "batch",
    label: "Sprint",
    maxSlots: 4,
    maxItems: 4,
    scope: { blueprint: "alpha", domain: null, includeChanges: false },
    status: "active",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }), "utf8");
  fs.writeFileSync(fakeCli, `import fs from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
const get = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const note = (phase) => fs.appendFileSync(process.env.FAKE_EVENTS_LOG, JSON.stringify({ phase, args, at: Date.now() }) + "\\n");
note("start");
if (args[0] === "sprint" && args[1] === "cleanup") {
  setTimeout(() => { note("end"); console.log(JSON.stringify({ ok: true, removed: 2, skipped: 1, prunedBranches: 1 })); process.exit(0); }, 5000);
} else if (args[0] === "sprint" && args[1] === "worktree") {
  setTimeout(() => { note("end"); console.log(JSON.stringify({ ok: true, command: "worktree gc", removed: [], candidates: [] })); process.exit(0); }, 5000);
} else if (args[0] === "workstream" && args[1] === "tick") {
  const id = get("--id");
  const runId = "run-" + id + "-" + Date.now();
  const dir = process.env.FACET_SPRINT_DIR;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, runId + ".json"), JSON.stringify({ schema: "facet-sprint/1", sprintId: runId, workstreamId: id, runKind: "sprint", mode: "fast-sprint", status: "running", packets: [{ id: "pkt-001", status: "queued" }] }));
  note("end");
  console.log(JSON.stringify({ ok: true, workstreamId: id, planned: true, created: [{ runId, mode: "fast-sprint", capacity: 4, total: 1 }], activeRuns: [runId] }));
  process.exit(0);
} else if (args[0] === "sprint" && args[1] === "loop") {
  note("end");
  setTimeout(() => process.exit(0), 15000);
} else {
  note("end");
  process.exit(0);
}
`, "utf8");
  const eventsLog = path.join(root, "events.log");
  let child = null;
  try {
    const startedAt = Date.now();
    child = spawn(process.execPath, [SUPERVISOR], {
      env: {
        ...process.env,
        TIDE_DRIVE_REPO: repo,
        TIDE_DISPATCH_DIR: dispatch,
        FACET_SPRINT_DIR: store,
        TIDE_FACET_CLI: fakeCli,
        TIDE_SPRINT_SUPERVISOR_INTERVAL: "1",
        FACET_SPRINT_MIN_FREE_MB: "0",
        TIDE_SPRINT_SYNC_BEFORE_PLAN: "0",
        FACET_WORKTREE_GC_ROOT: wtRoot,
        FAKE_EVENTS_LOG: eventsLog,
      },
      stdio: ["ignore", "ignore", "ignore"],
    });
    const hb = await waitFor(() => {
      try {
        const cur = JSON.parse(fs.readFileSync(path.join(dispatch, "sprint.heartbeat"), "utf8"));
        return cur.phase === "running" && cur.workstreams?.[0]?.createdNow?.length ? cur : null;
      } catch { return null; }
    }, 6000);
    assert.ok(hb.runners.length >= 1, "workstream runner spawned");
    const events = () => fs.readFileSync(eventsLog, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const tick = events().find((e) => e.phase === "start" && e.args[0] === "workstream" && e.args[1] === "tick");
    assert.ok(tick, "workstream tick ran");
    assert.ok(tick.at - startedAt < 4000, `tick was not blocked behind the slow sweeps (started after ${tick.at - startedAt}ms)`);
    const endedCleanup = events().find((e) => e.phase === "end" && e.args[0] === "sprint" && e.args[1] === "cleanup");
    assert.equal(endedCleanup, undefined, "workstream tick completed while the run sweep was still running");
    // Background sweeps still finish and land in the heartbeat snapshot.
    const done = await waitFor(() => {
      try {
        const cur = JSON.parse(fs.readFileSync(path.join(dispatch, "sprint.heartbeat"), "utf8"));
        return cur.maintenance?.lastRunGc?.ok === true && cur.maintenance?.lastWorktreeGc?.ok === true ? cur : null;
      } catch { return null; }
    }, 14000);
    assert.equal(done.maintenance.lastRunGc.removed, 2);
    assert.equal(done.maintenance.lastWorktreeGc.removed, 0);
  } finally {
    if (child && child.pid) {
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    try {
      const runnersRaw = JSON.parse(fs.readFileSync(path.join(dispatch, "workstream-runners.json"), "utf8"));
      for (const r of runnersRaw.runners ?? []) {
        if (r.pid && pidAlive(r.pid)) { try { process.kill(r.pid, "SIGTERM"); } catch { /* ignore */ } }
      }
    } catch { /* ignore */ }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("tide-sprint-supervisor does not refill a batch workstream whose running packets already fill maxSlots", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tide-sprint-sup-batch-budget-"));
  const dispatch = path.join(root, "dispatch");
  const store = path.join(root, "store");
  const repo = path.join(root, "repo");
  const wsDir = path.join(dispatch, "workstreams");
  const fakeCli = path.join(root, "fake-facet.mjs");
  fs.mkdirSync(wsDir, { recursive: true });
  fs.mkdirSync(store, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(wsDir, "fast-budget.json"), JSON.stringify({
    schema: "tide-workstream/1",
    id: "fast-budget",
    name: "fast-budget",
    repo,
    mode: "fast-sprint",
    strategy: "batch",
    label: "Sprint",
    maxSlots: 2,
    maxItems: 4,
    scope: { blueprint: "alpha", domain: null, includeChanges: false },
    status: "active",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }), "utf8");
  // The active run drained its own queue, but both maxSlots are still busy:
  // the workstream must not get another parallel batch on top.
  fs.writeFileSync(path.join(store, "run-full.json"), JSON.stringify({
    schema: "facet-sprint/1",
    sprintId: "run-full",
    workstreamId: "fast-budget",
    runKind: "sprint",
    mode: "fast-sprint",
    status: "running",
    capacity: 2,
    packets: [{ id: "pkt-001", status: "running" }, { id: "pkt-002", status: "running" }],
  }), "utf8");
  fs.writeFileSync(fakeCli, `import fs from "node:fs";
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_ARGS_LOG, JSON.stringify(args) + "\\n");
if (args[0] === "workstream" && args[1] === "tick") {
  console.log(JSON.stringify({ ok: true, planned: false, created: [], reason: "active_run_exists" }));
  process.exit(0);
}
process.exit(0);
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
        TIDE_SPRINT_SYNC_BEFORE_PLAN: "0",
        FAKE_ARGS_LOG: argsLog,
      },
      stdio: ["ignore", "ignore", "ignore"],
    });
    const hb = await waitFor(() => {
      try {
        const cur = JSON.parse(fs.readFileSync(path.join(dispatch, "sprint.heartbeat"), "utf8"));
        return cur.workstreamMode && cur.workstreams?.length ? cur : null;
      } catch { return null; }
    }, 8000);
    assert.equal(hb.workstreams[0].activeRuns, 1);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const lines = fs.existsSync(argsLog)
      ? fs.readFileSync(argsLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
      : [];
    assert.equal(lines.filter((a) => a[0] === "workstream" && a[1] === "tick").length, 0, "all maxSlots busy -> no new batch refill");
  } finally {
    if (child && child.pid) {
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("tide-sprint-supervisor persists its maintenance clocks so a restart does not re-run the sweeps", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tide-sprint-sup-maint-persist-"));
  const dispatch = path.join(root, "dispatch");
  const store = path.join(root, "store");
  const repo = path.join(root, "repo");
  const wsDir = path.join(dispatch, "workstreams");
  const wtRoot = path.join(root, "finddata");
  const fakeCli = path.join(root, "fake-facet.mjs");
  fs.mkdirSync(wsDir, { recursive: true });
  fs.mkdirSync(store, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(wtRoot, { recursive: true });
  fs.writeFileSync(path.join(wsDir, "ws-maint.json"), JSON.stringify({
    schema: "tide-workstream/1",
    id: "ws-maint",
    name: "ws-maint",
    repo,
    mode: "fast-sprint",
    strategy: "batch",
    label: "Sprint",
    maxSlots: 18,
    maxItems: 18,
    scope: { blueprint: "alpha", domain: null, includeChanges: false },
    status: "active",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }), "utf8");
  fs.writeFileSync(fakeCli, `import fs from "node:fs";
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_ARGS_LOG, JSON.stringify(args) + "\\n");
if (args[0] === "sprint" && args[1] === "cleanup") {
  console.log(JSON.stringify({ ok: true, removed: 1, skipped: 0, prunedBranches: 0 }));
  process.exit(0);
}
if (args[0] === "sprint" && args[1] === "worktree") {
  console.log(JSON.stringify({ ok: true, command: "worktree gc", removed: [], candidates: [], skipped: {} }));
  process.exit(0);
}
if (args[0] === "workstream" && args[1] === "tick") {
  console.log(JSON.stringify({ ok: true, planned: false, created: [], reason: "no_gaps" }));
  process.exit(0);
}
process.exit(0);
`, "utf8");
  const argsLog = path.join(root, "args.log");
  const childEnv = {
    ...process.env,
    TIDE_DRIVE_REPO: repo,
    TIDE_DISPATCH_DIR: dispatch,
    FACET_SPRINT_DIR: store,
    TIDE_FACET_CLI: fakeCli,
    TIDE_SPRINT_SUPERVISOR_INTERVAL: "1",
    FACET_SPRINT_MIN_FREE_MB: "0",
    TIDE_SPRINT_SYNC_BEFORE_PLAN: "0",
    FACET_WORKTREE_GC_ROOT: wtRoot,
    FAKE_ARGS_LOG: argsLog,
  };
  let child = null;
  try {
    child = spawn(process.execPath, [SUPERVISOR], { env: childEnv, stdio: ["ignore", "ignore", "ignore"] });
    const hb1 = await waitFor(() => {
      try {
        const cur = JSON.parse(fs.readFileSync(path.join(dispatch, "sprint.heartbeat"), "utf8"));
        return cur.workstreamMode && cur.maintenance?.lastRunGc?.ok === true && cur.maintenance?.lastWorktreeGc?.ok === true ? cur : null;
      } catch { return null; }
    }, 10000);
    const persisted = JSON.parse(fs.readFileSync(path.join(dispatch, "sprint-supervisor-maintenance.json"), "utf8"));
    assert.equal(persisted.lastRunGcAt, hb1.maintenance.lastRunGcAt);
    assert.equal(persisted.lastWorktreeGcAt, hb1.maintenance.lastWorktreeGcAt);

    // Restart (release switch): the sweeps already ran, so the new supervisor
    // must not block its first ticks on them again.
    const pid1 = child.pid;
    child.kill("SIGTERM");
    await waitFor(() => !pidAlive(pid1), 5000);
    fs.writeFileSync(argsLog, "");
    child = spawn(process.execPath, [SUPERVISOR], { env: childEnv, stdio: ["ignore", "ignore", "ignore"] });
    const child2 = child;
    const hb2 = await waitFor(() => {
      try {
        const cur = JSON.parse(fs.readFileSync(path.join(dispatch, "sprint.heartbeat"), "utf8"));
        return cur.supervisorPid === child2.pid && cur.workstreamMode ? cur : null;
      } catch { return null; }
    }, 10000);
    assert.equal(hb2.maintenance.lastRunGcAt, hb1.maintenance.lastRunGcAt, "run sweep clock survives a restart");
    assert.equal(hb2.maintenance.lastWorktreeGcAt, hb1.maintenance.lastWorktreeGcAt, "worktree sweep clock survives a restart");
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const after = fs.readFileSync(argsLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    assert.equal(after.filter((a) => a[0] === "sprint" && a[1] === "cleanup").length, 0, "restart must not re-run the finished-run sweep");
    assert.equal(after.filter((a) => a[0] === "sprint" && a[1] === "worktree").length, 0, "restart must not re-run the worktree sweep");
  } finally {
    if (child && child.pid) {
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("tide-sprint-supervisor ignores stale running packets of a dead orphan sprint when budgeting host slots", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tide-sprint-sup-orphan-"));
  const dispatch = path.join(root, "dispatch");
  const store = path.join(root, "store");
  const repo = path.join(root, "repo");
  const wsDir = path.join(dispatch, "workstreams");
  const fakeCli = path.join(root, "fake-facet.mjs");
  fs.mkdirSync(wsDir, { recursive: true });
  fs.mkdirSync(store, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  // 本机总量只有 4：孤儿的 4 个 stale running 若被算成占用，整机就假饱和。
  fs.writeFileSync(path.join(store, "sprint-orphan.json"), JSON.stringify({
    schema: "facet-sprint/1",
    sprintId: "sprint-orphan",
    status: "running",
    capacity: 4,
    packets: [1, 2, 3, 4].map((n) => ({ id: `pkt-00${n}`, status: "running" })),
  }));
  fs.writeFileSync(path.join(wsDir, "ws-a.json"), JSON.stringify({
    schema: "tide-workstream/1",
    id: "ws-a",
    name: "ws-a",
    repo,
    mode: "fast-sprint",
    strategy: "batch",
    label: "Sprint",
    maxSlots: 4,
    maxItems: 4,
    scope: { blueprint: "alpha", domain: null, includeChanges: false },
    status: "active",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }), "utf8");
  fs.writeFileSync(fakeCli, `import fs from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
const get = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const id = get("--id");
const dir = get("--dir") || process.env.FACET_SPRINT_DIR;
fs.appendFileSync(process.env.FAKE_ARGS_LOG, JSON.stringify(args) + "\\n");
if (args[0] === "workstream" && args[1] === "tick") {
  const runId = "run-" + id;
  fs.writeFileSync(path.join(dir, runId + ".json"), JSON.stringify({ schema: "facet-sprint/1", sprintId: runId, workstreamId: id, mode: "fast-sprint", status: "running", capacity: 4, packets: [{ id: "pkt-001", status: "queued" }] }));
  console.log(JSON.stringify({ ok: true, workstreamId: id, planned: true, created: [{ runId, mode: "fast-sprint", capacity: 4, total: 1 }], activeRuns: [runId] }));
  process.exit(0);
}
if (args[0] === "sprint" && args[1] === "loop") {
  setTimeout(() => process.exit(0), 10000);
} else {
  process.exit(0);
}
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
        TIDE_SPRINT_SYNC_BEFORE_PLAN: "0",
        FACET_SLOT_TOTAL: "4",
        FAKE_ARGS_LOG: argsLog,
      },
      stdio: ["ignore", "ignore", "ignore"],
    });
    const hb = await waitFor(() => {
      try {
        const cur = JSON.parse(fs.readFileSync(path.join(dispatch, "sprint.heartbeat"), "utf8"));
        return cur.workstreamMode && cur.workstreams?.length === 1 && cur.runners?.length === 1 ? cur : null;
      } catch { return null; }
    }, 8000);
    assert.equal(hb.workstreams[0].id, "ws-a");
    assert.ok(!hb.workstreams[0].slotBudgetExhausted, "孤儿的陈旧 running 不该把本机额度算满");
    assert.equal(hb.slotBudget.running, 0, "没有活着 runner 的 run 不算在跑");
    assert.equal(hb.runners[0].workstreamId, "ws-a");
    const lines = fs.readFileSync(argsLog, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.ok(lines.some((a) => a[0] === "workstream" && a[1] === "tick"), "tick 不能被假饱和拦住");
  } finally {
    if (child && child.pid) {
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    try {
      const runnersRaw = JSON.parse(fs.readFileSync(path.join(dispatch, "workstream-runners.json"), "utf8"));
      for (const r of runnersRaw.runners ?? []) {
        if (r.pid && pidAlive(r.pid)) { try { process.kill(r.pid, "SIGTERM"); } catch { /* ignore */ } }
      }
    } catch { /* ignore */ }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("tide-sprint-supervisor honors a workstream runner's harness-unavailable cooldown instead of respawning it", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tide-sprint-sup-ws-cooldown-"));
  const dispatch = path.join(root, "dispatch");
  const store = path.join(root, "store");
  const repo = path.join(root, "repo");
  const wsDir = path.join(dispatch, "workstreams");
  const fakeCli = path.join(root, "fake-facet.mjs");
  fs.mkdirSync(wsDir, { recursive: true });
  fs.mkdirSync(store, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(wsDir, "ws-cool.json"), JSON.stringify({
    schema: "tide-workstream/1",
    id: "ws-cool",
    name: "ws-cool",
    repo,
    mode: "fast-sprint",
    strategy: "batch",
    label: "Sprint",
    maxSlots: 18,
    maxItems: 54,
    scope: { blueprint: "alpha", domain: null, includeChanges: false },
    status: "active",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }), "utf8");
  // 一条还没跑完的 run、此刻没有 runner 在带：正常情况下 supervisor 立刻给它起 loop。
  fs.writeFileSync(path.join(store, "run-cool.json"), JSON.stringify({
    schema: "facet-sprint/1",
    sprintId: "run-cool",
    workstreamId: "ws-cool",
    runKind: "sprint",
    mode: "fast-sprint",
    status: "paused_systemic_acp",
    packets: [{ id: "pkt-001", status: "queued" }],
  }), "utf8");
  fs.writeFileSync(fakeCli, `import fs from "node:fs";
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_ARGS_LOG, JSON.stringify(args) + "\\n");
if (args[0] === "sprint" && args[1] === "loop") {
  // 模拟 doubao 共享 js-service 起不来：一轮里 3 个包 code 3 → harness 级熔断 10 分钟
  console.log(JSON.stringify({ ok: true, mode: "loop", ran: 3, stats: { total: 1, byStatus: { queued: 1 } }, systemicPause: { reason: "harness_unavailable", count: 3, windowMs: 180000, sample: "ACP initialize failed: ACP agent exited (code 3, signal null)", at: Date.now(), harness: "doubao", ruleId: "doubao-runtime-unavailable", harnessReason: "doubao_runtime_unavailable", cooldownMs: 600000 } }));
  setTimeout(() => process.exit(0), 150);
} else {
  process.exit(0);
}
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
        TIDE_SPRINT_SYNC_BEFORE_PLAN: "0",
        FACET_SLOT_TOTAL: "18",
        FAKE_ARGS_LOG: argsLog,
      },
      stdio: ["ignore", "ignore", "ignore"],
    });
    await waitFor(() => {
      try {
        return fs.readFileSync(argsLog, "utf8").split("\n").some((l) => {
          const a = JSON.parse(l);
          return a[0] === "sprint" && a[1] === "loop" && a.includes("run-cool");
        });
      } catch { return false; }
    }, 8000);
    // loop 已在 ~150ms 后退出（带 10 分钟 harness 冷却）。supervisor 的 tick 间隔
    // 最短 5s（TIDE_SPRINT_SUPERVISOR_INTERVAL 最小 5 秒），所以等 7.5 秒覆盖掉
    // 下一次 tick：旧代码在 tick 时冷却（2s）早已过期，会立刻重起第 2 次；正确
    // 行为是冷却期内只起过 1 次。
    await new Promise((resolve) => setTimeout(resolve, 7500));
    const lines = fs.readFileSync(argsLog, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const loops = lines.filter((a) => a[0] === "sprint" && a[1] === "loop" && a.includes("run-cool"));
    assert.equal(loops.length, 1, "harness_unavailable 的 10 分钟冷却期内不得重起 workstream runner");
    // 冷却必须落盘（runtime 滚版 / launchd 重起 supervisor 后 state 内存清空，
    // 观测到 2027-01-02 01:24 滚版后冷却被无视、立刻又起一轮）。
    const cdFile = path.join(dispatch, "sprint-supervisor-cooldown.json");
    const cd = JSON.parse(fs.readFileSync(cdFile, "utf8"));
    assert.ok(cd.workstreamCooldown["ws-cool"] > Date.now() + 5 * 60 * 1000, "10 分钟冷却必须写进 sprint-supervisor-cooldown.json");
    // 重启 supervisor：冷却从磁盘读回，tick 一轮后也不得重起。
    try { child.kill("SIGTERM"); } catch { /* ignore */ }
    await new Promise((resolve) => setTimeout(resolve, 150));
    child = spawn(process.execPath, [SUPERVISOR], {
      env: {
        ...process.env,
        TIDE_DRIVE_REPO: repo,
        TIDE_DISPATCH_DIR: dispatch,
        FACET_SPRINT_DIR: store,
        TIDE_FACET_CLI: fakeCli,
        TIDE_SPRINT_SUPERVISOR_INTERVAL: "1",
        FACET_SPRINT_MIN_FREE_MB: "0",
        TIDE_SPRINT_SYNC_BEFORE_PLAN: "0",
        FACET_SLOT_TOTAL: "18",
        FAKE_ARGS_LOG: argsLog,
      },
      stdio: ["ignore", "ignore", "ignore"],
    });
    await new Promise((resolve) => setTimeout(resolve, 6500));
    const lines2 = fs.readFileSync(argsLog, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const loops2 = lines2.filter((a) => a[0] === "sprint" && a[1] === "loop" && a.includes("run-cool"));
    assert.equal(loops2.length, 1, "supervisor 重启后必须从磁盘读回冷却，冷却期内依旧不重起");
  } finally {
    if (child && child.pid) {
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    try {
      const runnersRaw = JSON.parse(fs.readFileSync(path.join(dispatch, "workstream-runners.json"), "utf8"));
      for (const r of runnersRaw.runners ?? []) {
        if (r.pid && pidAlive(r.pid)) { try { process.kill(r.pid, "SIGTERM"); } catch { /* ignore */ } }
      }
    } catch { /* ignore */ }
    fs.rmSync(root, { recursive: true, force: true });
  }
});
