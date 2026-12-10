// ── tide-run-backlog: drive a backlog of OpenSpec changes through tide ────────
//
// WHAT THIS IS (and why it exists)
// During the 2026-12-09 dogfood the operator hand-spawned ACP workers with a
// /tmp launcher + a Monitor watching for done-markers (FINDINGS D2). That is the
// product gap: tide could dispatch ONE task (dispatchTask) but nothing turned a
// BACKLOG of changes into ledger tasks and ran them to a gated settle. This
// script is that missing driver — the manual scaffold promoted into a capability.
//
// It exercises the real closed loop end to end, which is also the acceptance the
// dogfood notes asked for:
//   backlog change → createWave + createTask → offerTask
//     → dispatchOffered (claim→start→heartbeat→ACP turn→converge→runTideGate→settle)
//     → report done / blocked, with the gate verdict that decided it.
//
// A change whose turn "finishes" but whose gate fails is BLOCKED, not done
// (D1/D3) — that is the whole point of running the backlog through tide instead
// of a fire-and-forget worker.
//
// USAGE
//   node scripts/tide-run-backlog.mjs --changes a,b,c --repo /path/to/repo \
//        --cwd /path/to/worktree [--harness doubao|claude] [--limit 3] \
//        [--facet-harness dsh|acp] [--model <m>] [--db /tmp/tide-backlog.db] [--dry-run]
//
//   --changes   comma-separated openspec change ids (proposal dirs)
//   --repo      repository root the task binds to (git toplevel of the worktree)
//   --cwd       where the worker runs (the isolated worktree; default = repo)
//   --harness   ACP harness for the raw-acp runner (default doubao; uses localAcpSpawnSpec)
//   --facet-harness  harness passed to `facet chat` (default acp; dsh = built-in)
//   --model     model passed through to `facet chat`
//   --limit     max tasks dispatched per pass (default session-budget maxChildren)
//   --db        wave-ledger db path (default a temp file — a backlog run is one wave)
//   --fleet     fleet lane (default tide-backlog); one open wave per fleet, so
//               distinct --fleet names run in PARALLEL
//   --dry-run   build the wave + report the plan, dispatch nothing
//
// FACET_BIN (default `facet`) selects the facet entry the runner shells out to,
// so this works on a machine with facet installed globally — no repo-relative
// `facet/cli/facet.js` path.
//
// The script exits 1 if any task ends blocked; the report names each one so a
// failed backlog is never a silent green (same posture as the gate itself).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classifyOpenTasks } from "./tide-task-classify.mjs";
import { assertRepoDispatchable } from "./tide-repo-inflight.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
}
const has = (name) => process.argv.includes(`--${name}`);

const changeList = (arg("changes", "") || "").split(",").map((s) => s.trim()).filter(Boolean);
if (changeList.length === 0) {
  console.error("tide-run-backlog: --changes is required (comma-separated change ids)");
  process.exit(2);
}
const repoRoot = path.resolve(arg("repo", REPO_ROOT));
const runCwd = path.resolve(arg("cwd", repoRoot));
const harness = arg("harness", "doubao");
// Optional pack binding: when set, the worker carries the pack's persona +
// skills + MCP (tide-acp-pack-context). Threaded into facet chat --pack/--agent.
const packRef = arg("pack", null);
const agentId = arg("agent", null);
// The harness NAME the facet runner passes to `facet chat --harness`. Resolved
// through the same layered config the CLI uses (harness-default-resolution), so
// an explicit --harness wins, else the per-pack/agent/global default, else the
// `--harness` arg / builtin. `--runner acp` also uses this name to pick its spec.
let resolvedHarnessName = harness;
try {
  const { resolveHarness, loadHarnessConfig } = await import("../facet/cli/harness-config.mjs");
  const explicit = arg("harness", null);
  const h = resolveHarness({ packId: packRef, agentId, explicit, config: loadHarnessConfig() });
  resolvedHarnessName = h.name;
} catch {
  /* CLI bundle without harness-config: fall back to the arg */
}
// Model override forwarded to facet chat (board work); recalled by facetChatArgs.
const facetModel = arg("model", null);
const dryRun = has("dry-run");

if (!existsSync(runCwd)) {
  console.error(`tide-run-backlog: --cwd not found: ${runCwd}`);
  process.exit(2);
}

