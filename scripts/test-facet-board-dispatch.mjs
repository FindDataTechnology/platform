#!/usr/bin/env node
// ── Board dispatch write face (openspec: facet-local-board group 3) ──────────
//
// The claims under test are the ones that cannot be checked by reading code:
//   3.1 a wave dispatch lands tasks in the SAME fleets.db ledger and answers with
//       the ledger's own per-task verdict (real tide engine, fake ACP runner),
//       and an empty changes list is refused WITHOUT opening a wave;
//   3.2/3.5 one post = one ACP turn, and a turn that did not finish (`ok:false`,
//       non-end_turn stop, unparsable output) is returned AS-IS, never as "已派";
//   3.4/3.5 a missing ACP agent is a named 503 and leaves no wave residue;
//   3.3 the subprocess argv is the CLI's own (`facet chat --harness acp ...`),
//       with `--prompt` last so the prompt can never be read as a flag value.
//
//   node --test scripts/test-facet-board-dispatch.mjs

import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { promisify } from "node:util";

import express from "express";
import { createFleetDatabase } from "../facet/fleets-db.js";
import {
  buildAssignArgs,
  facetChatArgs,
  facetLaunchCommand,
  parseChatResult,
  probeAcpAgent,
  registerBoardRoutes,
  runAssign,
  validateWaveDispatch,
  resolveRepoBinding,
  boardTaskId,
  LOCAL_OWNER_EMAIL,
} from "../facet/board-dispatch.js";
import { dispatchOffered } from "../server/tide-dispatch.js";
import { getTask, listTaskLedger, listWaves } from "../lib/wave-ledger.js";

const run = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");

// A throwaway git worktree whose `tasks.md` is the acceptance target. The gate
// reads REAL files, so the fixture must be a real worktree with a real base sha
// — that is what makes "the gate said pass" evidence instead of a mock.
function makeWorktree(change, tasksText) {
  const dir = mkdtempSync(path.join(tmpdir(), "facet-board-repo-"));
  const changeDir = path.join(dir, "openspec", "changes", change);
  mkdirSync(path.join(changeDir, "specs", "cap"), { recursive: true });
  writeFileSync(path.join(changeDir, "tasks.md"), tasksText);
  // A minimal VALID delta, so the gate's `openspec` check is judged (pass) rather
  // than failing the whole verdict for a fixture that never declared requirements.
  writeFileSync(
    path.join(changeDir, "specs", "cap", "spec.md"),
    "# Delta: cap\n\n## ADDED Requirements\n\n### Requirement: 一条要求\n\n系统 SHALL 做一件事。\n\n#### Scenario: 一次运行\n\n- **WHEN** 跑一次\n- **THEN** 得到结果\n",
  );
  const g = (args) => execFileSync("git", ["-C", dir, "-c", "user.email=board@local", "-c", "user.name=board", ...args], { encoding: "utf8" });
  g(["init", "-q"]);
  g(["add", "openspec"]);
  g(["commit", "-q", "-m", "fixture"]);
  return dir;
}

// ── Harness ─────────────────────────────────────────────────────────────────

