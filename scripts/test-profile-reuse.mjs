// Unchanged profile artifacts are not rewritten (openspec: copilot-wake-latency 4.1).
//
//   node --test scripts/test-profile-reuse.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, stat, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const { atomicWriteTextIfChanged } = await import("../lib/persistence.js");

async function tmp() {
  const d = await mkdtemp(path.join(tmpdir(), "profile-reuse-"));
  return d;
}

test("missing file is written; identical content is skipped; changed content is written", async () => {
  const d = await tmp();
  try {
    const f = path.join(d, "a.yml");
    assert.equal(atomicWriteTextIfChanged(f, "one\n"), true, "first write happens");
    const mtime = (await stat(f)).mtimeMs;
    assert.equal(atomicWriteTextIfChanged(f, "one\n"), false, "identical bytes are skipped");
    assert.equal((await stat(f)).mtimeMs, mtime, "no rewrite touched the file");
    assert.equal(atomicWriteTextIfChanged(f, "two\n"), true, "changed bytes are written");
    assert.equal(await readFile(f, "utf8"), "two\n");
  } finally {
    await rm(d, { recursive: true, force: true });
  }
});

test("a wake with unchanged inputs reuses the MCP patch instead of rewriting it", async () => {
  const d = await tmp();
  const savedHome = process.env.DSH_HOME;
  try {
    const dshHome = path.join(d, "dsh");
    const mcpConfig = path.join(d, "mcp.json");
    // One inert server so the writer produces a patch instead of skipping.
    await writeFile(mcpConfig, JSON.stringify({ mcpServers: { demo: { command: "node", args: ["demo.js"] } } }), "utf8");
    const dirs = { dshHome, profileName: "platform", mcpConfig };
    const { writeMcpPatch } = await import("../dsh-profile.js");

    const lines = [];
    const orig = console.log;
    console.log = (...args) => lines.push(args.join(" "));
    try {
      await writeMcpPatch({ dirs });
      await writeMcpPatch({ dirs });
    } finally {
      console.log = orig;
    }
    const patchLines = lines.filter((l) => /MCP server\(s\)/.test(l));
    assert.ok(patchLines.some((l) => /wrote/.test(l)), "first wake writes the patch");
    assert.ok(patchLines.some((l) => /reused \(unchanged\)/.test(l)), "second wake reuses it");
  } finally {
    if (savedHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = savedHome;
    await rm(d, { recursive: true, force: true });
  }
});

test("every generated mcp entry carries a startup budget (default 1500ms, env-overridable)", async () => {
  const d = await tmp();
  const saved = process.env.MCP_STARTUP_TIMEOUT_MS;
  try {
    const dshHome = path.join(d, "dsh");
    const mcpConfig = path.join(d, "mcp.json");
    await writeFile(mcpConfig, JSON.stringify({ mcpServers: { demo: { command: "node", args: ["demo.js"] } } }), "utf8");
    const dirs = { dshHome, profileName: "platform", mcpConfig };
    const profile = await import("../dsh-profile.js");
    const { entries } = await profile.writeMcpPatch({ dirs, returnEntries: true });
    assert.ok(entries.length > 0);
    for (const e of entries) assert.equal(e.config.startupTimeoutMs, 1500, `${e.config.serverName} has a budget`);
    process.env.MCP_STARTUP_TIMEOUT_MS = "2500";
    assert.equal(profile.mcpStartupBudget(), 2500, "env overrides the default");
  } finally {
    if (saved === undefined) delete process.env.MCP_STARTUP_TIMEOUT_MS;
    else process.env.MCP_STARTUP_TIMEOUT_MS = saved;
    await rm(d, { recursive: true, force: true });
  }
});

test("dryRun computes the composition without touching disk", async () => {
  const d = await tmp();
  try {
    const dshHome = path.join(d, "dsh");
    const mcpConfig = path.join(d, "mcp.json");
    await writeFile(mcpConfig, JSON.stringify({ mcpServers: { demo: { command: "node", args: ["demo.js"] } } }), "utf8");
    const dirs = { dshHome, profileName: "platform", mcpConfig };
    const { writeMcpPatch } = await import("../dsh-profile.js");
    const out = await writeMcpPatch({ dirs, dryRun: true });
    assert.ok(Array.isArray(out.entries) && out.entries.length > 0, "returns entries");
    assert.ok(Array.isArray(out.shared), "returns the shareable set for the satellite host");
    assert.equal(out.patchPath, null);
    let exists = true;
    try {
      await stat(path.join(dshHome, "profiles", "platform", "mcp.patch.yml"));
    } catch {
      exists = false;
    }
    assert.equal(exists, false, "no patch written in dryRun");
  } finally {
    await rm(d, { recursive: true, force: true });
  }
});

test("coreOnly writes just the core set while returning the whole composition", async () => {
  const d = await tmp();
  try {
    const dshHome = path.join(d, "dsh");
    const mcpConfig = path.join(d, "mcp.json");
    await writeFile(
      mcpConfig,
      JSON.stringify({ mcpServers: { actions: { command: "node", args: ["a.js"] }, demo: { command: "node", args: ["d.js"] } } }),
      "utf8",
    );
    const dirs = { dshHome, profileName: "platform", mcpConfig };
    const { writeMcpPatch } = await import("../dsh-profile.js");
    const out = await writeMcpPatch({ dirs, returnEntries: true, coreOnly: true });
    const patch = await readFile(path.join(dshHome, "profiles", "platform", "mcp.patch.yml"), "utf8");
    assert.match(patch, /serverName: actions/, "core server is in the startup patch");
    assert.equal(/serverName: demo/.test(patch), false, "non-core server is deferred");
    assert.deepEqual(out.entries.map((e) => e.config.serverName).sort(), ["actions", "demo"], "caller still gets the whole set");
    assert.equal(out.entries.every((e) => e.config.startupTimeoutMs === 1500), true);
  } finally {
    await rm(d, { recursive: true, force: true });
  }
});
