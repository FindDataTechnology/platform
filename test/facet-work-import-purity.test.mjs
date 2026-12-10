// Import purity (facet-work-route 3.4): importing the published surface starts
// no timer, creates no user-root state, and touch no network. The assertion
// runs in a FRESH child process so the test runner's own timers cannot mask it.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const KERNEL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../packages/facet-kernel");

test("import kernel: zero timers, zero background loops, no user-root writes", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "facet-import-home-"));
  const script = `
const before = process.getActiveResourcesInfo();
const mod = await import(${JSON.stringify(path.join(KERNEL_DIR, "src/index.js"))});
const after = process.getActiveResourcesInfo();
const timers = after.filter((r) => r === "Timeout" || r === "Immediate");
console.log(JSON.stringify({ before, after, timers, routes: Object.keys(mod.SUBSTRATE_ROUTES).length, summary: mod.kernelSummary() }));
`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: KERNEL_DIR,
    env: { ...process.env, HOME: home, FACET_ROOT: home },
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  const out = JSON.parse(run.stdout.trim().split("\n").pop());
  assert.deepEqual(out.timers, [], "import started a timer");
  assert.equal(out.routes, 6);
  assert.ok(out.summary.routes.work === true, "work route is listed by the public summary");
  assert.equal(fs.existsSync(path.join(home, ".facet")), false, "import created state under the user root");
});