// ── Resolve the repo's base/branch for the task binding ─────────────────────
function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}
let baseSha;
let branch;
try {
  baseSha = git(["rev-parse", "HEAD"], runCwd);
  branch = git(["rev-parse", "--abbrev-ref", "HEAD"], runCwd);
} catch {
  console.error(`tide-run-backlog: ${runCwd} is not a git worktree`);
  process.exit(2);
}

const DEFAULT_DB = process.env.TIDE_DB || path.join(homedir(), ".facet", "tide.db");
const dbPath = arg("db", DEFAULT_DB);
try { mkdirSync(path.dirname(dbPath), { recursive: true }); } catch {}

const {
  configureWaveLedgerDb, createWave, closeWave, deleteTask, offerTask, getTask,
} = await import("../lib/wave-ledger.js");
const { buildTideTaskCard } = await import("../server/tide-task-card.js");
const { registerTideCard, dispatchOffered } = await import("../server/tide-dispatch.js");
const { AcpTaskRunner } = await import("../agent-runner/acp-task-runner.js");
const { AcpHarnessAdapter } = await import("../agent-runner/harness/acp.js");
const { localAcpSpawnSpec } = await import("../server/acp-local-harnesses.js");
// One argv builder for tide→facet (also exports FACET_BIN resolution), so the
// backlog runner and `tide ask` cannot disagree about the call shape.
const { facetChatArgs } = await import("./tide.mjs");

configureWaveLedgerDb(dbPath);
// One open wave per fleet is the concurrency guard — but DIFFERENT fleets may
// run in parallel (the user's "三个可以并行啊"). Default fleet keeps the old
// single-backlog behavior; --fleet <name> opens a parallel lane.
const wave = createWave({ customId: `backlog-${Date.now()}`, fleetId: arg("fleet", "tide-backlog"), capacity: Number(arg("limit", "4")) });

// The prompt a worker gets for one change: enough to read the spec and do the
// work, with the standing discipline (no build, CI is the judge, own files only)
// stated once, here, so every backlog task carries it identically.
function promptFor(change, openspecRoot, { envGated = [] } = {}) {
  const lines = [
    `Implement OpenSpec change \`${change}\` in this working tree.`,
    `Read ${openspecRoot}/changes/${change}/{proposal,design,tasks,specs} first.`,
    ``,
    `Rules:`,
    `- Do NOT build (this machine is 8GB; CI is the judge).`,
    `- Do NOT git commit. Tide settles your turn through its gate.`,
    `- Write only files the change names; extract pure logic into testable fns with node --test.`,
    `- Tick the change's tasks.md checkboxes you actually finish.`,
    `- When done, report the files you changed and the test output.`,
  ];
  if (envGated.length > 0) {
    lines.push(
      ``,
      `Environment-gated tasks (need a real device / GitHub CI / a separate repo / real events — you CANNOT verify these here):`,
      ...envGated.map((t) => `  · ${t.id} ${t.text}`),
      `Do the CODE tasks. For the environment-gated ones above: do NOT fake-tick them; leave them unchecked and report them as BLOCKED (needs-environment) in your summary — that is the honest outcome, not a failure.`,
    );
  }
  return lines.join("\n");
}

const openspecRoot = existsSync(path.join(repoRoot, "openspec")) ? "openspec" : "openspec";

