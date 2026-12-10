// ── Facet local board: identity posture + dispatch write face ────────────────
// (openspec: facet-local-board, design D1/D3)
//
// Two things live here, both about the LOCAL board posture:
//
//   A. the identity fallback's SECURITY PREDICATE (design D1). Facet's
//      `resolveUser` returns `owner@local` for anonymous callers ONLY when the
//      process is bound to a loopback address and login is not configured. The
//      predicate is a pure function here (not inside `facet/index.js`) because
//      that file is a boot script — importing it starts a server, so nothing in
//      it can be unit-tested. `facet/index.js` imports these two fns.
//
//   B. the dispatch write face (design D3): tide wave dispatch and single-post
//      assignment over the SAME wave ledger and the SAME ACP substrate the CLI
//      uses. Nothing here invents an executor:
//        · wave  → server/tide-dispatch.js::dispatchOffered (in-process)
//        · post  → subprocess `facet chat --harness acp --json` (argv from
//                  scripts/tide.mjs::facetChatArgs — one argv builder, no second
//                  subprocess wrapper)
//
// Honesty rules carried from the change:
//   · no changes → 400 "无可派发项", never an empty wave (spec)
//   · missing ACP agent → 5xx naming the binary; a provider fault surfaces the
//     CLI's own message verbatim (never a silent "dispatched")
//   · `ok:false` / non-end_turn turns are returned as-is, never recorded as
//     success
//   · authorization is the SAME `canSee` rule the fleet routes use: the owner
//     of the fleet, or an admin. A local board's owner is `owner@local`.

import { execFile, execFileSync } from "node:child_process";
import { accessSync, constants, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Router } from "express";
import {
  configureWaveLedgerDb,
  createWave,
  getWaveLedger,
  listWaves,
  listTaskLedger,
  listTaskOffers,
  getTask,
  listTaskEvents,
  offerTask,
  admitSession,
  closeSession,
} from "../lib/wave-ledger.js";
import { registerTideCard, dispatchOffered } from "../server/tide-dispatch.js";
import { tideDbPath } from "./tide-overview-routes.js";
import { buildTideTaskCard } from "../server/tide-task-card.js";
import { localAcpSpawnSpec, availableLocalHarnesses } from "../server/acp-local-harnesses.js";
import { buildTaskPanel } from "../server/workbench/index.js";
import {
  loadHarnessConfig,
  saveHarnessConfig,
  harnessConfigPath,
  resolveHarness,
  resolvePreferredHarness,
  resolveHarnessModel,
  harnessLimitFor,
  validateHarnessPrefs,
} from "./cli/harness-config.mjs";

const execFileAsync = promisify(execFile);

// Repo root, from this module's own URL. Under a bundle this is the bundle's
// directory, which simply means "no repo CLI beside me" — see facetLaunchCommand.
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(MODULE_DIR, "..");

/** The local single-user identity (mirrors server.js's `owner@local` precedent). */
export const LOCAL_OWNER_EMAIL = "owner@local";

// ── A. Local identity posture (design D1) ────────────────────────────────────

/**
 * Is `host` an address only this machine can reach? Pure.
 *
 * `127.0.0.1`/`::1` (and the `[::1]` URL spelling) are loopback. The EMPTY
 * value means "unset", and Node binds ALL interfaces for that — so unset is
 * NOT loopback (the fallback must stay off, or a config-less facet run would be
 * a passwordless owner on the public address).
 */
export function isLoopbackHost(host) {
  const raw = String(host ?? "").trim().toLowerCase();
  if (!raw) return false;
  const bare = raw.startsWith("[") && raw.endsWith("]") ? raw.slice(1, -1) : raw;
  return bare === "localhost" || bare === "127.0.0.1" || bare === "::1" || bare === "0:0:0:0:0:0:0:1";
}

/**
 * The posture one process boots into. Pure.
 *
 * `localMode` true ⇒ anonymous requests resolve to `owner@local`; that is the
 * ONLY thing the fallback is gated on, and it is gated on BOTH facts: no login
 * is configured AND the binding is loopback. Any other combination stays
 * anonymous (401), which is what the spec's "非 loopback 关闭回落" scenario
 * requires — the免登录 administrator must never be reachable off-machine.
 */
export function localIdentityPosture({ loginEnabled, host } = {}) {
  if (loginEnabled) {
    return { localMode: false, loopback: isLoopbackHost(host), reason: "login_enabled" };
  }
  if (!isLoopbackHost(host)) {
    return { localMode: false, loopback: false, reason: host ? "bind_not_loopback" : "bind_not_loopback_unset" };
  }
  return { localMode: true, loopback: true, reason: "loopback_no_login" };
}

/** Identity for an anonymous, loopback, login-less request. Pure. */
export function localIdentity() {
  return { email: LOCAL_OWNER_EMAIL, groups: [], via: "local" };
}

