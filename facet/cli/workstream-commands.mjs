// facet workstream CLI: persistent concurrent mode streams.
//
// A workstream pins a development-mode snapshot to a repo scope and uses that
// mode's orchestration strategy:
//   batch             -> one active batch run (fast-sprint calls this a Sprint)
//   per-item          -> up to maxSlots concurrent single-item runs (TDD/BDD)
//   scope-stream      -> continuous scoped stream chunks (DDD)
//   exploration-round -> one exploration round at a time (Discovery)
//
// Legacy `facet sprint` records remain valid; workstream-created runs are the
// same runner record with workstreamId/runKind/modeLabel metadata attached.

import fs from "node:fs";
import path from "node:path";
import {
  createWorkstream,
  listWorkstreams,
  readWorkstream,
  pauseWorkstream,
  resumeWorkstream,
  removeWorkstream,
  activeRunsForWorkstream,
  reconcileClaims,
  releaseClaimsForRun,
  summarizeWorkstream,
  summarizeWorkstreamRun,
  findRecoverableWorkstreamRun,
  recoverWorkstreamRun,
} from "../../lib/tide-workstreams.js";
import { resolveDispatchDir, globalSlotStatus } from "../../lib/tide-slot-pool.js";
import { runPlan } from "./sprint-commands.mjs";
import { listSprintRecords } from "../../lib/facet-sprint.js";

const BOOLEAN_FLAGS = new Set(["help", "force", "paused", "dry-run", "include-changes", "json"]);
const USAGE = [
  "facet workstream create --id <id> --mode <modeId> --repo <dir> [--blueprint <id>] [--domain <name>] [--strategy <batch|per-item|scope-stream|exploration-round>] [--max-items <n>] [--max-slots <n>] [--name <label>] [--force]",
  "facet workstream list [--repo <dir>]",
  "facet workstream show --id <id>",
  "facet workstream pause|resume|remove --id <id>",
  "facet workstream tick --id <id> [--dry-run]",
  "facet workstream recover|retry --id <id> [--run <runId>] [--packets pkt-001,pkt-002] [--by <who>] [--note <text>] [--sprint-dir <dir>] [--dry-run]",
  "facet workstream status [--repo <dir>]",
];

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (typeof token !== "string") continue;
    if (token === "--") { positional.push(...argv.slice(i + 1)); break; }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
      if (BOOLEAN_FLAGS.has(name)) {
        flags[name] = eq >= 0 ? token.slice(eq + 1) !== "false" : true;
        continue;
      }
      let value;
      if (eq >= 0) value = token.slice(eq + 1);
      else if (i + 1 < argv.length) { value = argv[i + 1]; i += 1; }
      else throw Object.assign(new Error("missing value for --" + name), { code: "USAGE" });
      flags[name] = value;
    } else positional.push(token);
  }
  return { flags, positional };
}

function formatError(err) {
  return { ok: false, error: { code: err?.code ?? "WORKSTREAM_ERROR", message: err?.message ?? String(err), ...(err?.details ? { details: err.details } : {}) } };
}

function outputJson(value, log) {
  log(JSON.stringify(value));
}

function makeRunId(workstreamId, seq = 0) {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `run-${workstreamId}-${stamp}${seq ? `-${seq}` : ""}`;
}

