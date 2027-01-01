// Regression: SIGTERM to the runner process must clean active runWatchedTurn
// process trees before exiting (tide-no-orphan-subprocesses 1.4).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const REPO = path.resolve(import.meta.dirname, "..");

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code !== "ESRCH"; }
}
async function waitFor(fn, ms = 8000, step = 50) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, step));
  }
  return fn();
}
function waitExit(child, ms = 8000) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) { resolve({ code: child.exitCode, signal: child.signalCode }); return; }
    const t = setTimeout(() => resolve({ code: child.exitCode, signal: child.signalCode, timeout: true }), ms);
    child.once("exit", (code, signal) => { clearTimeout(t); resolve({ code, signal }); });
  });
}

test("runner exit kills active turn tree", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "runner-exit-tree-"));
  const squatter = path.join(dir, "squatter.mjs");
  const childPidFile = path.join(dir, "turn.pid");
  const grandPidFile = path.join(dir, "grand.pid");
  fs.writeFileSync(squatter, `import { spawn } from "node:child_process"; import fs from "node:fs"; const g = spawn(process.execPath, ["-e", "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"], { stdio: "ignore" }); fs.writeFileSync(${JSON.stringify(childPidFile)}, String(process.pid)); fs.writeFileSync(${JSON.stringify(grandPidFile)}, String(g.pid)); process.on("SIGTERM", () => {}); setInterval(()=>{},1000);`);
  const runnerUrl = pathToFileURL(path.join(REPO, "scripts/tide-run-backlog.mjs")).href;
  const lifeUrl = pathToFileURL(path.join(REPO, "lib/tide-runner-lifecycle.js")).href;
  const fixture = path.join(dir, "fixture.mjs");
  fs.writeFileSync(fixture, `import { runWatchedTurn, killActiveTurnTrees } from ${JSON.stringify(runnerUrl)};
import { createClaimReleaser, installExitClaimRelease } from ${JSON.stringify(lifeUrl)};
const claims = createClaimReleaser({ settle: () => ({ ok: true }) });
claims.hold("bl-fixture", "worker");
installExitClaimRelease({ claims, cleanupChildren: () => killActiveTurnTrees({ graceMs: 300, killWaitMs: 600 }), closeSessions: () => {} });
runWatchedTurn({ command: process.execPath, args: [${JSON.stringify(squatter)}], env: process.env, timeoutMs: 0 });
setInterval(() => {}, 1000);
`);
  const proc = spawn(process.execPath, [fixture], { env: { ...process.env }, stdio: ["ignore", "ignore", "inherit"] });
  try {
    assert.equal(await waitFor(() => fs.existsSync(childPidFile) && fs.existsSync(grandPidFile)), true, "fixture's turn and grandchild must start");
    const cp = Number(fs.readFileSync(childPidFile, "utf8"));
    const gp = Number(fs.readFileSync(grandPidFile, "utf8"));
    assert.equal(pidAlive(cp), true);
    assert.equal(pidAlive(gp), true);
    proc.kill("SIGTERM");
    const exit = await waitExit(proc);
    assert.equal(exit.timeout, undefined, "fixture must exit promptly after SIGTERM");
    assert.notEqual(exit.signal, "SIGKILL", "fixture should exit through its own cleanup hook");
    assert.equal(await waitFor(() => !pidAlive(cp) && !pidAlive(gp), 4000), true, "turn child and grandchild must be dead after runner exit");
  } finally {
    if (proc.exitCode === null && proc.signalCode === null) { try { proc.kill("SIGKILL"); } catch { /* gone */ } }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
