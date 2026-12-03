// ── facet CLI declarative-module install/uninstall (§4.6) ───────────────────
//
// Runs the real CLI against a stub market in an isolated FACET_HOME, so the
// assertions are about bytes on disk rather than about a helper returning the
// right object. The three claims: install writes the four kinds where the
// catalog says and records them; uninstall removes exactly those bytes and
// nothing else; a harness that declares no location gets an honest skip.
//
//   node --test scripts/test-facet-cli-modules.mjs

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import express from "express";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const tmp = mkdtempSync(path.join(tmpdir(), "facet-modules-"));
test.after(() => rmSync(tmp, { recursive: true, force: true }));

const CLI = path.resolve("facet/cli/facet.js");

const packWithModules = (id) => ({
  id, name: `pack ${id}`, version: 1, visibility: "public",
  manifest: {
    skills: [{ name: `${id}-skill`, description: "d" }],
    instructions: [{ title: `${id} 指引`, content: `${id} instruction body` }],
    commands: [{ name: `${id}-cmd`, description: "做一件事", prompt: `${id} command prompt` }],
    rules: [{ name: `${id}-rule`, content: `${id} rule body` }],
    subagents: [{ name: `${id}-sub`, description: "审阅", prompt: `${id} subagent prompt` }],
  },
});

function stubMarket() {
  const state = { packs: {} };
  const app = express();
  app.get("/api/packs/:id", (req, res) => {
    const p = state.packs[req.params.id];
    if (!p) return res.status(404).json({ error: "Pack not found" });
    res.json(p.detail);
  });
  app.get("/api/packs/:id/versions/:v/skills/:name.md", (req, res) => {
    res.set("Content-Type", "text/markdown").send(`---\nname: "${req.params.name}"\ndescription: "d"\n---\n\n# ${req.params.name}\n`);
  });
  const server = http.createServer(app).listen(0);
  return {
    state,
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections?.(); }),
  };
}

const newHome = () => path.join(tmp, `home-${Math.random().toString(36).slice(2)}`);

async function facet(args, { home, expectFail = false } = {}) {
  const env = { ...process.env, FACET_HOME: home, FACET_APPLIED_PATH: path.join(home, ".facet", "applied.json") };
  try {
    const { stdout } = await run(process.execPath, [CLI, ...args], { env });
    return { code: 0, stdout };
  } catch (e) {
    if (!expectFail) throw e;
    return { code: e.code ?? 1, stdout: String(e.stdout || ""), stderr: String(e.stderr || "") };
  }
}

test("install writes the four kinds where the catalog says, and records each", async () => {
  const market = await stubMarket();
  market.state.packs["pk-m"] = { detail: packWithModules("pk-m") };
  const home = newHome();
  await facet(["install", "pk-m", "--target", "claude-code", "--base", market.base], { home });

  const instructions = path.join(home, ".claude", "CLAUDE.md");
  assert.ok(readFileSync(instructions, "utf8").includes("pk-m instruction body"));
  assert.ok(readFileSync(path.join(home, ".claude", "commands", "pk-m-cmd.md"), "utf8").includes("pk-m command prompt"));
  assert.ok(readFileSync(path.join(home, ".claude", "rules", "pk-m-rule.md"), "utf8").includes("pk-m rule body"));
  assert.ok(readFileSync(path.join(home, ".claude", "agents", "pk-m-sub.md"), "utf8").includes("pk-m subagent prompt"));

  const ledger = JSON.parse(readFileSync(path.join(home, ".facet", "applied.json"), "utf8"));
  const kinds = ledger.records.filter((r) => r.packId === "pk-m").map((r) => r.kind).sort();
  assert.deepEqual(kinds, ["commands", "instructions", "rules", "skills", "subagents"]);

  await market.close();
});

test("uninstall removes only the pack's bytes; user content and MCP config survive", async () => {
  const market = await stubMarket();
  market.state.packs["pk-u"] = { detail: packWithModules("pk-u") };
  const home = newHome();
  // User's own content in the same instruction file, and an MCP config from a
  // previous install of a different pack.
  mkdirSync(path.join(home, ".claude"), { recursive: true });
  writeFileSync(path.join(home, ".claude", "CLAUDE.md"), "# 我的项目约定\n\n不要动这段。\n");
  writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ mcpServers: { other: { type: "http", url: "https://x/mcp" } } }));
  const before = readFileSync(path.join(home, ".claude", "CLAUDE.md"), "utf8");
  const mcpBefore = readFileSync(path.join(home, ".claude.json"), "utf8");

  await facet(["install", "pk-u", "--target", "claude-code", "--base", market.base], { home });
  const withBlock = readFileSync(path.join(home, ".claude", "CLAUDE.md"), "utf8");
  assert.ok(withBlock.length > before.length, "install added a block to the user's file");

  await facet(["uninstall", "pk-u", "--target", "claude-code"], { home });

  assert.equal(readFileSync(path.join(home, ".claude", "CLAUDE.md"), "utf8"), before, "instructions file is byte-identical to before install");
  assert.equal(readFileSync(path.join(home, ".claude.json"), "utf8"), mcpBefore, "MCP config untouched");
  assert.equal(existsSync(path.join(home, ".claude", "commands", "pk-u-cmd.md")), false, "command block removed");
  assert.equal(existsSync(path.join(home, ".claude", "skills", "pk-u-skill")), false, "skill dir removed");
  const ledger = JSON.parse(readFileSync(path.join(home, ".facet", "applied.json"), "utf8"));
  assert.equal(ledger.records.filter((r) => r.packId === "pk-u").length, 0, "ledger entries cleared");

  await market.close();
});

test("a hand-edited block is warned about, not deleted, without --force", async () => {
  const market = await stubMarket();
  market.state.packs["pk-e"] = { detail: packWithModules("pk-e") };
  const home = newHome();
  // cursor declares no commands/rules/subagents dirs, so only instructions and
  // skills land — which also proves the unsupported kinds are skipped honestly.
  const out = await facet(["install", "pk-e", "--target", "cursor", "--base", market.base], { home });
  assert.match(out.stdout, /不支持的模块/, "the install report names the skipped kinds");
  assert.equal(existsSync(path.join(home, ".cursor", "rules")), false, "no guessed rules dir was created");

  // Hand-edit the block that did land.
  const file = path.join(home, ".cursor", "skills", "pk-e-skill", "SKILL.md");
  writeFileSync(file, readFileSync(file, "utf8") + "\n手改的内容\n");

  const un = await facet(["uninstall", "pk-e", "--target", "cursor"], { home });
  assert.match(un.stdout, /被手工改过|被改过|编辑/, "uninstall reports the edited block");
  assert.ok(existsSync(file), "the edited skill dir was NOT deleted");

  await market.close();
});

test("uninstall of a pack with no records deletes nothing", async () => {
  const home = newHome();
  mkdirSync(path.join(home, ".facet"), { recursive: true });
  writeFileSync(path.join(home, ".facet", "applied.json"), JSON.stringify({ records: [] }));
  const out = await facet(["uninstall", "pk-unknown", "--target", "claude-code"], { home });
  assert.match(out.stdout, /不删任何字节/);
});
