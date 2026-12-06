// Declarative-module host reporting (openspec: report-declarative-module-host-support 1.2/2.1).
// Run: node scripts/test-declarative-module-report.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "module-report-"));
process.env.DB_PATH = path.join(TMP, "platform.db");
process.env.PLATFORM_DATA_DIR = TMP;
process.env.DSH_HOME = path.join(TMP, "dsh");
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });

const db = await import("../db.js");
await db.initDb();
const { moduleSupport } = await import("../lib/harness-catalog.js");
const { installPack, declarativeModuleReport } = await import("../pack-store.js");

test("support levels come from the catalog for both host shapes", () => {
  assert.deepEqual(moduleSupport("claude-code", "commands"), { level: "landing", path: "~/.claude/commands" });
  const dsh = moduleSupport("dsh", "commands");
  assert.equal(dsh.level, "unsupported");
  assert.match(dsh.reason, /persona/i);
});

test("a host with landing spots reports the written path", () => {
  assert.deepEqual(
    declarativeModuleReport({ commands: [{ name: "review", description: "review", prompt: "review this" }] }, "claude-code"),
    { commands: { status: "written", path: "~/.claude/commands" } },
  );
});

test("installPack reports declared kinds only, and names the dsh gap", async () => {
  const manifest = {
    name: "Module reporter",
    instructions: [{ title: "work style", content: "be terse" }],
    commands: [{ name: "review", description: "review", prompt: "review this" }],
  };
  const { report } = await installPack({ packId: "o431-module-report", version: 1, manifest });
  assert.deepEqual(Object.keys(report.modules).sort(), ["commands", "instructions"]);
  for (const kind of ["commands", "instructions"]) {
    assert.equal(report.modules[kind].status, "unsupported", kind);
    assert.match(report.modules[kind].reason, /persona/i, kind);
  }
});

test("a pack with no declarative modules keeps its old report shape", async () => {
  const { report } = await installPack({ packId: "o431-no-modules", version: 1, manifest: { name: "No modules", skills: [{ name: "plain", description: "x", content: "body" }] } });
  assert.equal("modules" in report, false);
});
