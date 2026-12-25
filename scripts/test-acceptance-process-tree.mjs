// Regression: acceptance command timeout must kill the whole descendant tree
// (tide-no-orphan-subprocesses 1.2).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { evaluateAcceptance } from "../packages/facet-acceptance/src/acceptance.js";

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

function makeWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acc-tree-"));
  const childScript = path.join(dir, "hang.mjs");
  const gpidFile = path.join(dir, "grand.pid");
  const cpidFile = path.join(dir, "child.pid");
  fs.writeFileSync(childScript, `import { spawn } from "node:child_process"; import fs from "node:fs"; const g = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" }); fs.writeFileSync(${JSON.stringify(gpidFile)}, String(g.pid)); fs.writeFileSync(${JSON.stringify(cpidFile)}, String(process.pid)); setInterval(()=>{},1000);`);
  return { dir, childScript, gpidFile, cpidFile };
}

test("acceptance command timeout kills descendant tree", async () => {
  const { dir, childScript, gpidFile, cpidFile } = makeWorkspace();
  const unrelated = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { detached: true, stdio: "ignore" });
  try {
    const acceptance = [{
      id: "hang",
      kind: "command-succeeds",
      target: `node ${JSON.stringify(childScript)}`,
      timeoutMs: 1000,
    }];
    const verdict = evaluateAcceptance(acceptance, { facts: { runCommand: true, workspace: dir } });
    assert.notEqual(verdict.outcome, "pass", "timed out command must never pass");
    assert.equal(verdict.outcome, "fail");
    const cp = Number(fs.readFileSync(cpidFile, "utf8"));
    const gp = Number(fs.readFileSync(gpidFile, "utf8"));
    assert.equal(await waitDead(cp), true, "direct child must be terminated");
    assert.equal(await waitDead(gp), true, "grandchild must be terminated");
    assert.equal(pidAlive(unrelated.pid), true, "unrelated process must stay alive");
  } finally {
    try { process.kill(-unrelated.pid, "SIGKILL"); } catch { /* gone */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("output-contains command timeout does not pass on partial output and kills tree", async () => {
  const { dir, childScript, gpidFile = path.join(os.tmpdir(), "unused") } = makeWorkspace();
  // print the expected needle first, then hang; timeout must override the prefix.
  const script2 = path.join(dir, "hang2.mjs");
  const gpid2 = path.join(dir, "grand2.pid");
  fs.writeFileSync(script2, `import { spawn } from "node:child_process"; import fs from "node:fs"; console.log("VERDICT_OK"); const g = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" }); fs.writeFileSync(${JSON.stringify(gpid2)}, String(g.pid)); setInterval(()=>{},1000);`);
  try {
    const verdict = evaluateAcceptance([{
      id: "needle",
      kind: "output-contains",
      target: `node ${JSON.stringify(script2)}`,
      expect: "VERDICT_OK",
      timeoutMs: 1000,
    }], { facts: { runCommand: true, workspace: dir } });
    assert.notEqual(verdict.outcome, "pass", "timed-out output-contains must not pass on buffered prefix");
    const gp = Number(fs.readFileSync(gpid2, "utf8"));
    assert.equal(await waitDead(gp), true, "grandchild must be dead");
    void childScript; void gpidFile;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
