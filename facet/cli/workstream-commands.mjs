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
  editWorkstream,
  cloneWorkstream,
  archiveWorkstream,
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
  cancelWorkstreamRun,
  autoRecoverWorkstreamRuns,
  workstreamRunDetail,
} from "../../lib/tide-workstreams.js";
import { resolveDispatchDir, globalSlotStatus, hostSlotTotal, allocateSlotCapacity } from "../../lib/tide-slot-pool.js";
import { runPlan } from "./sprint-commands.mjs";
import { listSprintRecords } from "../../lib/facet-sprint.js";
import { clampConcurrency, resolveSlotTarget } from "../../lib/tide-concurrency.js";
import { buildDocumentLedger } from "../../lib/development-document-ledger.js";

const BOOLEAN_FLAGS = new Set(["help", "force", "paused", "dry-run", "include-changes", "json", "no-auto-recover", "clear-verify-command"]);
const USAGE = [
  "facet workstream create --id <id> --mode <modeId> --repo <dir> [--blueprint <id>] [--domain <name>] [--strategy <strategy>] [--max-items <n>] [--max-slots <n>] [--priority <n>] [--tags a,b] [--verify-command <cmd>] [--owner <id>] [--team <team>] [--auto-recover true|false] [--recover-attempts <n>] [--recover-backoff-ms <n>] [--breaker-failures <n>] [--name <label>] [--force]",
  "facet workstream edit --id <id> [--name <label>] [--max-items <n>] [--max-slots <n>] [--priority <n>] [--tags a,b] [--verify-command <cmd>|--clear-verify-command] [--blueprint <id>] [--domain <name>] [--include-changes|--no-include-changes] [--auto-recover true|false] [--recover-attempts <n>] [--recover-backoff-ms <n>] [--breaker-failures <n>] [--note <text>]",
  "facet workstream clone --id <sourceId> --new-id <newId> [--name <label>] [--max-slots <n>] [--priority <n>] [--verify-command <cmd>] [--paused]",
  "facet workstream list [--repo <dir>] [--status <status>] [--tag <tag>]",
  "facet workstream show --id <id>",
  "facet workstream pause|resume|archive|remove --id <id> [--reason <text>] [--force]",
  "facet workstream cancel --id <id> [--run <runId>] [--by <who>] [--note <text>] [--sprint-dir <dir>]",
  "facet workstream run|detail --id <id> --run <runId> [--sprint-dir <dir>]",
  "facet workstream tick --id <id> [--dry-run]",
  "facet workstream auto-recover --id <id> [--dry-run] [--sprint-dir <dir>]",
  "facet workstream recover|retry --id <id> [--run <runId>] [--packets pkt-001,pkt-002] [--by <who>] [--note <text>] [--sprint-dir <dir>] [--dry-run]",
  "facet workstream status [--repo <dir>]",
  "facet workstream documents [--id <workstreamId>] [--mode <modeId>] [--template <templateId|id@version>] [--status <status>] [--action <remediation>] [--sprint <sprintId>] [--packet <packetId>] [--sprint-dir <dir>]",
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

function parseBool(value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (value === true || value === 1 || value === "1") return true;
  if (value === false || value === 0 || value === "0") return false;
  const text = String(value).trim().toLowerCase();
  if (["true", "yes", "on", "1"].includes(text)) return true;
  if (["false", "no", "off", "0"].includes(text)) return false;
  return fallback;
}

function parseTags(value) {
  if (value === undefined) return undefined;
  return String(value).split(",").map((tag) => tag.trim()).filter(Boolean);
}

function recoveryPolicyFromFlags(flags, base = undefined) {
  const policy = { ...(base && typeof base === "object" ? base : {}) };
  const enabled = flags["no-auto-recover"] ? false : parseBool(flags["auto-recover"], undefined);
  if (enabled !== undefined) policy.enabled = enabled;
  if (flags["recover-attempts"] !== undefined) policy.maxAttempts = Number(flags["recover-attempts"]);
  if (flags["recover-backoff-ms"] !== undefined) policy.backoffMs = Number(flags["recover-backoff-ms"]);
  if (flags["breaker-failures"] !== undefined) policy.maxConsecutiveFailures = Number(flags["breaker-failures"]);
  return Object.keys(policy).length ? policy : undefined;
}

function formatError(err) {
  return { ok: false, error: { code: err?.code ?? "WORKSTREAM_ERROR", message: err?.message ?? String(err), ...(err?.details ? { details: err.details } : {}) } };
}

const UNFINISHED_PACKET_STATUSES = new Set(["queued", "running", "awaiting_integration"]);

// 一条 run 只要还有未结束的包，就算它仍占着领到的槽位额度。
function isLiveRunRecord(rec) {
  return (rec?.packets ?? []).some((p) => UNFINISHED_PACKET_STATUSES.has(p?.status));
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
    return { ok: true, workstreamId: ws.id, planned: false, reason: ws.status === "archived" ? "archived" : "paused", pausedReason: ws.pausedReason ?? null, created: [], activeRuns: [] };
  }
  reconcileClaims({ dispatchDir, env });
  const sprintDir = env.FACET_SPRINT_DIR ? path.resolve(env.FACET_SPRINT_DIR) : null;
  const autoRecovery = autoRecoverWorkstreamRuns(ws.id, { env, sprintDir, dispatchDir, dryRun });
  if (autoRecovery.paused) {
    return { ok: true, workstreamId: ws.id, planned: false, reason: "circuit_breaker", pausedReason: autoRecovery.pausedReason, autoRecovery, created: [], activeRuns: [] };
  }
  const active = activeRunsForWorkstream(ws.id, { env, sprintDir });
  const slotTarget = resolveSlotTarget(env);
  // 槽位总量是千面（FACET）的本机资源（谁是主人），Tide 的 workstream 只是领额度。
  // 这里把「已经派出去还没结束」的额度汇总起来，本 workstream 只能领剩下的。
  const hostSlots = hostSlotTotal(env);
  // 占额度的是「此刻真在跑」的包（每个 running 包就是一个 ACP 会话），
  // run 的名义 capacity 只是它自己的池子上限，不能当成已占用的槽位。
  const liveReservations = listSprintRecords({ dir: sprintDir ?? undefined })
    .filter((rec) => rec?.workstreamId && isLiveRunRecord(rec))
    .map((rec) => ({
      workstreamId: rec.workstreamId,
      runId: rec.sprintId,
      capacity: (rec.packets ?? []).filter((p) => p?.status === "running").length,
    }));
  const maxRuns = ws.strategy === "per-item" ? Math.max(1, Number(ws.maxSlots) || 1) : 1;
  // A batch run stops dispatching once its queue is drained even while some
  // packets are still running. Allow the next batch to be planned at that point
  // so freed slots keep working instead of idling until the run fully drains.
  // The refill must stay inside the workstream's own maxSlots budget: only the
  // headroom left by the packets still running can be claimed. Without that
  // cap every drained queue stacks another parallel batch run, the workstream
  // multiplies past maxSlots and eats the whole global slot pool.
  const activePacketCount = (status) => active.reduce((sum, r) => sum + (Array.isArray(r.packets) ? r.packets : []).filter((p) => p?.status === status).length, 0);
  const maxSlotsBudget = clampConcurrency(ws.maxSlots, slotTarget, slotTarget);
  const activeRunning = activePacketCount("running");
  const batchRefill = ws.strategy !== "per-item" && active.length >= 1 && activePacketCount("queued") === 0 && activeRunning > 0 && activeRunning < maxSlotsBudget;
  const batchRefillCapacity = batchRefill ? Math.max(1, maxSlotsBudget - activeRunning) : null;
  const wantSlots = ws.strategy === "per-item" ? Math.max(0, maxRuns - active.length) : (batchRefillCapacity ?? maxSlotsBudget);
  const slotAllocation = allocateSlotCapacity({
    total: hostSlots.total,
    reservations: liveReservations,
    want: wantSlots,
    excludeWorkstreamId: ws.id,
  });
  if (active.length >= maxRuns && !batchRefill) {
    return { ok: true, workstreamId: ws.id, planned: false, reason: "active_run_exists", autoRecovery, created: [], activeRuns: active.map((r) => r.sprintId) };
  }
  if (wantSlots > 0 && slotAllocation.granted < 1) {
    // 本机槽位总量已经派完：别的 workstream 正在用，等它们释放再领，
    // 不要各自再起一条 run 把机器压垮。
    return {
      ok: true,
      workstreamId: ws.id,
      planned: false,
      reason: "slot_budget_exhausted",
      slotTotal: hostSlots,
      slotAllocation,
      autoRecovery,
      created: [],
      activeRuns: active.map((r) => r.sprintId),
    };
  }
  if (dryRun) {
    return {
      ok: true,
      workstreamId: ws.id,
      dryRun: true,
      strategy: ws.strategy,
      wouldCreate: batchRefill ? 1 : maxRuns - active.length,
      mode: ws.mode,
      repo: ws.repo,
      scope: ws.scope,
      label: ws.label,
      slotTotal: hostSlots,
      slotAllocation,
    };
  }
  const created = [];
  const runCapacity = ws.strategy === "per-item" ? 1 : Math.max(1, Math.min(batchRefillCapacity ?? maxSlotsBudget, slotAllocation.granted));
  const maxNew = ws.strategy === "per-item" ? Math.min(maxRuns - active.length, slotTarget, slotAllocation.granted) : 1;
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
        limit: ws.strategy === "per-item" ? "1" : String(ws.maxItems ?? slotTarget),
        capacity: String(runCapacity),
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
      capacity: runCapacity,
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
        blueprint: flags.blueprint,
        domain: flags.domain,
        strategy: flags.strategy,
        maxItems: flags["max-items"] !== undefined ? Number(flags["max-items"]) : undefined,
        maxSlots: flags["max-slots"] !== undefined ? Number(flags["max-slots"]) : undefined,
        priority: flags.priority !== undefined ? Number(flags.priority) : undefined,
        tags: parseTags(flags.tags),
        verifyCommand: flags["verify-command"],
        owner: flags.owner,
        team: flags.team,
        recoveryPolicy: recoveryPolicyFromFlags(flags),
        includeChanges: Boolean(flags["include-changes"]),
        paused: Boolean(flags.paused),
      }, { env, dispatchDir, overwrite: Boolean(flags.force) });
      outputJson({ ok: true, workstream: summarizeWorkstream(ws, { env }) }, log);
      return 0;
    }
    if (cmd === "list") {
      const repoFilter = flags.repo ? path.resolve(String(flags.repo)) : null;
      const statusFilter = flags.status ? String(flags.status).trim() : null;
      const tagFilter = flags.tag ? String(flags.tag).trim().toLowerCase() : null;
      const workstreams = listWorkstreams({ dispatchDir })
        .filter((ws) => !repoFilter || path.resolve(ws.repo) === repoFilter)
        .filter((ws) => !statusFilter || ws.status === statusFilter)
        .filter((ws) => !tagFilter || (Array.isArray(ws.tags) && ws.tags.includes(tagFilter)))
        .map((ws) => summarizeWorkstream(ws, { env }));
      outputJson({ ok: true, count: workstreams.length, workstreams, globalSlots: globalSlotStatus({ dispatchDir }) }, log);
      return 0;
    }
    if (cmd === "status") {
      outputJson(runStatus({ flags, env }), log);
      return 0;
    }
    if (cmd === "documents") {
      const sprintDir = flags["sprint-dir"] ? path.resolve(String(flags["sprint-dir"])) : null;
      const ledger = buildDocumentLedger({
        env,
        sprintDir,
        dispatchDir,
        workstreamId: flags.id ?? positional[1] ?? null,
        mode: flags.mode ?? null,
        template: flags.template ?? null,
        status: flags.status ?? null,
        action: flags.action ?? null,
        sprintId: flags.sprint ?? flags.sprintId ?? null,
        packetId: flags.packet ?? flags.packetId ?? null,
      });
      outputJson({ ok: true, ...ledger }, log);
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
    if (cmd === "edit" || cmd === "update") {
      const id = String(flags.id ?? positional[1] ?? "").trim();
      const ws = editWorkstream(id, {
        ...(flags.name !== undefined ? { name: flags.name } : {}),
        ...(flags["max-items"] !== undefined ? { maxItems: Number(flags["max-items"]) } : {}),
        ...(flags["max-slots"] !== undefined ? { maxSlots: Number(flags["max-slots"]) } : {}),
        ...(flags.priority !== undefined ? { priority: Number(flags.priority) } : {}),
        ...(flags.tags !== undefined ? { tags: parseTags(flags.tags) } : {}),
        ...(flags["clear-verify-command"] ? { verifyCommand: "" } : (flags["verify-command"] !== undefined ? { verifyCommand: flags["verify-command"] } : {})),
        ...(flags.blueprint !== undefined ? { blueprint: flags.blueprint } : {}),
        ...(flags.domain !== undefined ? { domain: flags.domain } : {}),
        ...(flags["include-changes"] !== undefined || flags["no-include-changes"] !== undefined ? { includeChanges: Boolean(flags["include-changes"]) } : {}),
        ...(recoveryPolicyFromFlags(flags) !== undefined ? { recoveryPolicy: recoveryPolicyFromFlags(flags) } : {}),
      }, { dispatchDir, env, by: flags.by ?? "cli", note: flags.note ?? "" });
      outputJson({ ok: true, workstream: summarizeWorkstream(ws, { env }) }, log);
      return 0;
    }
    if (cmd === "clone") {
      const sourceId = String(flags.id ?? positional[1] ?? "").trim();
      const newId = String(flags["new-id"] ?? positional[2] ?? "").trim();
      if (!sourceId || !newId) throw Object.assign(new Error("clone requires --id <source> --new-id <new>"), { code: "USAGE" });
      const ws = cloneWorkstream(sourceId, newId, {
        ...(flags.name !== undefined ? { name: flags.name } : {}),
        ...(flags["max-items"] !== undefined ? { maxItems: Number(flags["max-items"]) } : {}),
        ...(flags["max-slots"] !== undefined ? { maxSlots: Number(flags["max-slots"]) } : {}),
        ...(flags.priority !== undefined ? { priority: Number(flags.priority) } : {}),
        ...(flags.tags !== undefined ? { tags: parseTags(flags.tags) } : {}),
        ...(flags["verify-command"] !== undefined ? { verifyCommand: flags["verify-command"] } : {}),
        ...(flags.blueprint !== undefined ? { blueprint: flags.blueprint } : {}),
        ...(flags.domain !== undefined ? { domain: flags.domain } : {}),
        ...(recoveryPolicyFromFlags(flags) !== undefined ? { recoveryPolicy: recoveryPolicyFromFlags(flags) } : {}),
        paused: Boolean(flags.paused),
      }, { dispatchDir, env });
      outputJson({ ok: true, workstream: summarizeWorkstream(ws, { env }) }, log);
      return 0;
    }
    if (cmd === "run" || cmd === "detail") {
      const id = String(flags.id ?? positional[1] ?? "").trim();
      const runId = String(flags.run ?? positional[2] ?? "").trim();
      if (!runId) throw Object.assign(new Error("run detail requires --run <runId>"), { code: "USAGE" });
      const sprintDir = flags["sprint-dir"] ? path.resolve(String(flags["sprint-dir"])) : null;
      const detail = workstreamRunDetail(runId, { env, sprintDir, dispatchDir });
      if (id && detail.workstreamId !== id) throw Object.assign(new Error(`run ${runId} belongs to workstream ${detail.workstreamId}, not ${id}`), { code: "WORKSTREAM_RUN_MISMATCH" });
      outputJson(detail, log);
      return 0;
    }
    if (cmd === "auto-recover") {
      const id = String(flags.id ?? positional[1] ?? "").trim();
      if (!id) throw Object.assign(new Error("auto-recover requires --id <workstream-id>"), { code: "USAGE" });
      const sprintDir = flags["sprint-dir"] ? path.resolve(String(flags["sprint-dir"])) : null;
      const out = autoRecoverWorkstreamRuns(id, { env, sprintDir, dispatchDir, dryRun: Boolean(flags["dry-run"]) });
      outputJson({ ...out, workstream: summarizeWorkstream(readWorkstream(id, { dispatchDir }), { env, sprintDir }) }, log);
      return 0;
    }
    if (cmd === "cancel") {
      const id = String(flags.id ?? positional[1] ?? "").trim();
      if (!id) throw Object.assign(new Error("cancel requires --id <workstream-id>"), { code: "USAGE" });
      const sprintDir = flags["sprint-dir"] ? path.resolve(String(flags["sprint-dir"])) : null;
      let runId = String(flags.run ?? positional[2] ?? "").trim();
      if (!runId) {
        const runs = listSprintRecords({ dir: sprintDir, env })
          .filter((r) => r.workstreamId === id)
          .filter((r) => (r.packets ?? []).some((p) => ["queued", "running", "awaiting_integration", "interrupted", "failed", "verify_failed", "merge_conflict", "blocked", "needs_attention"].includes(p.status)))
          .sort((a, b) => Number(b.updatedAt ?? b.createdAt ?? 0) - Number(a.updatedAt ?? a.createdAt ?? 0));
        if (!runs.length) throw Object.assign(new Error(`no cancelable run for workstream: ${id}`), { code: "WORKSTREAM_RUN_NO_CANCELABLE" });
        runId = runs[0].sprintId;
      }
      const out = cancelWorkstreamRun(runId, { workstreamId: id, by: flags.by ?? "cli", note: flags.note ?? "", env, sprintDir, dispatchDir });
      outputJson({ ...out, workstream: summarizeWorkstream(readWorkstream(id, { dispatchDir }), { env, sprintDir }) }, log);
      return 0;
    }
    if (cmd === "pause" || cmd === "resume" || cmd === "archive" || cmd === "remove") {
      const id = String(flags.id ?? positional[1] ?? "").trim();
      if (cmd === "remove") {
        const removed = removeWorkstream(id, { dispatchDir, force: Boolean(flags.force), env });
        outputJson({ ok: true, id, removed }, log);
        return 0;
      }
      const ws = cmd === "pause"
        ? pauseWorkstream(id, { dispatchDir, reason: flags.reason ?? "paused", by: flags.by ?? "cli" })
        : cmd === "resume"
          ? resumeWorkstream(id, { dispatchDir, by: flags.by ?? "cli" })
          : archiveWorkstream(id, { dispatchDir, by: flags.by ?? "cli" });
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
