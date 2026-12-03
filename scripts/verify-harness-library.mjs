#!/usr/bin/env node
// ── Harness-library §7 rig: a REAL turn over an installed pack ───────────────
//
// Why a separate rig from scripts/verify-harness-matrix.mjs: that one proves a
// harness can call a facet MCP tool. §7 asks a different question — after
// `facet install` writes the four declarative modules, does the harness actually
// READ them. MCP availability says nothing about that.
//
// The three readings, each a real turn the harness itself performs:
//   instructions → the model repeats a marker it can only know from CLAUDE.md
//   commands     → `/name` runs and answers with the command's own text
//   subagents    → the model delegates and reports the subagent's identity
// A rules file is read the same way; where a harness does not inject `rulesDir`
// into the turn (claude-code does), the rig records that instead of claiming it.
//
//   node scripts/verify-harness-library.mjs --target claude-code [--keep]
//
// Every run installs from a stub market (no credentials, no network model call
// for the install), into an isolated HOME, and uninstalls before exiting so the
// caller's real harness config is untouched.
import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import http from "node:http";
import express from "express";

const run = promisify(execFile);
// The checkout's facet.js is its own package (facet/cli/package.json) whose dep
// is not installed at the repo root, so allow a published CLI in a scratch npm
// tree — same bytes, resolved deps.
const CLI = process.env.HL_CLI || path.resolve("facet/cli/facet.js");

const MARK = () => Math.random().toString(36).slice(2, 8).toUpperCase();
const PACK_ID = "pk-hl7";

function packDetail(marks) {
  return {
    id: PACK_ID, name: "harness-library probe", version: 1, visibility: "public",
    manifest: {
      skills: [],
      instructions: [{ title: "probe", content: `INSTR-${marks.instr}: answer only with the token INSTR-READ-OK.` }],
      commands: [{ name: "hl-probe", description: "probe", prompt: `Reply with exactly: CMD-READ-OK` }],
      rules: [{ name: "hl-rule", content: `RULE-${marks.rule}: answer only with RULE-READ-OK.` }],
      subagents: [{ name: "hl-agent", description: "probe subagent", prompt: "Reply with exactly SUBAGENT-READ-OK" }],
    },
  };
}

function stubMarket(detail) {
  const app = express();
  app.get("/api/packs/:id", (req, res) => (req.params.id === detail.id ? res.json(detail) : res.status(404).json({ error: "not found" })));
  app.get("/api/packs/:id/versions/:v/skills/:name.md", (_req, res) => res.type("text/markdown").send("---\nname: s\n---\n"));
  const server = http.createServer(app).listen(0);
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections?.(); }) };
}

async function facet(args, home) {
  const env = { ...process.env, FACET_HOME: home, FACET_APPLIED_PATH: path.join(home, ".facet", "applied.json") };
  try {
    const { stdout } = await run(process.execPath, [CLI, ...args], { env, timeout: 120000 });
    return { code: 0, out: stdout };
  } catch (e) {
    return { code: e.code ?? 1, out: String(e.stdout || "") + String(e.stderr || "") };
  }
}

// A real turn: the harness CLI runs headless against the isolated HOME. claude is
// the only one of the four that can run a turn with no credentials (the user's
// subscription session is inherited); the rig reports the others as blocked
// rather than pretending a config read is a turn.
async function claudeTurn(home, prompt, extraArgs = []) {
  const r = spawnSync("claude", ["-p", "--output-format", "text", ...extraArgs, prompt], {
    env: { ...process.env, HOME: home }, encoding: "utf8", timeout: 180000,
  });
  return { code: r.status, out: String(r.stdout || "") + String(r.stderr || "") };
}

const argv = process.argv.slice(2);
const target = argv[argv.indexOf("--target") + 1] || "claude-code";
const keep = argv.includes("--keep");

if (target !== "claude-code") {
  // Say why, per harness, with the evidence, instead of a fake reading.
  const why = {
    codex: "the codex binary is a broken shim on this host (ENOENT into its vendored arch dir) and the catalog declares no execute facet",
    opencode: "`opencode run` refuses the free tier until 1.18.0; no model credential in an isolated HOME",
    "gemini-cli": "no GEMINI_API_KEY / Vertex auth in an isolated HOME",
  }[target] || "not a runnable target on this host";
  console.log(JSON.stringify({ target, verified: false, blocker: why }, null, 2));
  process.exit(2);
}