// ── B. Request validation / binding resolution (design D3) ───────────────────

/** Wall between this face and abuse: one dispatch turn is bounded. */
const MAX_LIMIT = 8;

/**
 * Validate a wave-dispatch body into the one shape the route acts on. Pure.
 *
 * `changes` is required and non-empty: the spec says an empty list must answer
 * "无可派发项" and MUST NOT open a wave (an empty wave reads as a successful
 * dispatch in every downstream view).
 */
export function validateWaveDispatch(body = {}, { maxLimit = MAX_LIMIT } = {}) {
  const raw = body?.changes;
  const changes = (Array.isArray(raw) ? raw : [])
    .map((c) => (typeof c === "string" ? c.trim() : ""))
    .filter(Boolean);
  const deduped = [...new Set(changes)];
  if (deduped.length === 0) {
    return { ok: false, status: 400, code: "BOARD_NOTHING_TO_DISPATCH", error: "无可派发项：changes 为空（不会起空波次）" };
  }
  const n = Number(body?.limit);
  const limit = Number.isFinite(n) && n > 0 ? Math.min(maxLimit, Math.floor(n)) : 1;
  return { ok: true, changes: deduped, limit };
}

/** Task id for one change. Pure; `taken` says the id is already in the ledger. */
export function boardTaskId(change, { taken = false, waveId = null } = {}) {
  const base = `board-${change}`;
  // The ledger's task_id is a GLOBAL primary key, so a second wave for the same
  // change must not collide; the wave id is the disambiguator the operator will
  // actually recognise in `tide list`.
  return taken ? `${base}@${waveId ?? "wave"}` : base;
}

/** The open wave of one fleet, or null. Pure over injected ledger reads. */
export function openWaveOf(fleetId, { listWavesFn = listWaves, getWaveFn = getWaveLedger } = {}) {
  if (!fleetId) return null;
  for (const wid of listWavesFn({ fleetId })) {
    const row = getWaveFn(wid);
    if (row && row.status === "open") return row;
  }
  return null;
}

/**
 * Where a card's repo/base/branch come from. Pure over an injected `git`.
 *
 * Order: explicit body → the fleet's own workspace root → refuse. Refusing is
 * the honest answer: a card without a real base sha cannot be dispatched (the
 * ledger requires it), and inventing one would make the deliverable probe read
 * a tree it was never bound to.
 */
export function resolveRepoBinding({ fleet = null, body = {}, git = null, exists = existsSync } = {}) {
  const explicitRepo = typeof body?.repo === "string" && body.repo.trim() ? path.resolve(body.repo.trim()) : null;
  const fleetRoot = fleet?.workspace?.root ? path.resolve(String(fleet.workspace.root)) : null;
  const repo = explicitRepo ?? fleetRoot;
  if (!repo) {
    return {
      ok: false,
      status: 400,
      code: "BOARD_REPO_UNKNOWN",
      error: "无法定位仓库：舰队没有 workspace.root，请在请求里给 repo（本机仓绝对路径）",
    };
  }
  if (!exists(repo)) return { ok: false, status: 400, code: "BOARD_REPO_MISSING", error: `仓库路径不存在：${repo}` };
  const cwd = typeof body?.cwd === "string" && body.cwd.trim() ? path.resolve(body.cwd.trim()) : repo;
  let baseSha = typeof body?.baseSha === "string" && body.baseSha.trim() ? body.baseSha.trim() : null;
  let branch = typeof body?.branch === "string" && body.branch.trim() ? body.branch.trim() : null;
  if (!baseSha || !branch) {
    try {
      // A short synchronous git read; the DISPATCH itself is async and never
      // blocks the event loop on a turn.
      const g = git ?? ((args, dir) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }));
      baseSha = baseSha ?? String(g(["rev-parse", "HEAD"], cwd)).trim();
      branch = branch ?? String(g(["rev-parse", "--abbrev-ref", "HEAD"], cwd)).trim();
    } catch (err) {
      return {
        ok: false,
        status: 400,
        code: "BOARD_NOT_A_GIT_WORKTREE",
        error: `不是 git 工作树（或 git 不可用）：${cwd} —— ${String(err?.message ?? err).slice(0, 200)}`,
      };
    }
  }
  return { ok: true, repo, cwd, baseSha, branch };
}

// ── C. ACP substrate: preflight + the one subprocess runner ──────────────────

/**
 * Locate the ACP stdio agent the CLI would spawn, without spawning it. Pure
 * over an injected `exists`/`findOnPath`.
 *
 * This mirrors `facet/cli/facet.js::resolveAcpAgent` exactly (same env name,
 * same catalog entry, same PATH names) so the board's "缺哪个二进制" answer and
 * the CLI's cannot disagree. It is a probe, not a second spawn wrapper.
 */