export function tickWorkstreamById(id, { env = process.env, deps = {}, dryRun = false } = {}) {
  const dispatchDir = resolveDispatchDir(env);
  const ws = readWorkstream(id, { dispatchDir });
  if (!ws) throw Object.assign(new Error(`workstream not found: ${id}`), { code: "WORKSTREAM_NOT_FOUND" });
  if (ws.status !== "active") {
    return { ok: true, workstreamId: ws.id, planned: false, reason: "paused", created: [], activeRuns: [] };
  }
  reconcileClaims({ dispatchDir, env });
  const active = activeRunsForWorkstream(ws.id, { env });
  const maxRuns = ws.strategy === "per-item" ? Math.max(1, Number(ws.maxSlots) || 1) : 1;
  if (active.length >= maxRuns) {
    return { ok: true, workstreamId: ws.id, planned: false, reason: "active_run_exists", created: [], activeRuns: active.map((r) => r.sprintId) };
  }
  if (dryRun) {
    return {
      ok: true,
      workstreamId: ws.id,
      dryRun: true,
      strategy: ws.strategy,
      wouldCreate: maxRuns - active.length,
      mode: ws.mode,
      repo: ws.repo,
      scope: ws.scope,
      label: ws.label,
    };
  }
  const created = [];
  const maxNew = ws.strategy === "per-item" ? Math.min(maxRuns - active.length, 18) : 1;
  for (let i = 0; i < maxNew; i += 1) {
    const runStoreDir = env.FACET_SPRINT_DIR ? path.resolve(env.FACET_SPRINT_DIR) : path.join(process.env.HOME || "", ".facet", "sprint");
    let runId = makeRunId(ws.id, i + 1);
    let guard = 0;
    while (fs.existsSync(path.join(runStoreDir, `${runId}.json`)) && guard < 50) {
      guard += 1;
      runId = makeRunId(ws.id, i + 1 + guard * 100);
    }
    const plan = runPlan({
      flags: {
        repo: ws.repo,
        ...(env.FACET_SPRINT_DIR ? { dir: path.resolve(env.FACET_SPRINT_DIR) } : {}),
        id: runId,
        "workstream-id": ws.id,
        limit: ws.strategy === "per-item" ? "1" : String(ws.maxItems ?? 18),
        capacity: ws.strategy === "per-item" ? "1" : String(Math.max(1, Math.min(18, ws.maxSlots ?? 18))),
        ...(ws.scope?.includeChanges ? { "include-changes": true } : {}),
      },
      deps: { ...deps, env },
    });
    const total = Number(plan?.stats?.total ?? 0);
    if (!plan?.saved || total === 0) {
      // No fresh work: clean the empty record and any claim we may have
      // created before discovering an empty plan.
      if (plan?.path) {
        try { fs.rmSync(plan.path, { force: true }); } catch { /* ignore */ }
      }
      releaseClaimsForRun(runId, { dispatchDir });
      if (i === 0) {
        return { ok: true, workstreamId: ws.id, planned: false, reason: "no_gaps", created: [], activeRuns: active.map((r) => r.sprintId) };
      }
      break;
    }
    created.push({
      runId: plan.sprintId,
      runKind: ws.strategy === "batch" ? "sprint" : ({ "per-item": "item", "scope-stream": "stream", "exploration-round": "round" }[ws.strategy] || ws.strategy),
      label: ws.label,
      mode: ws.mode,
      total,
      capacity: ws.strategy === "per-item" ? 1 : Math.max(1, Math.min(18, ws.maxSlots ?? 18)),
      modeExperiment: plan.modeExperiment ?? null,
    });
  }
  if (!created.length) {
    return { ok: true, workstreamId: ws.id, planned: false, reason: "no_gaps", created: [], activeRuns: active.map((r) => r.sprintId) };
  }
  return {
    ok: true,
    workstreamId: ws.id,
    planned: true,
    created,
    activeRuns: [...active.map((r) => r.sprintId), ...created.map((c) => c.runId)],
  };
}

function runStatus({ flags, env }) {
  const dispatchDir = resolveDispatchDir(env);
  const repoFilter = flags.repo ? path.resolve(String(flags.repo)) : null;
  const all = listWorkstreams({ dispatchDir }).filter((ws) => !repoFilter || path.resolve(ws.repo) === repoFilter);
  const workstreams = all.map((ws) => summarizeWorkstream(ws, { env }));
  const records = listSprintRecords({ env });
  const workstreamRuns = records.filter((r) => r.workstreamId);
  return {
    ok: true,
    count: workstreams.length,
    workstreams,
    runs: workstreamRuns.map((r) => {
      const ws = all.find((item) => item.id === r.workstreamId);
      const summary = summarizeWorkstreamRun(r, ws ?? {});
      return { ...summary, workstreamId: r.workstreamId, mode: r.mode ?? null };
    }),
    globalSlots: globalSlotStatus({ dispatchDir }),
  };
}

