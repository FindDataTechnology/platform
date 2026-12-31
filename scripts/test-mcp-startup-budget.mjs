// Unit tests — per-server MCP startup budget, split local vs remote.
//
// Root cause this pins: dsh-mcp-client bounds resolve+connect+tools/list by one
// startupTimeoutMs. The historical single 1500ms default only ever fit local
// stdio children. Remote handshakes are CONCURRENT in dsh 0.2.2, but one slow
// non-core server becomes the ready barrier; bound it to 4s and let reconnect
// pick it up. Core remote entries (fd-memory) keep the 15s budget. Local stdio
// behavior stays byte-identical.
//
// Run: node --test scripts/test-mcp-startup-budget.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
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
        "fd-memory": { url: "http://127.0.0.1:9/core" },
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

test("default: local stdio keeps 1500; non-core remote gets 4s, core remote 15s", async () => {
  const e = await entriesWith({});
  assert.equal(e.local.startupTimeoutMs, 1500, "local stdio behavior unchanged");
  assert.equal(e.remote.startupTimeoutMs, 4000, "a slow non-core server must not hold the ready barrier");
  assert.equal(e["fd-memory"].startupTimeoutMs, 15000, "core fd-memory keeps the generous remote budget");
});

test("env: MCP_STARTUP_TIMEOUT_MS tunes local only; the remote defaults survive", async () => {
  const e = await entriesWith({ MCP_STARTUP_TIMEOUT_MS: "5000" });
  assert.equal(e.local.startupTimeoutMs, 5000);
  assert.equal(e.remote.startupTimeoutMs, 4000, "local override must not shrink the remote budget");
  assert.equal(e["fd-memory"].startupTimeoutMs, 15000);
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

test("mcpStartupBudget selects by transport and core", async () => {
  const mod = await import(`${pathToFileURL(join(REPO_ROOT, "dsh-profile.js")).href}?budget=${Math.random()}`);
  assert.equal(mod.mcpStartupBudget({}, false), 1500);
  assert.equal(mod.mcpStartupBudget({}, true), 4000);
  assert.equal(mod.mcpStartupBudget({}, true, true), 15000);
  assert.equal(mod.mcpStartupBudget({ MCP_STARTUP_TIMEOUT_MS: "2500" }, false), 2500);
  assert.equal(mod.mcpStartupBudget({ MCP_REMOTE_STARTUP_TIMEOUT_MS: "9000" }, true), 9000);
  assert.equal(mod.mcpStartupBudget({ MCP_REMOTE_STARTUP_TIMEOUT_MS: "9000" }, true, true), 9000);
});

// Regression (2026-12-02 live incident): a 4s ready budget is expected to time
// out under fan-out, so every remote entry must carry a reconnect policy that
// outlives the client's 10-attempt give-up. Without it the client unregisters
// the tools for the child's whole lifetime — fd-open-data-mcp's 46 tools
// vanished from a live chat session after ~1h in that state.
test("remote entries retry far past the client's 10-attempt give-up", async () => {
  const e = await entriesWith({});
  assert.ok(e.remote.reconnect, "remote entry must carry an explicit reconnect policy");
  assert.ok(e.remote.reconnect.maxAttempts > 10, `maxAttempts must exceed the client default 10, got ${e.remote.reconnect.maxAttempts}`);
  assert.ok(e.remote.reconnect.maxDelayMs <= 30000, "backoff ceiling stays at 30s — no hot loop");
  assert.equal(e["fd-memory"].reconnect.maxAttempts, e.remote.reconnect.maxAttempts, "core remote retries the same");
  assert.equal(e.local.reconnect, undefined, "local stdio keeps the client default (byte-identical)");
});

test("a per-entry reconnect override still wins", async () => {
  const home = makeHome();
  writeFileSync(
    join(home, "mcp.json"),
    JSON.stringify({ mcpServers: { custom: { url: "http://127.0.0.1:9/custom", reconnect: { maxAttempts: 3 } } } }),
    "utf8",
  );
  const saved = { DB_PATH: process.env.DB_PATH, PLATFORM_DATA_DIR: process.env.PLATFORM_DATA_DIR };
  process.env.DB_PATH = join(home, "app.db");
  process.env.PLATFORM_DATA_DIR = home;
  try {
    const mod = await import(`${pathToFileURL(join(REPO_ROOT, "dsh-profile.js")).href}?override=${Math.random()}`);
    const { patchPath } = await mod.writeMcpPatch({ dirs: { dshHome: home, mcpConfig: join(home, "mcp.json") }, returnEntries: true });
    const yaml = (await import("js-yaml")).default;
    const entries = Object.fromEntries(yaml.load(readFileSync(patchPath, "utf8"))[0].insert.map((x) => [x.config.serverName, x.config]));
    assert.equal(entries.custom.reconnect.maxAttempts, 3, "explicit per-server policy is respected");
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

// Regression (2026-12-03 live incident): the deferred tier — the write issued
// AFTER the runtime is ready, carrying every non-core server — was still billed
// against the 4s READY budget. initialize + tools/list share that one window and
// a big server under 40-way fan-out takes 4.5–5s, so 21 of 40 servers never
// registered and `fd-open-data-mcp` was unreachable from every 数据流管家 session.
test("deferredTier gives non-core remotes the core budget; the ready path is untouched", async () => {
  const home = makeHome();
  const saved = {};
  for (const k of ["DB_PATH", "PLATFORM_DATA_DIR", "MCP_STARTUP_TIMEOUT_MS", "MCP_REMOTE_STARTUP_TIMEOUT_MS"]) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  process.env.DB_PATH = join(home, "app.db");
  process.env.PLATFORM_DATA_DIR = home;
  try {
    const yaml = (await import("js-yaml")).default;
    const load = async (extra) => {
      const mod = await import(`${pathToFileURL(join(REPO_ROOT, "dsh-profile.js")).href}?deferred=${Math.random()}`);
      const { patchPath } = await mod.writeMcpPatch({
        dirs: { dshHome: home, mcpConfig: join(home, "mcp.json") },
        returnEntries: true,
        ...extra,
      });
      return Object.fromEntries(yaml.load(readFileSync(patchPath, "utf8"))[0].insert.map((e) => [e.config.serverName, e.config]));
    };
    const ready = await load({});
    assert.equal(ready.remote.startupTimeoutMs, 4000, "the ready write keeps its 4s bound");
    const deferred = await load({ deferredTier: true });
    assert.equal(deferred.remote.startupTimeoutMs, 15000, "the deferred write must not be billed against the ready budget");
    assert.equal(deferred.local.startupTimeoutMs, 1500, "local stdio is unchanged by the tier");
    // The deferred tier is off the readiness path, so a pinned READY budget
    // must not keep it there: raise to the core floor, never lower a larger one.
    assert.equal(deferred.pinnedRemote.startupTimeoutMs, 15000, "deferred raises a pinned ready budget to the core floor");
    assert.equal(ready.pinnedRemote.startupTimeoutMs, 4400, "the ready write still honours the per-server budget");
  } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});

// Root cause of the freeze: with no jitter, every server that times out in one
// generation retries on the identical 500ms→1.5s→3.5s ladder, so the next
// generation collides the same way. Measured 2026-12-03: the registered set
// stayed at exactly 19/40 across 20 samples over 5 minutes.
test("remote reconnect delays are staggered so a retry wave cannot re-collide", async () => {
  const e = await entriesWith({});
  const delays = [e.remote, e["fd-memory"], e.pinnedRemote].map((c) => c.reconnect.initialDelayMs);
  assert.equal(new Set(delays).size, delays.length, `delays must differ per server, got ${delays.join(",")}`);
  for (const d of delays) {
    assert.ok(d >= 500 && d < 1500, `staggered delay stays within one backoff step, got ${d}`);
  }
});

test("the jitter is stable for a given server name", async () => {
  const a = await entriesWith({});
  const b = await entriesWith({});
  assert.equal(a.remote.reconnect.initialDelayMs, b.remote.reconnect.initialDelayMs, "same name ⇒ same offset, boots stay reproducible");
});

// The member writer rewrites the SHARED patch file on every fleet/chat post.
// Before this case, that rewrite re-derived 4s for every remote entry and
// silently undid the deferred tier — 21 of 40 servers stayed unregistered on
// 2026-12-03 even with the deferred fix shipped.
test("a member composition keeps the deferred budgets on the shared patch", async () => {
  const home = makeHome();
  const dirs = { dshHome: home, mcpConfig: join(home, "mcp.json") };
  const { writeMemberMcpPatch } = await import(pathToFileURL(join(REPO_ROOT, "dsh-profile.js")).href);
  await writeMemberMcpPatch({ dirs, personaPreset: "probe", benchCredential: null });
  const yml = readFileSync(join(home, "profiles", "platform", "mcp.patch.yml"), "utf8");
  const budgets = [...yml.matchAll(/serverName: (\S+)[\s\S]{0,4000}?startupTimeoutMs: (\d+)/g)]
    .map((m) => [m[1], Number(m[2])]);
  const remote = budgets.find(([n]) => n === "remote");
  assert.equal(remote?.[1], 15000, `remote entry budget: ${JSON.stringify(budgets)}`);
});

// Regression (2026-12-03, fourth call site): `dshUpdateMcp` — reached by line
// credential renewal on EVERY turn, plus CRUD and focus switches — rewrote the
// same shared patch without `deferredTier`, so each turn put the remotes back
// at the 4s ready budget. Measured live: 21 of 40 entries at 4000 even after
// the deferred write had set 15000.
//
// This pins the call site itself, not the writer: the writer honouring
// deferredTier is covered above. What broke here is that the caller never
// asked. dshUpdateMcp is only reachable on a live runtime, so it is always the
// deferred tier.
test("dshUpdateMcp rewrites the patch on the deferred tier, not the ready budget", async () => {
  const src = readFileSync(join(REPO_ROOT, "server.js"), "utf8");
  const body = src.slice(src.indexOf("ctx.dshUpdateMcp = "));
  const call = body.slice(body.indexOf("await writeMcpPatch({"), body.indexOf("});", body.indexOf("await writeMcpPatch({")));
  assert.ok(call.length > 0, "dshUpdateMcp must still call writeMcpPatch");
  assert.match(call, /deferredTier:\s*true/, `dshUpdateMcp's writeMcpPatch call must pass deferredTier: true — got: ${call.replace(/\s+/g, " ").slice(0, 200)}`);
});

// Regression (2026-12-03, the whole write surface): five more modules each call
// writeMcpPatch on a LIVE runtime — preset focus switches (3 in agent-session),
// cron runs, custom-preset CRUD, overlay apply, worker slots. None passed
// deferredTier, so every one of them put the remotes back at the 4s ready
// budget. Measured live: a single preset switch was enough to undo the tier for
// all 21 remote entries, and the data-plane server never registered.
//
// This walks every server/ module rather than naming files, so a new caller
// added later fails here instead of silently re-introducing the bug.
test("every server/ writeMcpPatch call is on the deferred tier", () => {
  const files = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".js")) files.push(p);
    }
  };
  walk(join(REPO_ROOT, "server"));
  const offenders = [];
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    let i = 0;
    for (;;) {
      i = src.indexOf("writeMcpPatch({", i);
      if (i === -1) break;
      // The call's options run to the matching `})`; 800 chars is enough to
      // cover every current call and small enough to fail loudly if it grows.
      const body = src.slice(i, i + 800);
      if (!/deferredTier:\s*true/.test(body)) offenders.push(f.replace(REPO_ROOT + "/", ""));
      i += 1;
    }
  }
  assert.deepEqual(offenders, [], `these run on a live runtime but do not pass deferredTier: ${offenders.join(", ")}`);
});