export function probeAcpAgent({ env = process.env, exists = existsSync, findOnPath = findExecutable } = {}) {
  const explicit = String(env?.FACET_ACP_BIN ?? "").trim();
  if (explicit) {
    return exists(explicit)
      ? { ok: true, command: explicit, origin: "FACET_ACP_BIN" }
      : { ok: false, command: explicit, origin: "FACET_ACP_BIN", missing: "FACET_ACP_BIN", error: `FACET_ACP_BIN 指向的 ACP agent 不存在：${explicit}` };
  }
  let spec = null;
  try {
    spec = localAcpSpawnSpec("claude", { cwd: process.cwd() });
  } catch {
    spec = null;
  }
  const probed = spec ? (spec.command === "node" ? spec.args?.[0] : spec.command) : null;
  if (spec && probed && exists(probed)) {
    return { ok: true, command: spec.command, args: spec.args ?? [], origin: "local catalog: claude", binary: probed };
  }
  for (const name of ["claude-code-acp", "claude-agent-acp"]) {
    const hit = findOnPath(name);
    if (hit) return { ok: true, command: hit, args: [], origin: `PATH: ${hit}`, binary: name };
  }
  return {
    ok: false,
    missing: "claude-code-acp",
    error:
      "本机没有 ACP agent（stdio），派发未发生。装一个：npm i -g @agentclientprotocol/claude-agent-acp，" +
      "或用 FACET_ACP_BIN=/path/to/acp-agent 指定；claude 系还需 CLAUDE_CODE_EXECUTABLE 指向能跑的 claude。",
  };
}

/** PATH lookup honouring the executable bit. */
export function findExecutable(name, { env = process.env, access = accessSync, exists = existsSync } = {}) {
  const raw = String(name ?? "");
  if (!raw) return null;
  if (raw.includes(path.sep) || raw.includes("/")) {
    try {
      access(raw, constants.X_OK);
      return raw;
    } catch {
      return null;
    }
  }
  const dirs = String(env?.PATH ?? "").split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const p = path.join(dir, raw);
    if (!exists(p)) continue;
    try {
      access(p, constants.X_OK);
      return p;
    } catch {
      /* not executable — keep looking */
    }
  }
  return null;
}

/**
 * How to invoke `facet chat` without importing the CLI module.
 *
 * Why not import `scripts/tide.mjs::facetChatArgs` (the tide runner's builder)?
 * Because that module's dispatch guard is `process.argv[1] === import.meta.url`:
 * in a BUNDLE those are the same file, so importing it would run `take`'s CLI
 * main() inside the board process at boot (the first spike did exactly that and
 * printed tide's usage into the server log). So the argv is built here — flags
 * pinned against the CLI's own catalog (`COMMANDS.chat.flags`) by a test, so a
 * renamed flag fails a test instead of a dispatch.
 *
 * The subprocess SHAPE is still the tide runner's ({name, runTask,
 * stopReason}) — only the argv text is local.
 */
export function facetLaunchCommand({ bin = null, repoRoot = REPO_ROOT, exists = existsSync, env = process.env } = {}) {
  const explicit = String(bin ?? env?.FACET_BIN ?? "").trim();
  if (explicit) return { command: explicit, prefix: [] };
  const repoCli = path.join(repoRoot, "facet", "cli", "facet.js");
  if (exists(repoCli)) return { command: process.execPath, prefix: [repoCli] };
  return { command: "facet", prefix: [] };
}

export function facetChatArgs({ prompt, work = null, harness = "acp", model = null, json = true, packId = null, agentId = null } = {}) {
  const args = ["chat", "--harness", harness];
  if (json) args.push("--json");
  if (packId) args.push("--pack", String(packId));
  if (agentId) args.push("--agent", String(agentId));
  if (model) args.push("--model", String(model));
  if (work) args.push("--work", path.resolve(String(work)));
  args.push("--prompt", String(prompt ?? ""));
  return { command: null, prefix: [], args };
}

/** Compose the launch command with a chat argv (prefix = node + cli path). */
function chatInvocation({ prompt, work, harness, model, packId, agentId, bin }) {
  const launch = facetLaunchCommand({ bin });
  const built = facetChatArgs({ prompt, work, harness, model, packId, agentId });
  return { command: launch.command, args: [...launch.prefix, ...built.args] };
}

/**
 * The tide runner: one `facet chat --harness acp --json` turn per task.
 *
 * Same shape as `scripts/tide-run-backlog.mjs::facetChatRunner` (name/runTask +
 * the JSON result line), but ASYNC: this one runs inside the facet HTTP
 * process, and a synchronous child would block every other request for the
 * whole turn.
 */
