import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runProcessTreeSync } from "./process-tree.js";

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
function tempWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-proc-tree-"));
  const hang = path.join(dir, "hang.mjs");
  const cpid = path.join(dir, "child.pid");
  const gpid = path.join(dir, "grand.pid");
  fs.writeFileSync(hang, `
import { spawn } from "node:child_process";
import fs from "node:fs";
const g = spawn(process.execPath, ["-e", "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"], { stdio: "ignore" });
fs.writeFileSync(${JSON.stringify(cpid)}, String(process.pid));
fs.writeFileSync(${JSON.stringify(gpid)}, String(g.pid));
process.on("SIGTERM", () => {});
setInterval(() => {}, 1000);
`);
  return { dir, hang, cpid, gpid };
}

test("runProcessTreeSync: captures stdout/stderr and exit status", () => {
  const r = runProcessTreeSync("sh", ["-c", "echo out; echo err >&2; exit 7"], { timeoutMs: 5000 });
  assert.equal(r.status, 7);
  assert.equal(r.timedOut, false);
  assert.equal(r.stdout, "out\n");
  assert.equal(r.stderr, "err\n");
  assert.equal(r.ok, false);
});

test("runProcessTreeSync: timeout kills child and SIGTERM-ignoring grandchild, leaves unrelated alone", async () => {
  const { dir, hang, cpid, gpid } = tempWorkspace();
  const unrelated = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { detached: true, stdio: "ignore" });
  try {
    const r = runProcessTreeSync(process.execPath, [hang], { timeoutMs: 700, killGraceMs: 300 });
    assert.equal(r.timedOut, true);
    assert.equal(r.status, null);
    assert.ok(r.ok === false);
    const cp = Number(fs.readFileSync(cpid, "utf8"));
    const gp = Number(fs.readFileSync(gpid, "utf8"));
    assert.equal(await waitDead(cp), true, "child must be dead before return/reap");
    assert.equal(await waitDead(gp), true, "grandchild must be dead");
    assert.equal(pidAlive(unrelated.pid), true, "unrelated process in another group must survive");
  } finally {
    try { process.kill(-unrelated.pid, "SIGKILL"); } catch { /* gone */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runProcessTreeSync: normal completion does not kill descendants started by the child", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-proc-tree-ok-"));
  const pidFile = path.join(dir, "bg.pid");
  const script = path.join(dir, "spawn-bg.mjs");
  fs.writeFileSync(script, `import { spawn } from "node:child_process"; import fs from "node:fs"; const c = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { detached: true, stdio: "ignore" }); c.unref(); fs.writeFileSync(${JSON.stringify(pidFile)}, String(c.pid));`);
  try {
    const r = runProcessTreeSync(process.execPath, [script], { timeoutMs: 5000 });
    assert.equal(r.status, 0);
    const bg = Number(fs.readFileSync(pidFile, "utf8"));
    assert.equal(pidAlive(bg), true, "normal completion must not sweep unrelated backgrounds");
    try { process.kill(-bg, "SIGKILL"); } catch { /* gone */ }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runProcessTreeSync: missing executable reports ENOENT and does not throw", () => {
  const r = runProcessTreeSync("definitely-no-such-binary-facet-test", [], { timeoutMs: 1000 });
  assert.equal(r.ok, false);
  assert.equal(r.status, null);
  assert.equal(r.error, "ENOENT");
});
