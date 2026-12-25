// Regression: auto-regate timeout must kill the tide-regate process tree
// (tide-no-orphan-subprocesses 1.3).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runAutoRegate, autoRegateBudgetMs, autoRegatePrecheckTimeoutMs } from "./tide-run-backlog.mjs";

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code !== "ESRCH"; }
}
async function waitDead(pid, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!pidAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return !pidAlive(pid);
}

test("auto-regate timeout kills process tree", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "auto-regate-tree-"));
  const fake = path.join(dir, "fake-regate.mjs");
  const pidFile = path.join(dir, "grand.pid");
  fs.writeFileSync(fake, `import { spawn } from "node:child_process"; import fs from "node:fs"; const g = spawn(process.execPath, ["-e", "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"], { stdio: "ignore" }); fs.writeFileSync(process.env.FAKE_REGATE_PID_FILE, String(g.pid)); process.on("SIGTERM", () => {}); setInterval(()=>{},1000);`);
  try {
    const res = runAutoRegate({
      taskId: "bl-auto-regate-orphan",
      cwd: dir,
      script: fake,
      timeoutMs: 800,
      env: { ...process.env, TIDE_AUTO_REGATE: "on", TIDE_AUTO_REGATE_KILL_GRACE_MS: "300", FAKE_REGATE_PID_FILE: pidFile },
    });
    assert.equal(res.ran, true);
    assert.notEqual(res.code, 0, `timed-out regate must not report pass: ${JSON.stringify(res)}`);
    assert.match(String(res.reason), /timeout|signal:/);
    const gp = Number(fs.readFileSync(pidFile, "utf8"));
    assert.equal(await waitDead(gp), true, "fake tide-regate grandchild must be dead");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("autoRegateBudgetMs: settlement budget covers acceptance timeouts with floor and cap", () => {
  assert.equal(autoRegateBudgetMs({ acceptance: [], env: {} }), 120_000, "floor 120s");
  assert.equal(autoRegateBudgetMs({ acceptance: [{ kind: "command-succeeds", timeoutMs: 60_000 }], env: {} }), 120_000, "floor wins for short command");
  assert.equal(autoRegateBudgetMs({ acceptance: [{ kind: "command-succeeds", timeoutMs: 600_000 }], env: {} }), 660_000, "timeout + 60s grace");
  assert.equal(autoRegateBudgetMs({ acceptance: [{ kind: "command-succeeds" }], env: {} }), 180_000, "undeclared command defaults to 120s + grace");
  assert.equal(autoRegateBudgetMs({ acceptance: [{ kind: "command-succeeds", timeoutMs: 3_600_000 }], env: { TIDE_AUTO_REGATE_MAX_TIMEOUT_MS: "1800000" } }), 1_800_000, "cap applies");
  assert.equal(autoRegatePrecheckTimeoutMs({}), 60_000, "precheck stays bounded at 60s");
  assert.equal(autoRegatePrecheckTimeoutMs({ TIDE_AUTO_REGATE_PRECHECK_TIMEOUT_MS: "15000" }), 15_000, "precheck override");
});