export function createAcpChatRunner({ cwd = null, harness = "acp", model = null, bin = null, exec = execFileAsync } = {}) {
  return {
    name: "facet-chat",
    async runTask(_task, { prompt, cwd: roundCwd = null } = {}) {
      const work = roundCwd || cwd || process.cwd();
      const { command, args } = chatInvocation({ prompt, work, harness, model, bin });
      const r = await exec(command, args, {
        cwd: work,
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, FACET_HOME: path.join(work, ".facet-home") },
      });
      const j = parseChatResult(r?.stdout ?? "");
      if (!j) throw new Error(`facet chat produced no JSON result line:\n${String(r?.stdout ?? "").slice(0, 400)}`);
      if (!j.ok) throw new Error(`facet chat not ok: ${JSON.stringify(j).slice(0, 200)}`);
      return { text: j.text ?? "", stopReason: j.stopReason ?? "unknown", usage: null, facetSessionId: j.sessionId ?? null };
    },
  };
}

/**
 * Which harness/model a board dispatch runs on, resolved the SAME way
 * `scripts/tide-run-backlog.mjs` resolves it (user 2026-12-10: the board used
 * to ignore the preference plane entirely — a dashboard dispatch always ran
 * the literal "acp" alias with no model). Pure over injected inputs.
 *
 *   explicit harness (request) > layered config > priority > "acp" alias
 *   explicit model > config.models.<resolved> > none (harness default)
 *   caps: config.limits.perHarness.<resolved> + limits.total (Infinity if unset)
 */
export function resolveBoardLane({ explicitHarness = null, explicitModel = null, config = null, available = null } = {}) {
  const cfg = config ?? {};
  const h = resolveHarness({ explicit: explicitHarness, config: cfg });
  let name = h.name;
  let origin = h.origin;
  if (h.origin === "builtin" && Array.isArray(cfg.priority) && cfg.priority.length) {
    const avail = available ?? availableLocalHarnesses();
    const preferred = resolvePreferredHarness({ priority: cfg.priority, available: avail });
    if (preferred) {
      name = preferred;
      origin = "priority";
    }
  }
  // The board has always spoken the "acp" alias when nothing was configured
  // (any local ACP agent). Keep that fallback rather than the CLI's "dsh",
  // which the board cannot drive.
  if (origin === "builtin") {
    name = "acp";
    origin = "builtin";
  }
  const m = resolveHarnessModel({ name, explicit: explicitModel, config: cfg });
  const caps = harnessLimitFor({ name, config: cfg });
  return { harness: name, origin, model: m.model, caps, subagents: cfg.subagents ?? "prefer" };
}

/**
 * Last JSON object line carrying `stopReason` — the `--json` result. Pure.
 * Reverse scan because the CLI may print human lines before the result.
 */export function parseChatResult(stdout) {
  const lines = String(stdout ?? "").split("\n").reverse();
  for (const line of lines) {
    const t = line.trim();
    if (!t.startsWith("{") || !t.includes('"stopReason"')) continue;
    try {
      const j = JSON.parse(t);
      return j && typeof j === "object" ? j : null;
    } catch {
      /* keep scanning */
    }
  }
  return null;
}

/**
 * Invocation for one post's turn: launch command + chat argv. Pure.
 *
 * Ordering is structural, not cosmetic: `--prompt <text>` is emitted LAST, so
 * the prompt can never be read as another flag's value (a post titled
 * "--target" must not become a harness flag).
 */
export function buildAssignArgs({
  prompt,
  work = null,
  packId = null,
  agentId = null,
  harness = "acp",
  model = null,
  bin = null,
  launch = facetLaunchCommand,
} = {}) {
  const l = launch({ bin });
  const built = facetChatArgs({ prompt, work, harness, model, packId, agentId });
  return { command: l.command, args: [...l.prefix, ...built.args], packId, agentId, work: work ?? null };
}

/**
 * One assignment turn. Returns the turn's own verdict — never "the process
 * started" as success: a not-ok result, a non-`end_turn` stop, or an
 * unparsable stdout all come back as `ok:false` with the reason.
 */
export async function runAssign({
  fleet = null,
  member = null,
  prompt,
  agentId = null,
  work = null,
  harness = "acp",
  model = null,
  bin = null,
  exec = execFileAsync,
} = {}) {
  const packId = fleet?.sourcePackId ?? null;
  const roleId = agentId || member?.ref || member?.title || null;
  const built = buildAssignArgs({ prompt, work, packId, agentId: roleId, harness, model, bin });
  const { command, args } = built;
  const base = { packId, agentId: roleId, work: work ?? null, command, args };
  try {
    const r = await exec(command, args, {
      cwd: work ?? process.cwd(),
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, ...(work ? { FACET_HOME: path.join(work, ".facet-home") } : {}) },
    });
    const j = parseChatResult(r?.stdout ?? "");
    if (!j) {
      return { ...base, ok: false, code: "BOARD_ASSIGN_UNPARSABLE", error: "facet chat 没有输出 JSON 结果行（不记成功）", stderr: tail(r?.stderr) };
    }
    return {
      ...base,
      ok: j.ok === true,
      text: typeof j.text === "string" ? j.text : "",
      stopReason: j.stopReason ?? null,
      sessionId: j.sessionId ?? null,
      code: j.ok === true ? null : "BOARD_ASSIGN_NOT_OK",
      error: j.ok === true ? (j.error ?? null) : (j.error ?? j.text ?? null),
      stderr: tail(r?.stderr),
    };
  } catch (err) {
    // A spawn/EACCES/timeout failure — no turn happened, so no success either.
    const stderr = tail(err?.stderr);
    return {
      ...base,
      ok: false,
      code: "BOARD_ASSIGN_SPAWN_FAILED",
      error: String(err?.message ?? err).slice(0, 400) + (stderr ? `\n${stderr}` : ""),
      stderr,
    };
  }
}

