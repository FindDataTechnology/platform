// Runtime SQLite fixture gate: explicit sqlite files for platform route DBs
// must be rejected outside node --test / PLATFORM_ALLOW_SQLITE_TESTS fixtures,
// even when the path is under the OS temp dir.

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const targets = [
  ["taskFlow", "server/task-flow-db.js", "createTaskFlowDatabase"],
  ["clusters", "server/routes/clusters-db.js", "createClusterDatabase"],
  ["fleets", "server/routes/fleets-db.js", "createFleetDatabase"],
  ["capabilityTeams", "server/routes/capability-domain-teams-db.js", "createCapabilityDomainTeamDatabase"],
];

test("platform route DB constructors reject explicit SQLite files outside test fixtures", () => {
  const env = { ...process.env };
  for (const key of ["NODE_TEST_CONTEXT", "NODE_TEST_MODE", "PLATFORM_ALLOW_SQLITE_TESTS", "PLATFORM_ALLOW_PG_IN_TESTS", "PLATFORM_REQUIRE_PG_IN_TESTS"]) {
    delete env[key];
  }
  const imports = targets
    .map(([name, rel, fn]) => `import { ${fn} as ${name} } from ${JSON.stringify(pathToFileURL(path.join(ROOT, rel)).href)};`)
    .join("\n");
  const calls = targets
    .map(([name]) => `try { ${name}({ file: path.join(dir, "${name}.db") }); out.push("${name}:unexpected-ok"); } catch (err) { out.push("${name}:" + (String(err.message).includes("explicit SQLite file is only allowed") ? "rejected" : "wrong-error:" + err.message)); }`)
    .join("\n");
  const code = `
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
${imports}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "platform-db-gate-"));
const out = [];
${calls}
console.log(out.join(","));
`;
  const res = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env, encoding: "utf8", timeout: 60_000 });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), "taskFlow:rejected,clusters:rejected,fleets:rejected,capabilityTeams:rejected");
});