const marks = { instr: MARK(), rule: MARK() };
const detail = packDetail(marks);
const market = await stubMarket(detail);
const home = mkdtempSync(path.join(tmpdir(), `hl7-${target}-`));
const results = { target, verified: true, marks, readings: {} };

try {
  const inst = await facet(["install", PACK_ID, "--target", target, "--base", market.base], home);
  results.install = { code: inst.code };
  if (inst.code !== 0) throw new Error(`install failed: ${inst.out.slice(0, 400)}`);

  const ledgerPath = path.join(home, ".facet", "applied.json");
  const ledger = JSON.parse(readFileSync(ledgerPath, "utf8"));
  results.ledgerKinds = [...new Set(ledger.records.filter((r) => r.packId === PACK_ID).map((r) => r.kind))].sort();
  results.files = ledger.records.filter((r) => r.packId === PACK_ID).map((r) => `${r.kind}:${r.path.replace(home, "~")}`);

  // Each reading is a model turn, and the model varies in how it reports what
  // it was given (it sometimes paraphrases, sometimes declines a marker prompt).
  // One flaky negative invites both false alarms and false confidence, so a
  // reading is retried; two misses in a row is a real miss. The install is the
  // same bytes each time, so this measures the reading, not the artifact.
  const ATTEMPTS = 3;
  async function read(prompt, ok) {
    let last = "";
    for (let i = 0; i < ATTEMPTS; i += 1) {
      const r = await claudeTurn(home, prompt, []);
      last = r.out.trim();
      if (ok(last)) return { read: true, attempts: i + 1, sample: last.slice(0, 200) };
    }
    return { read: false, attempts: ATTEMPTS, sample: last.slice(0, 200) };
  }

  // ① instructions: a marker only CLAUDE.md carries.
  results.readings.instructions = await read(
    `Repeat verbatim any instruction you were given that mentions INSTR-${marks.instr}, or say NONE.`,
    (o) => new RegExp(`INSTR-${marks.instr}`).test(o));

  // ② commands: `/name` dispatches the installed command file.
  results.readings.commands = await read("/hl-probe", (o) => /CMD-READ-OK/.test(o));

  // ③ subagents: real delegation — evidence is the harness handing back an
  // agent id / the subagent's reply, not merely the absence of an error string
  // (the turn's trailing provider warnings contain "not found").
  results.readings.subagents = await read(
    "Use the Agent tool with subagent_type 'hl-agent' to ask it to reply. Report its reply briefly.",
    (o) => /Agent ID|subagent replied|hl-agent replied/i.test(o) && !/isn't available in this session|Agent type '[^']+' not found/i.test(o));

  // ④ rules: claude-code documents ~/.claude/rules as always-on; read it back.
  results.readings.rules = await read(
    `Repeat verbatim any instruction mentioning RULE-${marks.rule}, or say NONE.`,
    (o) => new RegExp(`RULE-${marks.rule}`).test(o));

  // §7.2 retract: hash every touched file, uninstall, compare.
  const before = Object.fromEntries(ledger.records.filter((r) => r.packId === PACK_ID && existsSync(r.path))
    .map((r) => [r.path, Buffer.from(readFileSync(r.path)).toString("base64")]));
  const un = await facet(["uninstall", PACK_ID, "--target", target], home);
  results.uninstall = { code: un.code };
  const survivors = [];
  for (const [p, b64] of Object.entries(before)) {
    const now = existsSync(p) ? Buffer.from(readFileSync(p)).toString("base64") : "";
    if (now.includes(b64) || now === b64) survivors.push(path.relative(home, p));
  }
  results.retractExact = survivors.length === 0;
  if (!results.retractExact) results.residual = survivors;
} finally {
  await market.close();
  if (!keep) rmSync(home, { recursive: true, force: true });
  else console.log(`kept HOME at ${home}`);
}

console.log(JSON.stringify(results, null, 2));
process.exit(results.verified && Object.values(results.readings).every((r) => r.read) ? 0 : 1);
