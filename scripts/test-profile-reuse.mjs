// Unchanged profile artifacts are not rewritten (openspec: copilot-wake-latency 4.1).
//
//   node --test scripts/test-profile-reuse.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, stat, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import os from "node:os";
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
