// Unit tests — per-server MCP startup budget, split local vs remote.
//
// Root cause this pins: dsh-mcp-client bounds resolve+connect+tools/list by one
// startupTimeoutMs. The historical single 1500ms default only ever fit local
// stdio children; a remote (streamable-http) server that misses it is abandoned
// and publishes ZERO tools. Remote entries must get a generous default while
// local stdio behavior stays byte-identical.
//
// Run: node --test scripts/test-mcp-startup-budget.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const REPO_ROOT = new URL("..", import.meta.url).pathname.replace(/\/$/, "");

function makeHome() {
  const home = mkdtempSync(join(tmpdir(), "mcp-startup-budget-"));
  writeFileSync(
    join(home, "mcp.json"),
    JSON.stringify({
      mcpServers: {
        local: { command: "node", args: ["echo.js"] },
        // Port 9 refuses instantly — the preflight fired by the write never hangs.
        remote: { url: "http://127.0.0.1:9/mcp" },
        pinned: { command: "node", args: ["x.js"], startupTimeoutMs: 4200 },
        pinnedRemote: { url: "http://127.0.0.1:9/pinned", startupTimeoutMs: 4400 },
      },
    }),
    "utf8",
  );
  return home;
}

async function entriesWith(env) {
  const home = makeHome();
  const saved = {};
  for (const k of ["DB_PATH", "PLATFORM_DATA_DIR", "MCP_STARTUP_TIMEOUT_MS", "MCP_REMOTE_STARTUP_TIMEOUT_MS"]) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  process.env.DB_PATH = join(home, "app.db");
  process.env.PLATFORM_DATA_DIR = home;
  Object.assign(process.env, env);
  try {
    // Unique query defeats the ESM module cache so env is observed per case.
    const mod = await import(`${pathToFileURL(join(REPO_ROOT, "dsh-profile.js")).href}?case=${Math.random()}`);
    const { patchPath } = await mod.writeMcpPatch({
      dirs: { dshHome: home, mcpConfig: join(home, "mcp.json") },
      returnEntries: true,
    });
    const yaml = (await import("js-yaml")).default;
    return Object.fromEntries(
      yaml.load(readFileSync(patchPath, "utf8"))[0].insert.map((e) => [e.config.serverName, e.config]),
    );
  } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

test("default: local stdio keeps 1500; remote gets the generous remote default", async () => {
  const e = await entriesWith({});
  assert.equal(e.local.startupTimeoutMs, 1500, "local stdio behavior unchanged");
  assert.equal(e.remote.startupTimeoutMs, 15000, "remote server gets 15s, not the 1.5s local budget");
});

test("env: MCP_STARTUP_TIMEOUT_MS tunes local only; the remote default survives", async () => {
  const e = await entriesWith({ MCP_STARTUP_TIMEOUT_MS: "5000" });
  assert.equal(e.local.startupTimeoutMs, 5000);
  assert.equal(e.remote.startupTimeoutMs, 15000, "local override must not shrink the remote budget");
});

test("env: MCP_REMOTE_STARTUP_TIMEOUT_MS overrides the remote budget", async () => {
  const e = await entriesWith({ MCP_REMOTE_STARTUP_TIMEOUT_MS: "8000" });
  assert.equal(e.remote.startupTimeoutMs, 8000);
  assert.equal(e.local.startupTimeoutMs, 1500);
});

test("per-server config.startupTimeoutMs wins for both shapes", async () => {
  const e = await entriesWith({ MCP_REMOTE_STARTUP_TIMEOUT_MS: "8000" });
  assert.equal(e.pinned.startupTimeoutMs, 4200);
  assert.equal(e.pinnedRemote.startupTimeoutMs, 4400);
});

test("mcpStartupBudget selects by transport", async () => {
  const mod = await import(`${pathToFileURL(join(REPO_ROOT, "dsh-profile.js")).href}?budget=${Math.random()}`);
  assert.equal(mod.mcpStartupBudget({}, false), 1500);
  assert.equal(mod.mcpStartupBudget({}, true), 15000);
  assert.equal(mod.mcpStartupBudget({ MCP_STARTUP_TIMEOUT_MS: "2500" }, false), 2500);
  assert.equal(mod.mcpStartupBudget({ MCP_REMOTE_STARTUP_TIMEOUT_MS: "9000" }, true), 9000);
});