export async function workstreamMain(argv = [], deps = {}) {
  const log = deps.log ?? ((line) => console.log(line));
  const logError = deps.logError ?? ((line) => console.error(line));
  const env = deps.env ?? process.env;
  try {
    const { flags, positional } = parseArgs(argv);
    const cmd = String(positional[0] ?? (flags.help ? "help" : "")).trim();
    if (!cmd || cmd === "help" || flags.help) {
      outputJson({ ok: true, usage: USAGE }, log);
      return 0;
    }
    const dispatchDir = resolveDispatchDir(env);
    if (cmd === "create") {
      const id = String(flags.id ?? positional[1] ?? "").trim();
      if (!id) throw Object.assign(new Error("create requires --id <workstream-id>"), { code: "USAGE" });
      const ws = createWorkstream({
        id,
        mode: flags.mode ?? "fast-sprint",
        repo: flags.repo ?? process.cwd(),
        name: flags.name,
        blueprints: flags.blueprints,
        blueprint: flags.blueprint,
        domain: flags.domain,
        strategy: flags.strategy,
        maxItems: flags["max-items"] !== undefined ? Number(flags["max-items"]) : undefined,
        maxSlots: flags["max-slots"] !== undefined ? Number(flags["max-slots"]) : undefined,
        includeChanges: Boolean(flags["include-changes"]),
        paused: Boolean(flags.paused),
      }, { env, dispatchDir, overwrite: Boolean(flags.force) });
      outputJson({ ok: true, workstream: summarizeWorkstream(ws, { env }) }, log);
      return 0;
    }
    if (cmd === "list") {
      const repoFilter = flags.repo ? path.resolve(String(flags.repo)) : null;
      const workstreams = listWorkstreams({ dispatchDir })
        .filter((ws) => !repoFilter || path.resolve(ws.repo) === repoFilter)
        .map((ws) => summarizeWorkstream(ws, { env }));
      outputJson({ ok: true, count: workstreams.length, workstreams, globalSlots: globalSlotStatus({ dispatchDir }) }, log);
      return 0;
    }
    if (cmd === "status") {
      outputJson(runStatus({ flags, env }), log);
      return 0;
    }
    if (cmd === "show") {
      const id = String(flags.id ?? positional[1] ?? "").trim();
      const ws = readWorkstream(id, { dispatchDir });
      if (!ws) throw Object.assign(new Error(`workstream not found: ${id}`), { code: "WORKSTREAM_NOT_FOUND" });
      const runs = listSprintRecords({ env }).filter((r) => r.workstreamId === id).map((r) => ({
        ...summarizeWorkstreamRun(r, ws),
        mode: r.mode ?? null,
      }));
      outputJson({ ok: true, workstream: summarizeWorkstream(ws, { env }), record: ws, runs }, log);
      return 0;
    }
    if (cmd === "pause" || cmd === "resume" || cmd === "remove") {
      const id = String(flags.id ?? positional[1] ?? "").trim();
      if (cmd === "remove") {
        const removed = removeWorkstream(id, { dispatchDir });
        outputJson({ ok: true, id, removed }, log);
        return 0;
      }
      const ws = cmd === "pause" ? pauseWorkstream(id, { dispatchDir }) : resumeWorkstream(id, { dispatchDir });
      outputJson({ ok: true, workstream: summarizeWorkstream(ws, { env }) }, log);
      return 0;
    }
    if (cmd === "tick") {
      const id = String(flags.id ?? positional[1] ?? "").trim();
      const out = tickWorkstreamById(id, { env, deps, dryRun: Boolean(flags["dry-run"]) });
      outputJson(out, log);
      return 0;
    }
    if (cmd === "recover" || cmd === "retry") {
      const id = String(flags.id ?? positional[1] ?? "").trim();
      if (!id) throw Object.assign(new Error("recover requires --id <workstream-id>"), { code: "USAGE" });
      const ws = readWorkstream(id, { dispatchDir });
      if (!ws) throw Object.assign(new Error(`workstream not found: ${id}`), { code: "WORKSTREAM_NOT_FOUND" });
      const sprintDir = flags["sprint-dir"] ? path.resolve(String(flags["sprint-dir"])) : null;
      let runId = String(flags.run ?? "").trim();
      if (!runId) {
        const latest = findRecoverableWorkstreamRun(id, { env, sprintDir });
        if (!latest) throw Object.assign(new Error(`no run with recoverable failed/blocked packets for workstream: ${id}`), { code: "WORKSTREAM_RUN_NO_RECOVERABLE" });
        runId = latest.runId;
      }
      const out = recoverWorkstreamRun(runId, {
        workstreamId: id,
        packetIds: flags.packets ? String(flags.packets) : null,
        by: flags.by ?? "cli",
        note: flags.note ?? "",
        dryRun: Boolean(flags["dry-run"]),
        env,
        sprintDir,
        dispatchDir,
      });
      outputJson({ ...out, workstream: summarizeWorkstream(ws, { env }) }, log);
      return 0;
    }
    throw Object.assign(new Error("unknown workstream subcommand: " + cmd), { code: "USAGE" });
  } catch (err) {
    logError(JSON.stringify(formatError(err)));
    return err?.code === "USAGE" ? 2 : 1;
  }
}

export default { workstreamMain };