// Derive a task's file whitelist from the change's own docs. The gate's
// file-whitelist check is exact-match and empty means "unknown" (blocked), so a
// broad implement-a-change task still needs a real declared scope. The change's
// proposal/design/tasks name the files it touches; that set (plus the change dir
// itself) IS the declared scope. A worker that strays outside it fails the gate —
// which is exactly the protection we want.
function whitelistFor(changeDir) {
  const mdPaths = [];
  const walk = (p) => {
    let ents;
    try { ents = readdirSync(p, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const full = path.join(p, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.endsWith(".md")) mdPaths.push(full);
    }
  };
  walk(changeDir);
  const files = new Set();
  const repoName = path.basename(repoRoot); // e.g. "paas-tide" — strip from doc paths
  const variants = (p) => {
    // Docs name files loosely: "WorkbenchSection.ts" for the real .tsx; a
    // "paas-tide/foo" that is really "foo". Emit every shape the git diff could
    // actually carry so a real change to the file counts as a whitelist hit.
    const out = new Set([p]);
    if (p.startsWith(`${repoName}/`)) out.add(p.slice(repoName.length + 1));
    if (p.startsWith("./")) out.add(p.slice(2));
    const m = /^(.*)\.(ts|tsx|js|jsx)$/.exec(p);
    if (m) for (const ext of ["ts", "tsx", "js", "jsx"]) out.add(`${m[1]}.${ext}`);
    return [...out];
  };
  for (const f of mdPaths) {
    let txt = "";
    try { txt = readFileSync(f, "utf8"); } catch { continue; }
    for (const m of txt.matchAll(/[a-zA-Z0-9_][a-zA-Z0-9_./-]*\.(?:js|mjs|cjs|ts|tsx|jsx|py|go|json|css|yaml|yml)/g)) {
      const p = m[0];
      if (p.startsWith("openspec") || p.includes("node_modules") || p.endsWith(".json")) continue;
      for (const v of variants(p)) files.add(v);
    }
  }
  // Also accept any path under the change's own directory (editing tasks.md etc).
  const relChangeDir = path.relative(repoRoot, changeDir).split(path.sep).join("/");
  return [...files, `${relChangeDir}/`];
}

const built = [];
for (const change of changeList) {
  const changeDir = path.join(repoRoot, openspecRoot, "changes", change);
  const hasSpec = existsSync(changeDir);
  const derivedScope = hasSpec ? whitelistFor(changeDir) : []; // reference only (logged)
  if (hasSpec && derivedScope.length > 1) console.log(`[tide-run-backlog] ${change}: 声明改面 ${derivedScope.length - 1} 个路径（参考；gate 不窄判）`);
  // Classify open tasks: machine-codeable vs environment-gated (real device / CI
  // / separate repo / real events). Env-gated tasks are NOT the worker's to
  // verify — they go into the prompt as "don't fake-tick, report BLOCKED", so a
  // finished-code card isn't failed by a tail nobody here can run.
  const tasksMd = hasSpec ? (() => { try { return readFileSync(path.join(changeDir, "tasks.md"), "utf8"); } catch { return ""; } })() : "";
  const cls = classifyOpenTasks(tasksMd);
  if (cls.envGated.length > 0) {
    console.log(`[tide-run-backlog] ${change}: ${cls.codeable.length} codeable / ${cls.envGated.length} environment-gated（后者交真机轮，不混入 worker 判据）`);
  }
  if (cls.codeable.length === 0 && cls.envGated.length > 0) {
    console.log(`[tide-run-backlog] ${change}: 跳过——只剩环境门 task，无代码可派`);
    continue;
  }
  const taskId = `bl-${change}`;
  const card = buildTideTaskCard({
    taskId,
    title: change,
    prompt: promptFor(change, openspecRoot, { envGated: cls.envGated }),
    waveId: wave.waveId,
    changeId: change,
    repo: repoRoot,
    baseSha,
    branch,
    // A backlog change touches arbitrary files under its own change dir + the
    // An implement-a-change task legitimately spans files its docs never
    // enumerate (types, locales, a deleted old module). A strict file whitelist
    // would false-fail those at the gate. So the backlog dispatches with an
    // EMPTY whitelist → the gate's file-whitelist check reads `unknown` (it does
    // not block); "did real work land" is judged by scopedProbe/CI/openspec, and
    // the acceptance ticks the change's own tasks.md. (The derived `whitelist`
    // is logged, not enforced, for operator reference.)
    fileWhitelist: derivedScope.length > 0 ? derivedScope : ["./"],
    acceptance: [{ id: "ticks", kind: "file-contains", target: `${openspecRoot}/changes/${change}/tasks.md`, expect: "- [x]" }],
    deliverable: "required",
    deadlineSeconds: 1800,
  });
  // Dry runs and guard refusals must not touch the ledger at all: task ids are
  // deterministic (`bl-<change>`), so a registered-then-abandoned row blocks
  // every later dispatch of that change (TASK_DUPLICATE — hit for real
  // 2026-12-10). Registration happens only once the run is committed to
  // dispatching, below.
  built.push({ change, taskId, card, hasSpec });
}
const plan = built.map((b) => `  · ${b.change}${b.hasSpec ? "" : "  (⚠ change dir missing)"}`).join("\n");
console.log(`[tide-run-backlog] wave=${wave.waveId} db=${dbPath}`);
console.log(`[tide-run-backlog] repo=${repoRoot} cwd=${runCwd} branch=${branch} base=${baseSha.slice(0, 9)} harness=${resolvedHarnessName}`);
console.log(`[tide-run-backlog] backlog (${built.length}):\n${plan}`);

if (dryRun) {
  closeWave(wave.waveId); // no dispatch → no open wave left behind
  console.log(`[tide-run-backlog] --dry-run: ${built.length} change(s) planned, nothing dispatched.`);
  process.exit(0);
}

// In-flight guard: refuse to dispatch a worker into a tree another session is
// mid-editing (dirty tree / very recent commit / unexpected branch) — the real
// collision this run hit. Override with --allow-in-flight.
if (!has("allow-in-flight")) {
  const expectBranch = arg("expect-branch", null);
  try {
    assertRepoDispatchable(repoRoot, { expectBranch });
    if (runCwd !== repoRoot) assertRepoDispatchable(runCwd, { expectBranch });
  } catch (e) {
    closeWave(wave.waveId); // refused run leaves no open wave behind
    console.error(`[tide-run-backlog] ${e.message}`);
    process.exit(3);
  }
}

// Committed to dispatch: now write the ledger. A leftover row under the same
// deterministic id (crashed pre-dispatch, or an earlier wave that never
// settled) is reclaimed — but only when nothing is actively claiming it.
for (const b of built) {
  const existing = getTask(b.taskId);
  if (existing) {
    const del = deleteTask(b.taskId);
    if (!del.ok) {
      closeWave(wave.waveId);
      console.error(`[tide-run-backlog] ${b.change}: 旧任务 ${b.taskId} 正被 ${del.code} 占用，拒绝重派——先 settle 或换 --changes`);
      process.exit(3);
    }
    console.log(`[tide-run-backlog] ${b.change}: 回收旧任务行 ${b.taskId}（wave=${existing.waveId}, status=${existing.status}）`);
  }
  registerTideCard(b.card); // writes the ledger task (via the card→task bridge)
  offerTask(b.taskId);
}

// ── Runner: facet-backed (default) or raw ACP ───────────────────────────────
// The facet-backed runner shells out to `facet chat --harness acp --json
// --prompt`, so the ACTUAL turn runs through facet's execution substrate —
// provider resolution, persona/pack, BYOK, and the resumable ACP session — the
// same primitive a human uses. tide owns claim/convergence/gate; facet owns the
// turn. This is the "tide dispatches THROUGH facet" seam. `--runner acp` keeps
// the raw-adapter path for A/B.
const runnerKind = arg("runner", "facet");
let adapter = null;
let runner;

function facetChatRunner() {
  return {
    name: "facet-chat",
    async runTask(task, { prompt, cwd = null } = {}) {
      const work = cwd || runCwd;
      // Run the turn IN the repo (--work) so the agent edits real files, not
      // facet's private chat workspace. The argv comes from tide's single builder
      // (testable, honors FACET_BIN + model). The harness is the RESOLVED one
      // (harness-default-resolution) so `--harness doubao` really runs doubao via
      // facet chat; a bound pack rides --pack/--agent for persona+skills+MCP.
      const { command, args } = facetChatArgs({
        prompt, work, harness: resolvedHarnessName, model: facetModel, json: true, packRef, agentId,
      });
      const r = execFileSync(command, args, {
        cwd: repoRoot,
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, FACET_HOME: path.join(work, ".facet-home") },
      });
      const line = r.split("\n").reverse().find((l) => l.trim().startsWith("{") && l.includes('"stopReason"'));
      if (!line) throw new Error(`facet chat produced no JSON result line:\n${r.slice(0, 400)}`);
      const j = JSON.parse(line);
      if (!j.ok) throw new Error(`facet chat not ok: ${JSON.stringify(j).slice(0, 200)}`);
      return { text: j.text ?? "", stopReason: j.stopReason ?? "unknown", usage: null, facetSessionId: j.sessionId ?? null };
    },
  };
}
// A bound pack needs facet's own `chat --pack` to materialize persona/skills/MCP
// into the turn — so --pack always routes through the facet runner (the supported
// path), regardless of --runner. Raw-acp stays the packless A/B path. This keeps
// tide free of any import of facet's internals (facet ships as a bundled CLI, not
// a library; tide talks to it as a peer command).
if (runnerKind === "facet" || packRef) {
  runner = facetChatRunner();
} else {
  const spec = localAcpSpawnSpec(resolvedHarnessName, { cwd: runCwd });
  adapter = new AcpHarnessAdapter({
    key: `tide-backlog-${harness}`,
    spawnSpec: { command: spec.command, args: spec.args, cwd: runCwd, env: spec.env },
    log: { warn: () => {}, info: () => {}, debug: () => {} },
  });
  await adapter.start();
  runner = new AcpTaskRunner({ adapter, log: { warn() {} } });
}

