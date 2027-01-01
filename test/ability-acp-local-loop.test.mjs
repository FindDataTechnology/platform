import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("ability ACP local loop passes offline for claude-code and doubao-acp", async () => {
  const script = path.join(REPO_ROOT, "scripts", "ability-acp-local-loop.mjs");
  const { stdout } = await execFileAsync(process.execPath, [script, "--json"], {
    cwd: REPO_ROOT,
    timeout: 120_000,
    env: {
      PATH: process.env.PATH || "",
      HOME: process.env.HOME || "",
      TMPDIR: process.env.TMPDIR || os.tmpdir(),
      NODE_NO_WARNINGS: "1",
    },
  });
  const report = JSON.parse(stdout);
  assert.equal(report.ok, true, report.error || "local loop failed");
  assert.deepEqual(report.harnesses, ["claude-code", "doubao-acp"]);
  for (const harness of report.harnesses) {
    assert.ok(report.checks.includes(`${harness}:turn1-v1-injected`));
    assert.ok(report.checks.includes(`${harness}:turn1-credential-env`));
    assert.ok(report.checks.includes(`${harness}:turn2-stable-refresh-same-mount`));
    assert.ok(report.checks.includes(`${harness}:turn3-rollback-restores-digest`));
    assert.ok(report.checks.includes(`${harness}:single-resident-child`));
    const d = report.digests[harness];
    assert.ok(d.mountId);
    assert.ok(d.v1 && d.v2 && d.rollback);
    assert.notEqual(d.v1, d.v2);
    assert.equal(d.rollback, d.v1);
  }
});