function tail(s) {
  const t = String(s ?? "").trim();
  return t ? t.slice(-400) : null;
}

// ── D. Routes ────────────────────────────────────────────────────────────────

export const BOARD_ROUTES = Object.freeze({
  dispatch: "POST /api/fleets/:id/wave/dispatch",
  assign: "POST /api/fleets/:id/assign",
  tasks: "GET /api/fleets/:id/tasks",
  cancel: "POST /api/fleets/:id/tasks/:taskId/cancel",
});

/**
 * Mount the board's write face. Callers pass the SAME fleet db and data root the
 * organization routes use, so `fleets.db` stays the single ledger.
 *
 * @param {import("express").Express} app
 * @param {object} opts
 * @param {(req:any)=>object|null} opts.resolveUser
 * @param {object} opts.fleetDb               facet/fleets-db.js handle
 * @param {string} opts.dataRoot              FACET_DATA_ROOT (fleets.db lives here)
 * @param {string[]} [opts.adminGroups]
 * @param {object} [opts.runner]              tide runner override (tests / A-B)
 * @param {Function} [opts.assignTurn]        assignment override (tests / A-B)
 * @param {Function} [opts.dispatch]          dispatchOffered override (tests)
 * @param {Function} [opts.probeAgent]        ACP preflight override (tests)
 * @param {object} [opts.card]                card builder / ledger seams for tests
 */