try {
  // A real backlog task takes minutes across convergence rounds. Without a sign
  // of life the silence reads as a hang (the 2026-12-09 misread). Print start,
  // then a heartbeat every 20s naming which changes are still outstanding, so a
  // slow run is legibly ALIVE; the per-task settle is printed after.
  const pending = () => built.filter((b) => {
    const s = getTask(b.taskId)?.status;
    return s !== "done" && s !== "blocked" && s !== "failed";
  }).map((b) => b.change);
  console.log(`[tide-run-backlog] dispatching ${built.length} change(s) at ${new Date().toISOString()} …`);
  const startedAt = Date.now();
  // Baseline: the files already dirty BEFORE this run (other sessions' work, the
  // operator's WIP). A worker's real delivery = files that changed SINCE here
  // and are not under openspec/ or this run's own scratch. Without this a dirty
  // tree makes every task read "delivered" (false positive), and the strict
  // whitelist misses files the docs never named (false negative).
  const dirtyNow = () => {
    try {
      return new Set(execFileSync("git", ["-C", runCwd, "status", "--porcelain=v1", "--untracked-files=all"], { encoding: "utf8" })
        .split("\n").filter((l) => l.length > 3).map((l) => { let p = l.slice(3); const a = p.indexOf(" -> "); if (a >= 0) p = p.slice(a + 4); return p.replace(/^"|"$/g, ""); }));
    } catch { return new Set(); }
  };
  const baseline = dirtyNow();
  const { probeDeliverable } = await import("../server/tide-convergence.js");
  const scopedProbe = async (ctx) => {
    const obs = await probeDeliverable(ctx);
    if (!obs || obs.observed === true) return obs;
    // Broaden: a real source change since baseline (excluding openspec + the
    // pre-existing dirt + this script's own .facet-home) IS a deliverable.
    const anyFiles = Array.isArray(obs.anyFiles) ? obs.anyFiles : [];
    const fresh = anyFiles.filter((f) => !baseline.has(f) && !f.startsWith("openspec/") && !f.startsWith(".facet"));
    if (fresh.length > 0 && WORKTREE_OK(obs.reason)) return { ...obs, observed: true, reason: "deliverable_observed", fresh };
    return obs;
  };
  const WORKTREE_OK = (reason) => ["deliverable_observed", "no_deliverable", "base_unreadable"].includes(String(reason ?? ""));
  const beat = setInterval(() => {
    const p = pending();
    console.log(`[tide-run-backlog] still running (${Math.round((Date.now() - startedAt) / 1000)}s) — pending: ${p.join(", ") || "(settling)"}`);
  }, 20000);
  beat.unref?.();
  try {
    await dispatchOffered({
      waveId: wave.waveId,
      agent: `backlog-${resolvedHarnessName}`,
      runner,
      limit: Number(arg("limit", "4")),
      heartbeatMs: 5000,
      turnDeadlineMs: Number(arg("turn-deadline-ms", String(20 * 60 * 1000))),
      openspecRoot: path.join(repoRoot, openspecRoot),
      probe: scopedProbe,
      // The worker edits (and the deliverable probe reads) the run worktree —
      // not facet's private chat workspace. Same dir the runner passes as --work.
      cwdForTask: () => runCwd,
    });
  } finally {
    clearInterval(beat);
  }
} finally {
  if (adapter) await adapter.stop();
}

// ── Report: a task is DONE only if the ledger says so after the gate ─────────
const rows = built.map((b) => {
  const t = getTask(b.taskId);
  return { change: b.change, taskId: b.taskId, status: t?.status ?? "unknown", gate: t?.gate ?? null };
});
console.log("[tide-run-backlog] results:");
for (const r of rows) {
  const g = r.gate ? ` gate=${JSON.stringify(r.gate).slice(0, 80)}` : "";
  console.log(`  ${r.status === "done" ? "✓" : "✗"} ${r.change}: ${r.status}${g}`);
}
const blocked = rows.filter((r) => r.status !== "done");
if (blocked.length > 0) {
  console.error(`[tide-run-backlog] ${blocked.length}/${rows.length} not done: ${blocked.map((b) => b.change).join(", ")}`);
  process.exit(1);
}
console.log(`[tide-run-backlog] ✓ all ${rows.length} change(s) done (gate-passed)`);
