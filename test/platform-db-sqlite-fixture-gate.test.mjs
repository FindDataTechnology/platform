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
test("remaining runtime ledgers fail closed without PostgreSQL outside test fixtures", () => {
  const env = { ...process.env };
  for (const key of [
    "NODE_TEST_CONTEXT",
    "NODE_TEST_MODE",
    "PLATFORM_ALLOW_SQLITE_TESTS",
    "PLATFORM_ALLOW_PG_IN_TESTS",
    "PLATFORM_REQUIRE_PG_IN_TESTS",
    "FACET_ALLOW_LOCAL_AGENT_MSG",
    "TIDE_ALLOW_PG_IN_TESTS",
    "TIDE_LEDGER_BACKEND",
    "TIDE_PG_URL",
    "TIDE_PG_URI",
    "TIDE_PG_HOST",
    "TIDE_PG_PORT",
    "TIDE_PG_USER",
    "TIDE_PG_PASSWORD",
    "TIDE_PG_DATABASE",
    "DAAS_DATABASE_URL",
    "FD_OPEN_DATA_MCP_DATABASE_URL",
    "PG_DATABASE_URL",
    "PG_HOST",
    "PG_DATABASE",
  ]) {
    delete env[key];
  }
  const importUrl = (rel) => JSON.stringify(pathToFileURL(path.join(ROOT, rel)).href);
  const code = `
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openAgentMessageDb } from ${importUrl("lib/agent-message-store.js")};
import { openLedgerDb } from ${importUrl("lib/environment-snapshot-ledger.js")};
import { configureWaveLedgerDb, getWaveDb, closeWaveDb } from ${importUrl("lib/wave-ledger.js")};
import { usePostgres, getTideDb } from ${importUrl("lib/tide-db.js")};
import { readBoardScope } from ${importUrl("facet/tide-human-board.js")};
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pg-only-gate-"));
const out = [];
async function probe(name, fn, expected) {
  try { await fn(); out.push(name + ":unexpected-ok"); }
  catch (err) { out.push(name + ":" + (String(err?.code || err?.message || err).includes(expected) ? "rejected" : "wrong-error:" + String(err?.code || err?.message || err))); }
}
await probe("agentMessage", () => openAgentMessageDb({ sqlitePath: path.join(dir, "agent.db") }), "LOCAL_AGENT_MSG_SQLITE_TEST_ONLY");
await probe("envLedger", () => openLedgerDb(path.join(dir, "env.db")), "LOCAL_ENV_LEDGER_SQLITE_TEST_ONLY");
await probe("waveLedger", () => { configureWaveLedgerDb(path.join(process.env.HOME, ".facet", "tide.db")); return getWaveDb(); }, "TIDE_PG_REQUIRED");
closeWaveDb();
out.push("tideUsePostgres:" + (usePostgres() ? "unexpected-pg" : "false"));
await probe("tideDb", () => getTideDb(), "TIDE_PG_REQUIRED");
const scope = readBoardScope({ dbFile: path.join(dir, "tide.db"), fleetDbFile: path.join(dir, "fleets.db"), user: { email: "runtime@example.com", via: "session" }, posture: { localMode: false, reason: "login_configured" } });
out.push("fleetSqliteFile:" + (scope.scoped === false && scope.reason === "scope_unavailable" ? "rejected" : "unexpected:" + JSON.stringify(scope)));
console.log(out.join(","));
`;
  // Point PG env-file fallback at a nonexistent path so a developer machine's
  // ~/.facet/tide-pg.env cannot turn this hermetic gate test into a PG connect.
  env.TIDE_PG_ENV_FILE = path.join(ROOT, "test", "no-such-tide-pg.env");
  const res = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env, encoding: "utf8", timeout: 60_000 });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(
    res.stdout.trim(),
    "agentMessage:rejected,envLedger:rejected,waveLedger:rejected,tideUsePostgres:false,tideDb:rejected,fleetSqliteFile:rejected",
  );
});