async function startBoard(overrides = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "facet-board-dispatch-"));
  // Hermetic preference plane: the routes read the SAME harness.json the CLI
  // writes; without this pin the outcome would drift with the machine's config.
  const prevPrefs = process.env.FACET_HARNESS_CONFIG;
  process.env.FACET_HARNESS_CONFIG = path.join(dir, "harness.json");
  // Hermetic wave ledger: registerBoardRoutes points the ledger at tideDbPath(),
  // which reads TIDE_DB — without this pin every run leaves real waves/tasks in
  // ~/.facet/tide.db and the next run's "no wave minted" assertions read them.
  const prevTideDb = process.env.TIDE_DB;
  process.env.TIDE_DB = path.join(dir, "tide.db");
  const dataRoot = path.join(dir, "data");
  const fleetDb = createFleetDatabase({ file: path.join(dataRoot, "fleets.db") });
  const repo = overrides.repo ?? REPO;
  const fleet = fleetDb.createFleet({
    id: "flt_board",
    name: "看板试跑队",
    ownerEmail: LOCAL_OWNER_EMAIL,
    workspace: { root: repo },
  });
  const member = fleetDb.createMember({ id: "mem_eng", fleetId: fleet.id, title: "工程岗", ref: "engineer" });

  const app = express();
  app.use(express.json());
  registerBoardRoutes(app, {
    // The local posture's resolver: a header stands in for "the owner".
    resolveUser: (req) => (req.headers["x-board-user"] === "owner" ? { email: LOCAL_OWNER_EMAIL, groups: [] } : null),
    fleetDb,
    dataRoot,
    adminGroups: [],
    probeAgent: overrides.probeAgent ?? (() => ({ ok: true, command: "fake-acp" })),
    runner: overrides.runner ?? null,
    dispatch: overrides.dispatch ?? null,
    assignTurn: overrides.assignTurn ?? null,
    ...(overrides.cardBuilder ? { cardBuilder: overrides.cardBuilder } : {}),
    git: overrides.git ?? null,
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  return {
    dir,
    port,
    fleet,
    member,
    repo,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      if (prevPrefs === undefined) delete process.env.FACET_HARNESS_CONFIG;
      else process.env.FACET_HARNESS_CONFIG = prevPrefs;
      if (prevTideDb === undefined) delete process.env.TIDE_DB;
      else process.env.TIDE_DB = prevTideDb;
      rmSync(dir, { recursive: true, force: true });
      if (overrides.repo) rmSync(overrides.repo, { recursive: true, force: true });
    },
    async call(method, p, body, { asUser = true } = {}) {
      const res = await fetch(`http://127.0.0.1:${port}${p}`, {
        method,
        headers: { "content-type": "application/json", ...(asUser ? { "x-board-user": "owner" } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const json = await res.json().catch(() => null);
      return { status: res.status, body: json };
    },
  };
}

// Real tide engine, fake worker, real gate: this is the "落台账 + gate 结论"
// path, not a stub of it.
const fakeRunner = {
  name: "fake-acp",
  async runTask() {
    return { text: "done", stopReason: "end_turn", facetSessionId: "sess_fake" };
  },
};
const dispatchGated = (args) =>
  // One convergence round with a FAKE observation (nothing was written by the
  // fake worker), then the REAL gate over the fixture's tasks.md. turnDeadlineMs
  // 0 keeps the per-turn timer out of the test process.
  dispatchOffered({
    ...args,
    convergenceRounds: 1,
    probe: async () => ({ observed: true, reason: "fixture", files: [], anyFiles: [], commits: null }),
    heartbeatMs: 0,
    turnDeadlineMs: 0,
  });

// ── 3.1 wave dispatch ───────────────────────────────────────────────────────

test("3.1 wave dispatch lands a ledger task; the panel reads the gate verdict", async () => {
  const repo = makeWorktree("facet-local-board", "# Tasks\n\n- [x] 1.1 done\n");
  const board = await startBoard({ repo, runner: fakeRunner, dispatch: dispatchGated });
  try {
    const r = await board.call("POST", `/api/fleets/${board.fleet.id}/wave/dispatch`, { changes: ["facet-local-board"] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.waveId, "a wave id comes back (it is the ledger's id)");
    assert.equal(r.body.results.length, 1);
    assert.equal(r.body.results[0].changeId, "facet-local-board");
    assert.equal(r.body.results[0].ok, true, "the turn itself finished");
    assert.equal(r.body.results[0].status, "ready", "a fake tree has no CI verdict, so the gate keeps it re-runnable — not done");
    // The gate DID judge the acceptance criterion (real file read); it could not
    // judge ci/openspec in a fixture, so the verdict stays `unknown` — which is
    // the whole point: unknown never reads as pass.
    const acceptance = r.body.results[0].gate?.checks?.find((c) => c.id === "acceptance");
    assert.equal(acceptance?.status, "pass", JSON.stringify(r.body.results[0].gate));
    assert.equal(r.body.results[0].gate?.verdict, "unknown");
    assert.ok((r.body.results[0].gate?.missing ?? []).length > 0, "unjudged checks are named");

    const rows = listTaskLedger(r.body.waveId);
    assert.equal(rows.length, 1, "exactly one task row in this wave");
    assert.equal(rows[0].changeId, "facet-local-board");
    assert.equal(rows[0].status, "ready");
    const stored = getTask(rows[0].taskId);
    assert.equal(stored.evidenceRef.verdict, "unknown");
    assert.equal(stored.evidenceRef.checks.find((c) => c.id === "acceptance").status, "pass");
    // The card carries the change's acceptance probe (the tasks.md tick), so the
    // hotwire is not a free pass.
    assert.equal(stored.card.acceptance[0].kind, "file-contains");
    // The card is a run-card: the deadline the route asked for is what landed.
    assert.equal(stored.card.deadline.seconds_max, 1800);

    // The task-level read face agrees with the ledger (same fleets.db).
    const panel = await board.call("GET", `/api/fleets/${board.fleet.id}/tasks`);
    assert.equal(panel.status, 200);
    assert.equal(panel.body.tasks.length, 1);
    assert.equal(panel.body.tasks[0].taskId, rows[0].taskId);
    assert.equal(panel.body.tasks[0].gateVerdict, "unknown");
    assert.match(panel.body.tasks[0].blocked.reasons.join(" "), /ci|openspec/);
    assert.equal(panel.body.counts.ready, 1);
  } finally {
    await board.close();
  }
});

test("3.1 a failing gate blocks the task and the panel names the failing check", async () => {
  const repo = makeWorktree("facet-blocked", "# Tasks\n\n- [ ] 1.1 NOT done\n");
  const board = await startBoard({ repo, runner: fakeRunner, dispatch: dispatchGated });
  try {
    const r = await board.call("POST", `/api/fleets/${board.fleet.id}/wave/dispatch`, { changes: ["facet-blocked"] });
    assert.equal(r.body.results[0].status, "blocked");
    assert.equal(r.body.results[0].gate?.verdict, "fail");
    const panel = await board.call("GET", `/api/fleets/${board.fleet.id}/tasks`);
    assert.equal(panel.body.tasks[0].status, "blocked");
    assert.equal(panel.body.tasks[0].gateVerdict, "fail");
    assert.ok(panel.body.tasks[0].blocked.reasons.length > 0, "卡点原因 is not empty");
    assert.match(panel.body.tasks[0].blocked.reasons.join(" "), /ticks|not pass/);
  } finally {
    await board.close();
  }
});

test("3.1 an empty changes list is refused and opens NO wave", async () => {
  const board = await startBoard({ runner: fakeRunner, dispatch: dispatchGated });
  try {
    const r = await board.call("POST", `/api/fleets/${board.fleet.id}/wave/dispatch`, { changes: ["  ", ""] });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, "BOARD_NOTHING_TO_DISPATCH");
    assert.equal(listWaves({ fleetId: board.fleet.id }).length, 0, "no empty wave was minted");
  } finally {
    await board.close();
  }
});

test("3.4 a missing ACP agent is a named 503 with zero residue", async () => {
  const board = await startBoard({
    runner: fakeRunner,
    dispatch: dispatchGated,
    probeAgent: () => ({ ok: false, missing: "claude-code-acp", error: "本机没有 ACP agent（stdio）" }),
  });
  try {
    const r = await board.call("POST", `/api/fleets/${board.fleet.id}/wave/dispatch`, { changes: ["facet-local-board"] });
    assert.equal(r.status, 503);
    assert.equal(r.body.code, "ACP_AGENT_MISSING");
    assert.equal(r.body.missing, "claude-code-acp");
    assert.equal(listWaves({ fleetId: board.fleet.id }).length, 0, "nothing was opened before the preflight");
  } finally {
    await board.close();
  }
});

test("unauthenticated and non-owned fleets answer 401 / 404 without leaking existence", async () => {
  const board = await startBoard({ runner: fakeRunner, dispatch: dispatchGated });
  try {
    const anon = await board.call("POST", `/api/fleets/${board.fleet.id}/wave/dispatch`, { changes: ["x"] }, { asUser: false });
    assert.equal(anon.status, 401);
    const missing = await board.call("POST", "/api/fleets/flt_nope/wave/dispatch", { changes: ["x"] });
    assert.equal(missing.status, 404);
  } finally {
    await board.close();
  }
});

// ── 3.2 / 3.5 one post = one turn ───────────────────────────────────────────

test("3.2 a refused turn returns its own stopReason, not a success", async () => {
  const board = await startBoard({
    assignTurn: async () => ({ ok: false, code: "BOARD_ASSIGN_NOT_OK", stopReason: "max_tokens", text: "half an answer", packId: null, agentId: "engineer" }),
  });
  try {
    const r = await board.call("POST", `/api/fleets/${board.fleet.id}/assign`, { memberId: board.member.id, prompt: "说一句" });
    assert.equal(r.status, 502);
    assert.equal(r.body.ok, false);
    assert.equal(r.body.stopReason, "max_tokens");
    assert.equal(r.body.text, "half an answer");
    assert.equal(r.body.agentId, "engineer");
  } finally {
    await board.close();
  }
});

test("3.2 a finished turn returns text + stopReason", async () => {
  const board = await startBoard({
    assignTurn: async () => ({ ok: true, stopReason: "end_turn", text: "收到", sessionId: "sess_1", packId: "pack_x", agentId: "engineer", work: REPO }),
  });
  try {
    const r = await board.call("POST", `/api/fleets/${board.fleet.id}/assign`, { memberId: board.member.id, prompt: "说一句" });
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.stopReason, "end_turn");
    assert.equal(r.body.text, "收到");
    assert.equal(r.body.sessionId, "sess_1");
  } finally {
    await board.close();
  }
});

test("3.2 a missing member / empty prompt is refused (400 / 404)", async () => {
  const board = await startBoard({ assignTurn: async () => ({ ok: true, stopReason: "end_turn", text: "" }) });
  try {
    assert.equal((await board.call("POST", `/api/fleets/${board.fleet.id}/assign`, { memberId: board.member.id, prompt: "  " })).status, 400);
    assert.equal((await board.call("POST", `/api/fleets/${board.fleet.id}/assign`, { memberId: "mem_nope", prompt: "hi" })).status, 404);
  } finally {
    await board.close();
  }
});

test("3.5 runAssign passes a not-ok / unparsable turn through unchanged", async () => {
  const okTurn = await runAssign({
    member: { ref: "engineer" },
    prompt: "ping",
    exec: async () => ({ stdout: 'noise line\n{"ok":true,"text":"pong","stopReason":"end_turn","sessionId":"s9"}\n', stderr: "" }),
  });
  assert.equal(okTurn.ok, true);
  assert.equal(okTurn.stopReason, "end_turn");
  assert.equal(okTurn.text, "pong");
  assert.equal(okTurn.sessionId, "s9");
  assert.equal(okTurn.agentId, "engineer");

  const refused = await runAssign({
    prompt: "ping",
    exec: async () => ({ stdout: '{"ok":false,"text":"","stopReason":"refusal","error":"no provider"}\n', stderr: "" }),
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.stopReason, "refusal");
  assert.equal(refused.code, "BOARD_ASSIGN_NOT_OK");

  const unparsable = await runAssign({
    prompt: "ping",
    exec: async () => ({ stdout: "provider 未配置\n", stderr: "boom" }),
  });
  assert.equal(unparsable.ok, false);
  assert.equal(unparsable.code, "BOARD_ASSIGN_UNPARSABLE");
  assert.match(unparsable.error, /JSON/);

  const crashed = await runAssign({
    prompt: "ping",
    exec: async () => {
      throw Object.assign(new Error("spawn facet ENOENT"), { stderr: "ENOENT" });
    },
  });
  assert.equal(crashed.ok, false);
  assert.equal(crashed.code, "BOARD_ASSIGN_SPAWN_FAILED");
});

// ── 3.3 / 3.4 the substrate is the CLI's ────────────────────────────────────

test("3.3 the argv is `facet chat --harness acp`, with --prompt last", () => {
  const { command, args } = buildAssignArgs({ prompt: "--target not-a-flag", work: REPO, packId: "pack_x", agentId: "engineer" });
  const tail = args.slice(-2);
  assert.deepEqual(tail, ["--prompt", "--target not-a-flag"], "the prompt is the last pair — it can never be a flag value");
  assert.ok(args.includes("chat") && args.includes("--harness") && args.includes("acp"));
  assert.ok(args.includes("--json"));
  const packAt = args.indexOf("--pack");
  assert.ok(packAt > 0 && args[packAt + 1] === "pack_x");
  const agentAt = args.indexOf("--agent");
  assert.ok(agentAt > 0 && args[agentAt + 1] === "engineer");
  assert.ok(packAt < args.indexOf("--prompt") && agentAt < args.indexOf("--prompt"));
  assert.equal(parseChatResult('{"stopReason":"end_turn"}').stopReason, "end_turn");
  assert.equal(parseChatResult("not json"), null);
  // The launch resolves to this tree's CLI (node facet/cli/facet.js) — a stale
  // global `facet` must not silently answer for a repo-local board.
  const launch = facetLaunchCommand({ repoRoot: REPO });
  assert.equal(launch.command, process.execPath);
  assert.deepEqual(launch.prefix, [path.join(REPO, "facet", "cli", "facet.js")]);
  assert.equal(facetChatArgs({ prompt: "p", work: null }).args.length > 0, true);
  assert.ok(command);
});

test("3.3 every flag the board passes exists in the CLI's own chat catalog", async () => {
  // Pinned against the shipped catalog, so a renamed flag fails HERE instead of
  // at dispatch time (the board builds argv itself — see design D3's note on
  // why scripts/tide.mjs must not be imported).
  const src = readFileSync(path.join(REPO, "facet", "cli", "facet.js"), "utf8");
  const chatBlock = src.slice(src.indexOf('name: "chat"'), src.indexOf('name: "run"'));
  const used = ["--harness", "--mode", "--json", "--pack", "--agent", "--model", "--work", "--prompt"];
  for (const flag of used) {
    assert.ok(chatBlock.includes(flag), `facet chat advertises ${flag}`);
  }
});

test("3.4 probeAcpAgent names the missing binary / env key", () => {
  const missingEnv = probeAcpAgent({ env: { FACET_ACP_BIN: "/nope/acp" }, exists: () => false, findOnPath: () => null });
  assert.equal(missingEnv.ok, false);
  assert.equal(missingEnv.missing, "FACET_ACP_BIN");
  assert.match(missingEnv.error, /\/nope\/acp/);

  const missingAll = probeAcpAgent({ env: { PATH: "/nonexistent" }, exists: () => false, findOnPath: () => null });
  assert.equal(missingAll.ok, false);
  assert.equal(missingAll.missing, "claude-code-acp");
  assert.match(missingAll.error, /FACET_ACP_BIN/);

  const found = probeAcpAgent({ env: {}, exists: () => false, findOnPath: (n) => (n === "claude-agent-acp" ? "/usr/local/bin/claude-agent-acp" : null) });
  assert.equal(found.ok, true);
  assert.equal(found.command, "/usr/local/bin/claude-agent-acp");
});

// ── validation / binding are pure ───────────────────────────────────────────

test("validateWaveDispatch dedupes, bounds the limit, and refuses empties", () => {
  assert.deepEqual(validateWaveDispatch({ changes: ["a", "a", " b "], limit: 3 }), { ok: true, changes: ["a", "b"], limit: 3 });
  assert.equal(validateWaveDispatch({ changes: [], limit: 2 }).code, "BOARD_NOTHING_TO_DISPATCH");
  assert.equal(validateWaveDispatch({}).status, 400);
  assert.equal(validateWaveDispatch({ changes: ["a"], limit: 99 }).limit, 8, "bounded");
  assert.equal(validateWaveDispatch({ changes: ["a"], limit: -1 }).limit, 1, "non-positive falls back to 1");
});

test("resolveRepoBinding refuses rather than inventing a base sha", async () => {
  const noRoot = resolveRepoBinding({ fleet: { workspace: null }, body: {}, exists: () => true });
  assert.equal(noRoot.ok, false);
  assert.equal(noRoot.code, "BOARD_REPO_UNKNOWN");

  const absent = resolveRepoBinding({ fleet: { workspace: { root: "/definitely/absent" } }, body: {}, exists: () => false });
  assert.equal(absent.code, "BOARD_REPO_MISSING");

  const real = resolveRepoBinding({ fleet: { workspace: { root: REPO } }, body: {} });
  assert.equal(real.ok, true);
  assert.equal(real.repo, REPO);
  const head = (await run("git", ["rev-parse", "HEAD"], { cwd: REPO, encoding: "utf8" })).stdout.trim();
  assert.equal(real.baseSha, head);

  const notGit = resolveRepoBinding({ fleet: { workspace: { root: tmpdir() } }, body: {}, exists: () => true, git: () => { throw new Error("not a git repository"); } });
  assert.equal(notGit.code, "BOARD_NOT_A_GIT_WORKTREE");
});

test("boardTaskId keeps the ledger's global primary key unique across waves", () => {
  assert.equal(boardTaskId("facet-x", { taken: false }), "board-facet-x");
  assert.equal(boardTaskId("facet-x", { taken: true, waveId: "wave-1" }), "board-facet-x@wave-1");
});

// ── Preference plane (user 2026-12-10): the board honours harness.json ──────

test("4.1 resolveBoardLane: priority decides; explicit wins; model/caps follow", async () => {
  const { resolveBoardLane } = await import("../facet/board-dispatch.js");
  const config = {
    default: null, packs: {}, agents: {},
    models: { doubao: "deepseek-v4.1-flash", claude: "deepseek-flash" },
    priority: ["doubao", "claude"],
    limits: { total: 11, perHarness: { doubao: 7, claude: 5 } },
    subagents: "max",
  };
  // priority first available
  let lane = resolveBoardLane({ config, available: ["claude"] });
  assert.equal(lane.harness, "claude");
  assert.equal(lane.origin, "priority");
  assert.equal(lane.model, "deepseek-flash");
  assert.equal(lane.caps.perHarness, 5);
  assert.equal(lane.caps.total, 11);
  assert.equal(lane.subagents, "max");
  // explicit beats priority
  lane = resolveBoardLane({ explicitHarness: "claude", config, available: ["doubao", "claude"] });
  assert.equal(lane.harness, "claude");
  assert.equal(lane.origin, "explicit");
  // explicit model beats config
  lane = resolveBoardLane({ explicitHarness: "doubao", explicitModel: "m-x", config });
  assert.equal(lane.model, "m-x");
  // no config at all: the builtin still falls back to the "acp" alias the board always spoke
  lane = resolveBoardLane({ config: { default: null, packs: {}, agents: {}, models: {}, priority: [], limits: {} } });
  assert.equal(lane.harness, "acp");
  assert.equal(lane.model, null);
  assert.equal(lane.caps.perHarness, Infinity);
});

test("4.2 GET/POST /api/harness-prefs round-trips the same file the CLI writes", async () => {
  const board = await startBoard();
  try {
    const unauthed = await board.call("GET", "/api/harness-prefs", undefined, { asUser: false });
    assert.equal(unauthed.status, 401);

    const initial = await board.call("GET", "/api/harness-prefs");
    assert.equal(initial.status, 200);
    assert.deepEqual(initial.body.priority, []);

    const bad = await board.call("POST", "/api/harness-prefs", { subagents: "sometimes" });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /max\|prefer\|off/);

    const badLimit = await board.call("POST", "/api/harness-prefs", { limits: { total: -3 } });
    assert.equal(badLimit.status, 400);

    const ok = await board.call("POST", "/api/harness-prefs", {
      priority: ["Doubao", "claude"],
      models: { doubao: "deepseek-v4.1-flash" },
      limits: { total: 11, perHarness: { doubao: 7, claude: 5 } },
      subagents: "max",
    });
    assert.equal(ok.status, 200);

    const after = await board.call("GET", "/api/harness-prefs");
    assert.deepEqual(after.body.priority, ["doubao", "claude"], "names are normalised to lowercase");
    assert.equal(after.body.models.doubao, "deepseek-v4.1-flash");
    assert.equal(after.body.limits.total, 11);
    assert.equal(after.body.subagents, "max");

    // the CLI's own reader sees exactly what the board wrote
    const { loadHarnessConfig } = await import("../facet/cli/harness-config.mjs");
    const cfg = loadHarnessConfig();
    assert.deepEqual(cfg.priority, ["doubao", "claude"]);
    assert.equal(cfg.subagents, "max");
  } finally {
    await board.close();
  }
});

test("4.3 boardPromptFor carries the sub-agent preference; boardPromptFor() default is prefer", async () => {
  const { boardPromptFor } = await import("../facet/board-dispatch.js");
  assert.match(boardPromptFor("x", { subagents: "max" }), /SUB-AGENTS \(max\)/);
  assert.match(boardPromptFor("x"), /SUB-AGENTS \(prefer\)/);
  assert.doesNotMatch(boardPromptFor("x", { subagents: "off" }), /SUB-AGENTS/);
});