export function registerBoardRoutes(
  app,
  {
    resolveUser,
    fleetDb,
    dataRoot,
    adminGroups = [],
    runner = null,
    assignTurn = null,
    dispatch = dispatchOffered,
    probeAgent = probeAcpAgent,
    cardBuilder = buildTideTaskCard,
    assignRunner = runAssign,
    ledger = {
      configureWaveLedgerDb,
      createWave,
      getWaveLedger,
      listWaves,
      listTaskLedger,
      listTaskOffers,
      getTask,
      listTaskEvents,
      offerTask,
      admitSession,
      closeSession,
    },
    git = null,
    exists = existsSync,
  } = {},
) {
  if (typeof resolveUser !== "function") throw new TypeError("registerBoardRoutes requires resolveUser(req)");
  if (!fleetDb) throw new TypeError("registerBoardRoutes requires the fleet database handle");

  // The wave/task ledger is the TIDE db — the same file the CLI and readers
  // use. Pointing it at dataRoot/fleets.db made board-dispatched tasks
  // invisible to every read face (split-brain, 2026-12-11).
  ledger.configureWaveLedgerDb(tideDbPath());
  const router = Router();

  const isAdmin = (user) => adminGroups.some((g) => (user?.groups ?? []).includes(g));
  // The SAME visibility rule as facet/fleets-routes.js::canSee. A local board's
  // owner is owner@local, so one identity is simultaneously the fleet owner.
  const canSee = (user, fleet) => Boolean(fleet && user && (fleet.ownerEmail === user.email || isAdmin(user)));

  const ownFleet = (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return null;
    }
    const fleet = fleetDb.getFleet(req.params.id);
    if (!canSee(user, fleet)) {
      // Existence is not leaked: "not yours" and "missing" answer identically.
      res.status(404).json({ error: "Fleet not found" });
      return null;
    }
    return { user, fleet };
  };

  const refuseMissingAgent = (res, probe) =>
    res.status(503).json({
      error: probe.error,
      code: "ACP_AGENT_MISSING",
      missing: probe.missing ?? null,
      hint: "facet chat --harness acp 需要本机 ACP agent；未起任何会话，也没有记「已派发」。",
    });

  // ── GET /harness-prefs · POST /harness-prefs ───────────────────────────────
  // ACP preference plane (user 2026-12-10): the dashboard surface for the
  // SAME ~/.facet/harness.json the CLI's `facet harness` subcommands write.
  // One file, one shape — the board never invents a second store.
  // Own path, NOT under /api/fleets: the fleet router's GET /:id would swallow
  // /api/fleets/harness-prefs first (it is mounted earlier).
  app.get("/api/harness-prefs", (req, res) => {
    const owned = resolveUser(req);
    if (!owned) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    const cfg = loadHarnessConfig();
    res.json({
      ok: true,
      path: harnessConfigPath(),
      default: cfg.default,
      models: cfg.models,
      priority: cfg.priority,
      limits: cfg.limits,
      subagents: cfg.subagents,
      available: availableLocalHarnesses(),
    });
  });

  app.post("/api/harness-prefs", (req, res) => {
    const owned = resolveUser(req);
    if (!owned) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    const v = validateHarnessPrefs(req.body ?? {}, { known: null });
    if (!v.ok) return res.status(400).json({ error: v.error, code: "BOARD_PREFS_INVALID" });
    const cfg = loadHarnessConfig();
    const next = { ...cfg, ...v.value };
    saveHarnessConfig(next);
    res.json({ ok: true, ...v.value });
  });

  // ── POST /:id/wave/dispatch ────────────────────────────────────────────────
  router.post("/:id/wave/dispatch", async (req, res) => {
    const owned = ownFleet(req, res);
    if (!owned) return;
    const { fleet } = owned;

    const v = validateWaveDispatch(req.body ?? {});
    if (!v.ok) return res.status(v.status).json({ error: v.error, code: v.code });

    const binding = resolveRepoBinding({ fleet, body: req.body ?? {}, git, exists });
    if (!binding.ok) return res.status(binding.status).json({ error: binding.error, code: binding.code, repo: fleet.workspace?.root ?? null });

    // Preflight BEFORE any ledger write: a missing ACP agent must leave no wave
    // and no queued task behind (zero residue on refuse).
    const agent = probeAgent({ env: process.env });
    if (!agent.ok) return refuseMissingAgent(res, agent);

    // The preference plane decides WHICH harness and model this wave runs on
    // (request body → config priority → "acp" alias), and its per-harness /
    // total ceilings bound this wave's concurrency.
    const lane = resolveBoardLane({
      explicitHarness: typeof req.body?.harness === "string" ? req.body.harness : null,
      explicitModel: typeof req.body?.model === "string" ? req.body.model : null,
      config: loadHarnessConfig(),
    });

    const openWave = openWaveOf(fleet.id, { listWavesFn: ledger.listWaves, getWaveFn: ledger.getWaveLedger });
    let waveId = openWave?.waveId ?? null;
    if (!waveId) {
      try {
        waveId = ledger.createWave({ fleetId: fleet.id, capacity: v.limit }).waveId;
      } catch (err) {
        // One open wave per fleet is the ledger's rule; a race that just opened
        // one answers with it rather than minting a second.
        const raced = openWaveOf(fleet.id, { listWavesFn: ledger.listWaves, getWaveFn: ledger.getWaveLedger });
        if (!raced) return res.status(409).json({ error: `开波次失败：${String(err?.message ?? err)}`, code: "BOARD_WAVE_OPEN_FAILED" });
        waveId = raced.waveId;
      }
    }

    // One card per change. A card the ledger refuses (duplicate id, bad change)
    // is reported per item — never dropped silently.
    const cards = [];
    const rejected = [];
    for (const change of v.changes) {
      const taskId = boardTaskId(change, { taken: Boolean(ledger.getTask(`board-${change}`)), waveId });
      try {
        const card = cardBuilder({
          taskId,
          title: change,
          prompt: boardPromptFor(change, { subagents: lane.subagents }),
          waveId,
          changeId: change,
          repo: binding.repo,
          baseSha: binding.baseSha,
          branch: binding.branch,
          // A change-bound task legitimately spans files its docs never
          // enumerate; the repo root is the declared scope and the gate treats
          // change-bound spill as `unknown`, not `fail`.
          fileWhitelist: ["./"],
          acceptance: [{ id: "ticks", kind: "file-contains", target: `openspec/changes/${change}/tasks.md`, expect: "- [x]" }],
          deliverable: "required",
          deadlineSeconds: 1800,
          // Where the worker will actually run (binding.cwd may be a worktree
          // of binding.repo): recorded on the card so `tide ask` lands there
          // without --cwd (tide-chat-session-continuity D2).
          runCwd: binding.cwd,
        });
        registerTideCard(card, { waveId });
        const offered = ledger.offerTask(taskId);
        if (!offered?.ok) {
          rejected.push({ change, taskId, reason: offered?.code ?? "offer_failed" });
          continue;
        }
        cards.push({ change, taskId });
      } catch (err) {
        rejected.push({ change, taskId, reason: String(err?.message ?? err).slice(0, 200) });
      }
    }
    if (cards.length === 0) {
      return res.status(400).json({
        error: "没有一张卡进入台账（未派发）",
        code: "BOARD_NO_CARDS",
        rejected,
        waveId,
      });
    }

    const runnerImpl = runner ?? createAcpChatRunner({ cwd: binding.cwd, harness: lane.harness, model: lane.model });
    const limit = Math.max(1, Math.min(v.limit, cards.length));
    const offeredRows = ledger.listTaskOffers(waveId).slice(0, limit);
    // Budget admission per card: the same per-harness/total ceilings the CLI
    // driver enforces (config limits). A refusal is reported per card — never
    // silently sliced out (the CLI conductor's own rule).
    const budgetRefusals = [];
    const admitted = [];
    for (const c of cards.slice(0, limit)) {
      const sessionId = `board:${waveId}:task:${c.taskId}:${Date.now()}`;
      const admit = ledger.admitSession({ sessionId, taskId: c.taskId, agent: lane.harness, perHarness: lane.caps.perHarness, total: lane.caps.total });
      if (!admit.ok) {
        budgetRefusals.push({ taskId: c.taskId, change: c.change, reason: admit.reason, live: admit.live, liveForHarness: admit.liveForHarness, harSessCap: lane.caps.perHarness, totalCap: lane.caps.total });
        continue;
      }
      admitted.push({ ...c, sessionId });
    }
    if (admitted.length === 0) {
      return res.status(429).json({
        ok: false,
        error: `并发上限已满（${lane.harness}≤${lane.caps.perHarness}，total≤${lane.caps.total}），本轮一张卡也没派`,
        code: "BOARD_BUDGET_REFUSED",
        waveId,
        lane: { harness: lane.harness, origin: lane.origin, model: lane.model, caps: lane.caps },
        budgetRefusals,
        cards,
        rejected,
      });
    }
    let out;
    try {
      out = await dispatch({
        waveId,
        agent: "board-worker",
        runner: runnerImpl,
        limit: admitted.length,
        cwdForTask: () => binding.cwd,
        openspecRoot: path.join(binding.repo, "openspec"),
      });
    } catch (err) {
      return res.status(500).json({
        error: `派发失败：${String(err?.message ?? err).slice(0, 300)}`,
        code: "BOARD_DISPATCH_FAILED",
        waveId,
        cards,
        rejected,
      });
    } finally {
      for (const a of admitted) ledger.closeSession({ sessionId: a.sessionId });
    }

    // The caller sees the ledger's own verdict, per task: status + gate. Never
    // a derived "looks fine".
    const results = (out?.results ?? []).map((r, i) => {
      const row = offeredRows[i] ?? null;
      const taskId = row?.taskId ?? cards[i]?.taskId ?? null;
      const after = taskId ? ledger.getTask(taskId) : null;
      return {
        taskId,
        changeId: row?.changeId ?? cards[i]?.change ?? null,
        ok: r?.ok === true,
        status: after?.status ?? r?.status ?? null,
        stage: r?.stage ?? null,
        gate: after?.evidenceRef?.verdict ? after.evidenceRef : (r?.gate ? { verdict: r.gate.verdict, checks: r.gate.checks, missing: r.gate.missing ?? [] } : null),
        reason: r?.reason ?? r?.error ?? null,
        stopReason: r?.result?.stopReason ?? null,
      };
    });

    return res.json({
      ok: true,
      waveId,
      repo: binding.repo,
      cwd: binding.cwd,
      baseSha: binding.baseSha,
      branch: binding.branch,
      dispatched: out?.dispatched ?? results.length,
      results,
      cards,
      rejected,
      // Un-dispatched offers stay queued for the next turn (the limit bound
      // this request, not the wave).
      pending: ledger.listTaskOffers(waveId).length,
    });
  });

  // ── POST /:id/assign ───────────────────────────────────────────────────────
  // One post, one sentence, ONE ACP turn. Not a cadence: nothing repeats.
  router.post("/:id/assign", async (req, res) => {
    const owned = ownFleet(req, res);
    if (!owned) return;
    const { fleet } = owned;

    const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
    if (!prompt) return res.status(400).json({ error: "prompt is required（要给这个岗位派一句什么话）", code: "BOARD_PROMPT_REQUIRED" });
    const memberId = typeof req.body?.memberId === "string" ? req.body.memberId.trim() : "";
    if (!memberId) return res.status(400).json({ error: "memberId is required", code: "BOARD_MEMBER_REQUIRED" });
    const member = fleetDb.getMember(memberId);
    if (!member || member.fleetId !== fleet.id) return res.status(404).json({ error: "Member not found" });

    const agent = probeAgent({ env: process.env });
    if (!agent.ok) return refuseMissingAgent(res, agent);

    const binding = resolveRepoBinding({ fleet, body: req.body ?? {}, git, exists });
    // A missing repo is NOT fatal here: a plain turn can run in facet's own
    // workspace. Say which happened instead of guessing.
    const work = binding.ok ? binding.cwd : null;
    const agentId = typeof req.body?.agent === "string" && req.body.agent.trim() ? req.body.agent.trim() : null;

    // Same preference plane as the wave lane: request → config priority → "acp".
    const lane = resolveBoardLane({
      explicitHarness: typeof req.body?.harness === "string" ? req.body.harness : null,
      explicitModel: typeof req.body?.model === "string" ? req.body.model : null,
      config: loadHarnessConfig(),
    });

    const turn = assignTurn
      ? await assignTurn({ fleet, member, prompt, agentId, work })
      : await assignRunner({
          fleet,
          member,
          prompt,
          agentId,
          work,
          harness: lane.harness,
          model: lane.model,
        });

    const status = turn.ok ? 200 : /SPAWN_FAILED/.test(String(turn.code ?? "")) ? 503 : 502;
    return res.status(status).json({
      ok: turn.ok === true,
      // `ok:false` and a non-end_turn stop are facts about THIS turn, returned
      // as-is (spec: 不记成功).
      text: turn.text ?? null,
      stopReason: turn.stopReason ?? null,
      sessionId: turn.sessionId ?? null,
      packId: turn.packId ?? fleet.sourcePackId ?? null,
      agentId: turn.agentId ?? agentId ?? null,
      work: turn.work ?? work ?? null,
      code: turn.code ?? null,
      error: turn.error ?? null,
      stderr: turn.stderr ?? null,
    });
  });

  // ── GET /:id/tasks ─────────────────────────────────────────────────────────
  // Task-level read face (design D4): the ledger's own rows, projected with the
  // gate verdict + blocking reasons. Complementary to the wave lane (cluster
  // level) — same fleets.db, no second store.
  router.get("/:id/tasks", (req, res) => {
    const owned = ownFleet(req, res);
    if (!owned) return;
    const explicit = typeof req.query?.waveId === "string" && req.query.waveId.trim() ? req.query.waveId.trim() : null;
    const panel = buildTaskPanel({
      fleetId: owned.fleet.id,
      waveId: explicit,
      ledger: { listWaves, listTaskLedger, listTaskEvents },
    });
    res.json(panel);
  });

  // ── POST /:id/tasks/:taskId/cancel ──────────────────────────────────────────
  // Cancel a running/ready task: writes intent, CAS-closes claim, stops executor,
  // writes cancelled terminal state. Local write face only (same mount guard as
  // dispatch/assign). Idempotent: already cancelled returns no-op 200.
  router.post("/:id/tasks/:taskId/cancel", async (req, res) => {
    const owned = ownFleet(req, res);
    if (!owned) return;
    const taskId = req.params.taskId;

    const { cancelTask } = await import("../lib/wave-ledger.js");
    // The running ACP adapter lives in the DISPATCH process, not here; the
    // board can only settle the ledger. Best-effort stop is therefore a no-op
    // with its reason stated in the response (spec D5). The dispatch process
    // observes the claim release on its next heartbeat.
    const executorStop = async () => ({ ok: false, reason: "adapter_not_in_board_process" });

    const result = await cancelTask(taskId, { executorStop });

    if (!result.ok) {
      const status = result.code === "not_found" ? 404 : result.code === "already_terminal" ? 409 : 500;
      return res.status(status).json({ ok: false, error: result.error, code: result.code });
    }

    if (result.noop) {
      return res.json({ ok: true, noop: true, message: result.message, task: result.task });
    }

    res.json({ ok: true, task: result.task, claimClosed: result.claimClosed, stopError: result.stopError });
  });

  app.use("/api/fleets", router);
  return { router, routes: BOARD_ROUTES };
}

/** The standing discipline every board-dispatched task carries. Pure. */
export function boardPromptFor(change, { subagents = "prefer" } = {}) {
  const lines = [
    `Implement OpenSpec change \`${change}\` in this working tree.`,
    `Read openspec/changes/${change}/{proposal,design,tasks,specs} first.`,
    ``,
    `Rules:`,
    `- Do NOT build (CI is the judge).`,
    `- Do NOT git commit. Tide settles your turn through its gate.`,
    `- Write only files the change names; extract pure logic into testable fns with node --test.`,
    `- Tick the change's tasks.md checkboxes you actually finish.`,
    `- When done, report the files you changed and the test output.`,
  ];
  // Sub-agent preference (config `subagents`), same three levels as the CLI driver.
  if (subagents === "max") {
    lines.push(`- SUB-AGENTS (max): fan out aggressively — split the change into as many independent slices as possible and run one sub-agent per slice CONCURRENTLY (Task tool). Only dependent work is serial.`);
  } else if (subagents !== "off") {
    lines.push(`- SUB-AGENTS (prefer): if this change has independent files/modules/tests, use sub-agents (Task tool) to do them CONCURRENTLY in one wave instead of serially.`);
  }
  return lines.join("\n");
}