// 2026-12-08, cell 3fdc: fd-commitment-registry's handshake measured
// 1.57/1.57/2.95s against the 4s non-core remote budget, and the client's
// close-unconfirmed path then kept it disconnected for the child's whole life.
// The pin raises THAT server only; the other 25 entries in the same patch keep
// exactly the budget they had.
test("budget pin: only fd-commitment-registry moves to 15s", async () => {
  const home = mkdtempSync(join(tmpdir(), "mcp-budget-pin-"));
  const others = Array.from({ length: 25 }, (_, i) => `svc-${String(i + 1).padStart(2, "0")}`);
  const mcpServers = Object.fromEntries(others.map((n) => [n, { url: `http://127.0.0.1:9/${n}` }]));
  mcpServers["fd-commitment-registry"] = { url: "http://127.0.0.1:9/fd-commitment-registry/mcp" };
  writeFileSync(join(home, "mcp.json"), JSON.stringify({ mcpServers }), "utf8");
  const saved = {};
  for (const k of ["DB_PATH", "PLATFORM_DATA_DIR", "MCP_REMOTE_STARTUP_TIMEOUT_MS"]) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  process.env.DB_PATH = join(home, "app.db");
  process.env.PLATFORM_DATA_DIR = home;
  try {
    const mod = await import(`${pathToFileURL(join(REPO_ROOT, "dsh-profile.js")).href}?pin=${Math.random()}`);
    const { patchPath } = await mod.writeMcpPatch({
      dirs: { dshHome: home, mcpConfig: join(home, "mcp.json") },
      returnEntries: true,
    });
    const yaml = (await import("js-yaml")).default;
    const entries = yaml.load(readFileSync(patchPath, "utf8"))[0].insert;
    const byName = Object.fromEntries(entries.map((e) => [e.config.serverName, e.config]));
    assert.equal(entries.length, 26);
    assert.equal(byName["fd-commitment-registry"].startupTimeoutMs, 15000);
    const moved = others.filter((n) => byName[n].startupTimeoutMs !== 4000);
    assert.deepEqual(moved, [], `the pin leaked onto: ${moved.join(", ")}`);
  } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});
