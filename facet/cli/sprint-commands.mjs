async function landIntegration(args) {
  const sprint = args?.sprint;
  const dispatchDir = resolveSlotDispatchDir(args?.env ?? process.env);
  const useLock = Boolean(sprint?.workstreamId || sprint?.globalSlotPool);
  if (!useLock) return landIntegrationUnlocked(args);
  return withLandLock({
    repoRoot: sprint.repoRoot,
    remote: args.remote ?? "gitee",
    branch: "main",
    dispatchDir,
    fn: () => landIntegrationUnlocked(args),
  });
}

// facet sprint CLI: plan / list / show / run / loop / status / recover / cleanup / integrate / land (facet-sprint/1)
//
// Fast iteration mode: live gap scanner -> independent packets -> one worktree
// + one persistent doubao-acp session per packet -> serial integration branch.

import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { scanRepoGaps } from "../../lib/goal-loop-scanner.js";
import { facetHarnessName } from "../../lib/harness-alias.js";
import { resolveSlotTarget, resolveSprintCapacityLimit } from "../../lib/tide-concurrency.js";
import { DEFAULT_DEV_MODE_ID, listDevModes, loadDevModeSnapshot, summarizeDevMode } from "../../lib/development-modes.js";
import { recommendDevModes } from "../../lib/development-mode-recommend.js";
import { loadModeHistory, loadModeHistoryRecords } from "../../lib/development-mode-stats.js";
import {
  activeExperiment,
  assignExperimentVariant,
  defaultExperimentsFile,
  loadExperiments,
  saveExperiments,
} from "../../lib/development-mode-experiments.js";
import {
  evaluatePacketGates,
  applyIntegrationGateResults,
  hasBlockingGateFailures,
  mergeGateResults,
  isSerialStageExecution,
  stageIndexForPacket,
  isStagedIncompletePacket,
  deriveStageProgress,
  deriveStageResponsibility,
} from "../../lib/development-gates.js";
import { A2A_EVENTS } from "../../lib/development-bindings.js";
import { flushA2APending, notifyPacketA2A } from "../../lib/development-a2a.js";
import { decideSprintOwnership } from "../../lib/sprint-ownership.js";
import { scaffoldObjectDocuments, autofillObjectDocuments } from "../../lib/development-doc-objects.js";
import { buildJudgeContext, judgeConfigOf, runJudgeGate, runJudgeGateAsync } from "../../lib/development-judge.js";
import { pruneDoubaoAcpLocalStorage } from "./doubao-storage.mjs";
import { quotaContinueConfig } from "../../scripts/lib/quota-continue.mjs";
import { resolvePacketConditions } from "../../lib/development-conditions.js";
import { resolveCentralVerify, runCentralVerify } from "../../lib/sprint-central-verify.js";
import { recordStageOverride } from "../../lib/development-stage-overrides.js";
import { migratePacketDocuments } from "../../lib/development-document-upgrade.js";
import { acquireGlobalSlot, resolveDispatchDir as resolveSlotDispatchDir, withLandLock } from "../../lib/tide-slot-pool.js";
import { readWorkstream, claimCandidates } from "../../lib/tide-workstreams.js";
import {
  buildSprintPlan,
  resolveSprintName,
  buildPacketPrompt,
  packetEffectiveDocuments,
  parseSprintResult,
  runSessionWithQuotaContinue,
  loadBlueprintIndex,
  saveSprintRecord,
  readSprintRecord,
  readSprintFile,
  listSprintRecords,
  sprintStoreDir,
  sprintIntegrationBranch,
  summarizeSprintPackets,
  refreshSprintStats,
  decideSprintGate,
  classifySprintFailure,
  failureInfoOfPacket,
} from "../../lib/facet-sprint.js";

const BOOLEAN_FLAGS = new Set(["json", "help", "dry-run", "include-changes", "include-planned", "retry-failed", "force", "no-blueprints", "no-changes", "auto-integrate", "no-auto-integrate", "auto-land", "no-auto-land", "no-push", "revoke", "no-history", "all-sprints", "clear", "write", "fill"]);
// Candidate ids already covered by a prior/active sprint in these states are
// not planned again automatically. `interrupted` is intentionally absent: a
// quota/timeout-interrupted packet is retried by a fresh packet in the next
// batch (same gap, fresh worktree) so it never gets stranded behind dedupe.
// `merge_conflict` / `verify_failed` are also retried automatically in a fresh
// sprint (starting from the latest integration head), but bounded by
// FACET_SPRINT_ATTENTION_REPLAN_RETRIES (default 2) so a permanently broken
// candidate still stops and waits for a human.
const PLANNED_SKIP_STATUSES = new Set(["queued", "running", "awaiting_integration", "integrated", "no_changes", "blocked", "failed", "needs_attention"]);
const PLANNED_REPLAN_FAILURE_STATUSES = new Set(["merge_conflict", "verify_failed"]);
const INTEGRATION_ATTENTION_STATUSES = new Set(["merge_conflict", "verify_failed"]);
const NOISE_PATHS = new Set([".facet-chat-session.json", ".facet-acp-sessions.json"]);

const USAGE = [
  "facet mode recommend [--goal \"...\"] [--repo .] [--sprint-dir dir] [--no-history] [--json]",
  "facet sprint plan --repo . [--mode fast-sprint|recommend|none] [--goal \"...\"] [--limit 18] [--capacity 18] [--blueprint name] [--domain d] [--include-changes] [--include-planned] [--retry-failed] [--id id] [--name label] [--dir dir] [--out sprint.json]",
  "facet sprint list [--dir dir]",
  "facet sprint show --id sprintId [--dir dir]",
  "facet sprint run --id sprintId [--capacity 1..TIDE_SLOT_TARGET] [--harness doubao-acp] [--only pkt-001,pkt-002] [--force] [--auto-integrate] [--auto-land] [--land-remote gitee] [--verify-command '...'] [--timeout-ms 1800000] [--dir dir]",
  "facet sprint loop [--repo .] [--mode fast-sprint|recommend|none] [--limit 200] [--capacity 18] [--harness doubao-acp] [--id id] [--name label] [--include-changes] [--include-planned] [--retry-failed] [--no-auto-integrate] [--no-auto-land] [--land-remote gitee] [--verify-command '...'] [--dir dir]",
  "facet sprint status --id sprintId [--dir dir]",
  "facet sprint recover --id sprintId [--dir dir]",
  "facet sprint cleanup --id sprintId [--dir dir]",
  "facet sprint cleanup --all-sprints [--dir dir]",
  "facet sprint approve --id sprintId --packet pkt-001 --gate <gateId> [--by who] [--note text] [--revoke] [--dir dir]",
  "facet sprint owner --id sprintId --packet pkt-001 --action <claim|assign|takeover|release> [--to who] [--by who] [--note text] [--dir dir]",
  "facet sprint reopen --id sprintId --packet pkt-001 --stage <stageId> [--by who] [--note text] [--force] [--dir dir]",
  "facet sprint stage-override --id sprintId --packet pkt-001 --stage <stageId> [--method <text>] [--role <roleId>] [--practices 'a;b'] [--exit-criteria 'a;b'] [--add-documents <json|@file>] [--replace-documents <json|@file>] [--note text] [--by who] [--clear] [--dir dir]",
  "facet sprint document-migrate --id sprintId --packet pkt-001 [--doc <docId>] [--to <templateId@version>] [--fill] [--write] [--by who] [--note text] [--dir dir]",
  "facet sprint close-packet --id sprintId --packet pkt-001[,pkt-002] --note text [--by who] [--write] [--dir dir]",
  "facet sprint waive-document --id sprintId --packet pkt-001 --doc <docId> --note text [--by who] [--write] [--dir dir]",
  "facet sprint notify --id sprintId --packet pkt-001 --event <packet_blocked|packet_failed|verify_failed|packet_ready|packet_integrated> [--dir dir]",
  "facet sprint judge --id sprintId --packet pkt-001 --gate <gateId> [--command '...' | --harness doubao] [--rubric text] [--timeout-ms 600000] [--dir dir]",
  "facet sprint integrate --id sprintId [--verify-command '...'] [--only pkt-001,pkt-002] [--dir dir]",
  "facet sprint land --id sprintId [--remote gitee] [--verify-command '...'] [--dir dir]",
];

function parseSprintArgs(argv) {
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

function intFlag(raw, name, { min, max, fallback }) {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw Object.assign(new Error(`--${name} must be integer in ${min}..${max}`), { code: "USAGE" });
  }
  return n;
}

function formatError(err) {
  const base = { ok: false, error: { code: err?.code ?? "SPRINT_ERROR", message: err?.message ?? String(err) } };
  if (err?.details) base.error.details = err.details;
  return base;
}

function outputJson(value, log) { log(JSON.stringify(value)); }

function tryGit(cwd, args, { timeout = 15000 } = {}) {
  try {
    const out = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout });
    if (out.status !== 0) return null;
    return String(out.stdout ?? "").trim() || null;
  } catch { return null; }
}

function tryGitWithError(cwd, args, { timeout = 60000 } = {}) {
  const out = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout, maxBuffer: 8 * 1024 * 1024 });
  return {
    ok: out.status === 0,
    stdout: String(out.stdout ?? "").trim(),
    stderr: String(out.stderr ?? "").trim(),
    status: out.status,
  };
}

function gitIsAncestor(cwd, ancestor, descendant) {
  const out = spawnSync("git", ["-C", cwd, "merge-base", "--is-ancestor", ancestor, descendant], { encoding: "utf8", timeout: 15000 });
  return out.status === 0;
}

function runProcessAsync(command, args, { cwd = null, timeout = 15000, maxBuffer = 8 * 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    const append = (current, chunk) => {
      const next = current + chunk.toString("utf8");
      return next.length > maxBuffer ? next.slice(-maxBuffer) : next;
    };
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ok: !result.timedOut && result.status === 0,
        status: result.status ?? null,
        timedOut: Boolean(result.timedOut),
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        error: result.error ? String(result.error?.message ?? result.error) : null,
      });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
      finish({ status: null, timedOut: true, error: "timeout" });
    }, timeout);
    child.stdout?.on("data", (chunk) => { stdout = append(stdout, chunk); });
    child.stderr?.on("data", (chunk) => { stderr = append(stderr, chunk); });
    child.on("error", (err) => finish({ status: null, timedOut, error: err }));
    child.on("close", (code) => finish({ status: code, timedOut, error: timedOut ? "timeout" : null }));
  });
}

function gitAsync(cwd, args, options = {}) {
  return runProcessAsync("git", ["-C", cwd, ...args], { timeout: 15000, ...options });
}

async function tryGitAsync(cwd, args, options = {}) {
  const out = await gitAsync(cwd, args, options);
  if (!out.ok) return null;
  return out.stdout || null;
}

async function gitIsAncestorAsync(cwd, ancestor, descendant) {
  const out = await gitAsync(cwd, ["merge-base", "--is-ancestor", ancestor, descendant], { timeout: 15000 });
  return out.ok;
}

function loadRecordOrThrow(flags) {
  let record = null;
  if (flags.file) record = readSprintFile(flags.file);
  else {
    const id = String(flags.id ?? "").trim();
    if (!id) throw Object.assign(new Error("missing --id sprintId (or --file sprint.json)"), { code: "USAGE" });
    record = readSprintRecord(id, { dir: flags.dir ?? null });
    if (!record) throw Object.assign(new Error("sprint not found: " + id), { code: "SPRINT_NOT_FOUND" });
  }
  if (flags.dir) record.worktreeRoot = record.worktreeRoot || path.join(path.resolve(flags.dir), record.sprintId);
  return record;
}

function storeOpts(flags) { return { dir: flags.dir ? path.resolve(flags.dir) : null }; }

function hasUnlandedIntegratedPackets(sprint) {
  return (sprint?.packets ?? []).some((p) => p?.status === "integrated" && !p.landedAt && !p.landedSha);
}

function countUnlandedIntegratedPackets(sprint) {
  return (sprint?.packets ?? []).filter((p) => p?.status === "integrated" && !p.landedAt && !p.landedSha).length;
}

// After a failed landing/verification, only retry automatically when a packet
// integrated AFTER that failure arrived (new work to verify). Without this a
// red central CI would be re-run on every supervisor poll. Manual `sprint land`
// (or dispatching new packets) is the explicit retry path.
function hasNewUnlandedSinceLandFailure(sprint) {
  const lastFailAt = Number(sprint?.integration?.lastLandAttemptAt) || 0;
  if (!sprint?.integration?.lastLandError) return true;
  return (sprint?.packets ?? []).some((p) => p?.status === "integrated" && !p.landedAt && !p.landedSha && (Number(p.integratedAt) || 0) > lastFailAt);
}

function recordCentralVerification(sprint, record) {
  const existing = Array.isArray(sprint?.integration?.verifications) ? sprint.integration.verifications : [];
  sprint.integration = {
    ...(sprint.integration ?? {}),
    verifications: [...existing, record].slice(-50),
    updatedAt: Date.now(),
  };
  return sprint.integration;
}

function safeSprintPathSegment(value, fallback = "sprint") {
  const cleaned = String(value ?? "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
  return cleaned || fallback;
}

function packetRows(packets = []) {
  return packets.map((p) => ({
    id: p.id,
    title: p.title,
    status: p.status,
    blueprint: p.blueprint,
    group: p.group ?? null,
    attempts: p.attempts ?? 0,
    sessionId: p.sessionId ?? (p.worktree ? readSessionFile(p.worktree) : null),
    worktree: p.worktree ?? null,
    worktreeExists: Boolean(p.worktree && fs.existsSync(p.worktree)),
    branch: p.branch ?? null,
    commitSha: p.commitSha ?? null,
    changedFiles: Array.isArray(p.changedFiles) ? p.changedFiles.length : 0,
    resultMarker: p.resultMarker ?? null,
    lastError: p.lastError ?? null,
    failureKind: p.failureKind ?? null,
    failureRetryable: p.failureRetryable ?? null,
    prior: p.prior ?? null,
  }));
}

function modeSummaryOfRecord(record) {
  if (!record) return null;
  if (record.modePlugin) return record.modePlugin;
  if (record.modeSnapshot) return summarizeDevMode(record.modeSnapshot);
  return null;
}

// Whether an `integrated` packet has proof it actually reached the remote main.
// Historically packet.status=integrated only meant "merged into this sprint's
// integration branch"; if the final land failed (e.g. merge conflict), those
// packets never reached main and must not suppress future planning. Older
// records without `integration.lastLandError` keep their historical meaning.
function packetLandedToMain(record, packet) {
  if (packet?.landedAt || packet?.landedSha) return true;
  const integration = record?.integration;
  if (!integration) return true;
  return !integration.lastLandError;
}

function normalizeRepoRoot(raw) {
  const value = String(raw ?? "").trim();
  if (!value) return "";
  try { return path.resolve(value); } catch { return value; }
}

// Returns the dedupe exclusion list plus metadata for candidates that still
// need a bounded closure pass. Rules:
//  - explicit skip states stay skipped by design;
//  - `integrated` only counts as landed when there is landing proof (or a
//    legacy record without a land error); unlanded integrated packets from a
//    failed land are released back to planning;
//  - landed integrated / `no_changes` candidates that are STILL present in the
//    live gap scan get at most FACET_SPRINT_CLOSURE_PASSES (default 1) closure
//    packets to finish verification/archival instead of silently vanishing;
//  - `failed` candidates are classified by failure reason: retryable classes
//    (`infra` / `systemic` / `transient`) get bounded automatic replays
//    (FACET_SPRINT_FAILED_REPLAN_RETRIES, default 2); `candidate` / unknown
//    failures stay terminal; explicit `retryFailed` releases all historical
//    `failed` entries without bypassing other skip states.
function planCandidatePolicy(records, sprintId, { env = process.env, repoRoot = null, retryFailed = false } = {}) {
  const excluded = new Set();
  const failureCounts = new Map();
  const failedRetries = new Map();
  const covered = new Map();
  const prior = new Map();
  const unlanded = new Map();
  const targetRepo = normalizeRepoRoot(repoRoot);
  for (const record of records) {
    if (!record || record.sprintId === sprintId) continue;
    const recordRepo = normalizeRepoRoot(record.repoRoot);
    if (targetRepo && recordRepo && recordRepo !== targetRepo) continue;
    for (const packet of record.packets ?? []) {
      const candidateId = String(packet?.candidateId ?? "").trim();
      if (!candidateId) continue;
      const status = String(packet?.status ?? "");
      if (status === "integrated") {
        if (!packetLandedToMain(record, packet)) {
          unlanded.set(candidateId, {
            status,
            sprintId: record.sprintId,
            landError: record.integration?.lastLandError ?? null,
          });
          continue;
        }
        const hasLandProof = Boolean(
          packet.landedAt
          || packet.landedSha
          || (record.integration?.landedSha && !record.integration?.lastLandError),
        );
        if (!hasLandProof) {
          // Legacy integrated record with no explicit landing proof and no
          // recorded land failure: preserve historical skip behavior.
          excluded.add(candidateId);
          continue;
        }
        const prev = covered.get(candidateId) ?? { landedIntegrated: 0, noChanges: 0, lastSprintId: null, lastStatus: null };
        prev.landedIntegrated += 1;
        prev.lastSprintId = record.sprintId;
        prev.lastStatus = status;
        covered.set(candidateId, prev);
        continue;
      }
      if (status === "no_changes") {
        const prev = covered.get(candidateId) ?? { landedIntegrated: 0, noChanges: 0, lastSprintId: null, lastStatus: null };
        prev.noChanges += 1;
        prev.lastSprintId = record.sprintId;
        prev.lastStatus = status;
        covered.set(candidateId, prev);
        continue;
      }
      if (status === "failed") {
        if (retryFailed) continue;
        const info = failureInfoOfPacket(packet);
        if (!info.retryable) {
          excluded.add(candidateId);
          continue;
        }
        const prev = failedRetries.get(candidateId) ?? { count: 0 };
        prev.count += 1;
        prev.kind = info.kind;
        prev.lastError = String(packet.lastError ?? "").slice(-300);
        prev.sprintId = record.sprintId;
        prev.packetId = packet.id ?? null;
        failedRetries.set(candidateId, prev);
        continue;
      }
      if (PLANNED_SKIP_STATUSES.has(status)) excluded.add(candidateId);
      else if (PLANNED_REPLAN_FAILURE_STATUSES.has(status)) failureCounts.set(candidateId, (failureCounts.get(candidateId) ?? 0) + 1);
    }
  }
  const maxRetries = Math.max(0, Number(env.FACET_SPRINT_ATTENTION_REPLAN_RETRIES ?? 2) || 0);
  for (const [candidateId, count] of failureCounts) {
    if (excluded.has(candidateId)) continue;
    if (count >= maxRetries) excluded.add(candidateId);
  }
  const maxFailedRetries = Math.max(0, Number(env.FACET_SPRINT_FAILED_REPLAN_RETRIES ?? 2) || 0);
  for (const [candidateId, info] of failedRetries) {
    if (excluded.has(candidateId) || covered.has(candidateId) || unlanded.has(candidateId)) continue;
    if (info.count > maxFailedRetries) excluded.add(candidateId);
  }
  const maxClosure = Math.max(0, Number(env.FACET_SPRINT_CLOSURE_PASSES ?? 1) || 0);
  for (const [candidateId, info] of covered) {
    if (excluded.has(candidateId)) continue;
    const attempts = info.landedIntegrated + info.noChanges;
    if (attempts > maxClosure) {
      excluded.add(candidateId);
      continue;
    }
    prior.set(candidateId, {
      closure: true,
      kind: candidateId.startsWith("change:") ? "change" : "story",
      status: info.lastStatus,
      sprintId: info.lastSprintId,
      attempts,
    });
  }
  for (const [candidateId, info] of unlanded) {
    if (excluded.has(candidateId) || prior.has(candidateId)) continue;
    prior.set(candidateId, {
      landFailed: true,
      status: info.status,
      sprintId: info.sprintId,
      landError: String(info.landError ?? "").slice(-300),
    });
  }
  for (const [candidateId, info] of failedRetries) {
    if (excluded.has(candidateId) || prior.has(candidateId)) continue;
    prior.set(candidateId, {
      failedRetry: true,
      failureKind: info.kind,
      sprintId: info.sprintId,
      packetId: info.packetId,
      attempts: info.count,
      lastError: info.lastError,
    });
  }
  return { excluded: [...excluded], prior };
}

function resolveModeForPlan(flags, repo, { env = process.env, sprintId = null } = {}) {
  if (flags._modeSnapshot) return { snapshot: flags._modeSnapshot, recommendation: null, experiment: null };
  const explicit = flags.mode === undefined ? "" : String(flags.mode).trim();
  if (explicit === "none") return { snapshot: null, recommendation: null, experiment: null };
  let id = explicit || DEFAULT_DEV_MODE_ID;
  let recommendation = null;
  let experiment = null;
  if (explicit === "recommend" || explicit === "auto") {
    const expFile = flags["experiments-file"]
      ? path.resolve(String(flags["experiments-file"]))
      : defaultExperimentsFile(env);
    const expState = loadExperiments(expFile);
    const active = activeExperiment(expState);
    if (active && sprintId) {
      const records = flags["no-history"]
        ? []
        : loadModeHistoryRecords({ dir: flags["sprint-dir"] || flags.dir || null, env }).records;
      const assignment = assignExperimentVariant(active, sprintId, { records });
      if (assignment) {
        id = assignment.mode;
        experiment = {
          ...assignment,
          experimentFile: expFile,
          persist: () => saveExperiments(expState, expFile),
        };
      }
    }
    if (!experiment) {
      const listed = listDevModes({ repoRoot: repo });
      const history = flags["no-history"] ? null : loadModeHistory({ dir: flags["sprint-dir"] || flags.dir || null, env });
      const picked = recommendDevModes({ goal: flags.goal ?? "", modes: listed.modes, history });
      recommendation = picked;
      if (!picked.recommended) {
        throw Object.assign(new Error("no valid development modes available for recommendation"), { code: "DEV_MODE_NOT_FOUND" });
      }
      id = picked.recommended.id;
    }
  }
  try {
    return { snapshot: loadDevModeSnapshot(id, { repoRoot: repo }), recommendation, experiment };
  } catch (err) {
    if (!explicit && err?.code === "DEV_MODE_NOT_FOUND") return { snapshot: null, recommendation, experiment };
    throw err;
  }
}

export function runPlan({ flags, deps = {} }) {
  const env = deps.env ?? process.env;
  const workstreamId = flags["workstream-id"] ? String(flags["workstream-id"]).trim() : null;
  const workstream = workstreamId ? readWorkstream(workstreamId, { dispatchDir: resolveSlotDispatchDir(env) }) : null;
  if (workstreamId && !workstream) {
    throw Object.assign(new Error(`workstream not found: ${workstreamId}`), { code: "WORKSTREAM_NOT_FOUND" });
  }
  const repo = path.resolve(flags.repo ?? workstream?.repo ?? process.cwd());
  const baseSha = flags.base ?? tryGit(repo, ["rev-parse", "HEAD"]);
  if (!baseSha) {
    throw Object.assign(new Error("cannot resolve base commit in " + repo + "; pass --base"), { code: "SPRINT_PLAN_ARGS_INVALID" });
  }
  const sprintId = String(flags.id ?? "").trim() || `sprint-${Date.now()}`;
  const modeResolution = resolveModeForPlan(workstream ? { ...flags, _modeSnapshot: workstream.modeSnapshot } : flags, repo, { env, sprintId });
  const modeSnapshot = modeResolution.snapshot;
  const planning = modeSnapshot?.planning ?? {};
  const strategy = workstream?.strategy ?? modeSnapshot?.orchestration?.strategy ?? "batch";
  const capacityLimit = resolveSprintCapacityLimit(env);
  const defaultCapacity = strategy === "per-item" ? 1 : (workstream?.maxSlots ?? planning.capacity ?? capacityLimit);
  const capacity = intFlag(flags.capacity, "capacity", { min: 1, max: capacityLimit, fallback: Math.max(1, Math.min(capacityLimit, Number(defaultCapacity) || capacityLimit)) });
  const limit = intFlag(flags.limit, "limit", { min: 1, max: 200, fallback: workstream?.maxItems ?? (strategy === "per-item" ? 1 : (planning.limit ?? capacity)) });
  const dir = flags.dir ? path.resolve(flags.dir) : sprintStoreDir(env);
  const policy = flags["include-planned"]
    ? { excluded: [], prior: new Map() }
    : planCandidatePolicy(listSprintRecords(storeOpts(flags)), sprintId, {
      env,
      repoRoot: repo,
      retryFailed: Boolean(flags["retry-failed"]),
    });
  const excludeIds = policy.excluded;
  const modeSources = new Set(Array.isArray(planning.sources) ? planning.sources : []);
  const scopeScoped = Boolean(workstream && (workstream.scope?.blueprint || workstream.scope?.domain));
  const scanBlueprints = !flags["no-blueprints"] && (!modeSources.size || modeSources.has("blueprints"));
  const scanChanges = !flags["no-changes"] && (Boolean(flags["include-changes"]) || Boolean(workstream?.scope?.includeChanges) || (!scopeScoped && modeSources.has("changes")));
  const scan = scanRepoGaps({
    repoRoot: repo,
    blueprint: flags.blueprint ?? workstream?.scope?.blueprint ?? null,
    domain: flags.domain ?? workstream?.scope?.domain ?? null,
    scanBlueprints,
    scanChanges,
    excludeIds,
    limit: 200,
  });
  const blueprintIndex = loadBlueprintIndex(repo);
  let planCandidates = scan.candidates;
  if (workstream && !flags["dry-run"]) {
    const claimed = claimCandidates({
      dispatchDir: resolveSlotDispatchDir(env),
      workstreamId: workstream.id,
      runId: sprintId,
      repoRoot: repo,
      candidates: planCandidates,
      limit,
    });
    planCandidates = claimed.selected;
  }
  const worktreeRoot = path.join(dir, sprintId);
  const sprint = buildSprintPlan({
    repoRoot: repo,
    candidates: planCandidates,
    blueprintIndex,
    limit,
    capacity,
    sprintId,
    baseSha,
    env,
    scanStats: scan.stats,
    filters: scan.filters,
    worktreeRoot,
    modeSnapshot,
    name: flags.name ?? null,
    priorByCandidate: policy.prior,
  });
  const resolvedName = resolveSprintName(sprint);
  const planExperiment = modeResolution.experiment
    ? {
      experimentId: modeResolution.experiment.experimentId,
      variant: modeResolution.experiment.mode,
      assignedVariant: modeResolution.experiment.assignedVariant,
      ...(modeResolution.experiment.fallbackFrom ? { fallbackFrom: modeResolution.experiment.fallbackFrom } : {}),
      ...(modeResolution.experiment.guardrailReasons?.length ? { guardrailReasons: modeResolution.experiment.guardrailReasons } : {}),
      at: modeResolution.experiment.at ?? new Date().toISOString(),
    }
    : null;
  if (planExperiment) sprint.modeExperiment = planExperiment;
  if (workstream) {
    const runKind = strategy === "batch" ? "sprint" : ({ "per-item": "item", "scope-stream": "stream", "exploration-round": "round" }[strategy] || strategy);
    sprint.workstreamId = workstream.id;
    sprint.runKind = runKind;
    sprint.modeLabel = workstream.label;
    sprint.orchestration = workstream.modeSnapshot?.orchestration ?? modeSnapshot?.orchestration ?? null;
    sprint.globalSlotPool = true;
    sprint.slotPoolLimit = resolveSlotTarget(env);
  }
  let recordPath = null;
  if (!flags["dry-run"]) {
    recordPath = saveSprintRecord(sprint, storeOpts(flags));
    if (planExperiment && typeof modeResolution.experiment?.persist === "function") modeResolution.experiment.persist();
    if (flags.out) fs.writeFileSync(path.resolve(flags.out), JSON.stringify(sprint, null, 2) + "\n", "utf8");
  }
  const modePlugin = modeSnapshot ? {
    ...summarizeDevMode(modeSnapshot),
    materials: summarizeDevMode(modeSnapshot)?.materials ?? [],
  } : null;
  return {
    ok: true,
    sprintId,
    name: resolvedName.name,
    nameSource: resolvedName.source,
    dryRun: Boolean(flags["dry-run"]),
    saved: Boolean(recordPath),
    ...(recordPath ? { path: recordPath } : {}),
    repoRoot: repo,
    baseSha,
    mode: modeSnapshot?.id ?? null,
    modePlugin,
    ...(modeResolution.recommendation ? { modeRecommendation: modeResolution.recommendation } : {}),
    ...(planExperiment ? { modeExperiment: planExperiment } : {}),
    storyGroups: sprint.storyGroups ?? [],
    stats: sprint.stats,
    scan: scan.stats,
    packets: sprint.packets.map((p) => ({ id: p.id, title: p.title, candidateId: p.candidateId, blueprint: p.blueprint, group: p.group ?? null, status: p.status, prior: p.prior ?? null })),
  };
}

function runList({ flags }) {
  const records = listSprintRecords(storeOpts(flags));
  return {
    ok: true,
    count: records.length,
sprints: records.map((r) => {
      const resolvedName = resolveSprintName(r);
      return {
        sprintId: r.sprintId,
        name: resolvedName.name,
        nameSource: resolvedName.source,
        status: r.status,
        mode: r.mode ?? null,
        modeName: r.modePlugin?.name ?? r.modeSnapshot?.name ?? null,
        methodId: r.modePlugin?.method?.id ?? r.modeSnapshot?.method?.id ?? null,
        methodName: r.modePlugin?.method?.name ?? r.modeSnapshot?.method?.name ?? null,
        storyGroupCount: Array.isArray(r.storyGroups) ? r.storyGroups.length : 0,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        baseSha: r.baseSha,
        stats: summarizeSprintPackets(r.packets),
      };
    }),
  };
}

function runShow({ flags }) {
  const record = loadRecordOrThrow(flags);
  const resolvedName = resolveSprintName(record);
  return {
    ok: true,
    sprintId: record.sprintId,
    name: resolvedName.name,
    nameSource: resolvedName.source,
    status: record.status,
    repoRoot: record.repoRoot,
    baseSha: record.baseSha,
    capacity: record.capacity,
    mode: record.mode ?? null,
    modePlugin: modeSummaryOfRecord(record),
    storyGroups: record.storyGroups ?? [],
    stats: summarizeSprintPackets(record.packets),
    scanStats: record.scanStats,
    worktreeRoot: record.worktreeRoot,
    integration: record.integration ?? null,
    packets: record.packets,
  };
}

function isInsideWorktree(dir) {
  return Boolean(dir) && fs.existsSync(dir) && tryGit(dir, ["rev-parse", "--is-inside-work-tree"]) === "true";
}

function ensureWorktree({ repo, baseRef, worktree, label = "packet" }) {
  if (isInsideWorktree(worktree)) return { created: false, worktree };
  if (fs.existsSync(worktree)) {
    tryGit(repo, ["worktree", "remove", "--force", worktree], { timeout: 30000 });
    fs.rmSync(worktree, { recursive: true, force: true });
  }
  fs.mkdirSync(path.dirname(worktree), { recursive: true });
  const out = spawnSync("git", ["-C", repo, "worktree", "add", "--detach", worktree, baseRef], {
    encoding: "utf8",
    timeout: 180000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (out.status !== 0) {
    throw Object.assign(new Error(`worktree add failed for ${label}: ` + String((out.stderr || out.stdout || "")).trim().slice(-500)), { code: "SPRINT_WORKTREE_FAILED" });
  }
  return { created: true, worktree };
}

async function isInsideWorktreeAsync(dir) {
  if (!dir || !fs.existsSync(dir)) return false;
  const out = await gitAsync(dir, ["rev-parse", "--is-inside-work-tree"], { timeout: 15000 });
  return out.ok && out.stdout === "true";
}

async function removeWorktreeAsync({ repo, worktree, timeoutMs = 120000 }) {
  if (!worktree || !fs.existsSync(worktree)) return { ok: true, removed: false };
  const remove = await gitAsync(repo, ["worktree", "remove", "--force", worktree], { timeout: timeoutMs });
  if (remove.ok || !fs.existsSync(worktree)) return { ok: true, removed: true };
  try {
    await fs.promises.rm(worktree, { recursive: true, force: true, maxRetries: 0 });
  } catch { /* ignore */ }
  await gitAsync(repo, ["worktree", "prune"], { timeout: 30000 });
  return { ok: !fs.existsSync(worktree), removed: true };
}

async function ensureWorktreeAsync({ repo, baseRef, worktree, label = "packet", timeoutMs = 300000 }) {
  if (await isInsideWorktreeAsync(worktree)) return { created: false, worktree };
  if (fs.existsSync(worktree)) await removeWorktreeAsync({ repo, worktree, timeoutMs: 30000 });
  await fs.promises.mkdir(path.dirname(worktree), { recursive: true });
  const out = await gitAsync(repo, ["worktree", "add", "--detach", worktree, baseRef], { timeout: timeoutMs });
  if (!out.ok) {
    throw Object.assign(new Error(`worktree add failed for ${label}: ` + String(out.stderr || out.stdout || out.error || "timeout").trim().slice(-500)), { code: "SPRINT_WORKTREE_FAILED" });
  }
  return { created: true, worktree };
}

function diskFreeMb(dir) {
  try {
    const s = fs.statfsSync(dir);
    return Math.floor((Number(s.bavail) * Number(s.bsize)) / (1024 * 1024));
  } catch { return null; }
}

function minFreeMb(env = process.env) {
  const n = Number(env.FACET_SPRINT_MIN_FREE_MB ?? 3000);
  return Number.isFinite(n) && n >= 0 ? n : 3000;
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === "EPERM"; }
}

function acquireRunnerLock(sprint) {
  fs.mkdirSync(sprint.worktreeRoot, { recursive: true });
  const lockPath = path.join(sprint.worktreeRoot, "runner.lock");
  try {
    const raw = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    if (pidAlive(Number(raw?.pid)) && Number(raw.pid) !== process.pid) {
      throw Object.assign(new Error(`sprint ${sprint.sprintId} already has a live runner pid=${raw.pid}`), { code: "SPRINT_RUNNER_ACTIVE" });
    }
  } catch (e) {
    if (e?.code === "SPRINT_RUNNER_ACTIVE") throw e;
  }
  fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, at: Date.now() }) + "\n", "utf8");
  return () => {
    try {
      const raw = JSON.parse(fs.readFileSync(lockPath, "utf8"));
      if (Number(raw?.pid) === process.pid) fs.rmSync(lockPath, { force: true });
    } catch { /* ignore */ }
  };
}

function removePacketWorktree({ sprint, packet }) {
  const wt = packet?.worktree;
  if (!wt || !sprint.worktreeRoot) return false;
  const root = path.resolve(sprint.worktreeRoot);
  if (!path.resolve(wt).startsWith(path.join(root, "workbenches") + path.sep)) return false;
  if (!fs.existsSync(wt)) {
    packet.worktreeRemovedAt = packet.worktreeRemovedAt || Date.now();
    return false;
  }
  const r = spawnSync("git", ["-C", sprint.repoRoot, "worktree", "remove", "--force", wt], { encoding: "utf8", timeout: 120000, maxBuffer: 8 * 1024 * 1024 });
  if (r.status !== 0) {
    try { fs.rmSync(wt, { recursive: true, force: true }); } catch { return false; }
    tryGit(sprint.repoRoot, ["worktree", "prune"], { timeout: 30000 });
  }
  packet.worktreeRemovedAt = Date.now();
  return true;
}

function resetStaleRunningPackets(sprint, persist) {
  let reset = 0;
  for (const packet of sprint.packets) {
    if (packet.status !== "running") continue;
    packet.status = "interrupted";
    packet.lastError = "previous runner exited mid-session; will resume in the same session";
    packet.finishedAt = Date.now();
    if (!packet.sessionId && packet.worktree) packet.sessionId = readSessionFile(packet.worktree);
    reset += 1;
  }
  if (reset) {
    refreshSprintStats(sprint);
    persist();
  }
  return reset;
}

function isTransientAcpError(text) {
  return /MCP servers did not become ready in time|ACP Internal error|ACP "invalid argument"|ECONNRESET|ECONNREFUSED|EPIPE|socket hang up|fetch failed|rate limit|too many requests|\b429\b|overloaded|temporarily unavailable|No space left on device/i.test(String(text ?? ""));
}

// Errors that indicate the local ACP runtime itself is broken for every
// session (e.g. Doubao CLI local storage full → `"invalid argument"` on
// session/new), not that one packet's task is bad. These must never burn a
// queued packet into `failed`: requeue the packet and trip a circuit breaker.
function isSystemicAcpError(text) {
  return /ACP "invalid argument"|MCP servers did not become ready in time/i.test(String(text ?? ""));
}

function isImmediateSystemicAcpError(text) {
  return /ACP "invalid argument"/i.test(String(text ?? ""));
}

function markFailureClassification(packet, errorText) {
  const info = classifySprintFailure(errorText);
  packet.failureKind = info.kind;
  packet.failureRetryable = info.retryable;
  return info;
}

function readSessionFile(worktree) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(worktree, ".facet-chat-session.json"), "utf8"));
    return typeof parsed?.sessionId === "string" && parsed.sessionId.trim() ? parsed.sessionId.trim() : null;
  } catch { return null; }
}

function spawnFacetTurn({ facetScript, args, cwd, timeoutMs, env = process.env }) {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const child = spawn(process.execPath, [facetScript, ...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* ignore */ } }, 5000).unref?.();
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on("data", (d) => { stdout += d.toString(); if (stdout.length > 32 * 1024 * 1024) stdout = stdout.slice(-16 * 1024 * 1024); });
    child.stderr.on("data", (d) => { stderr += d.toString(); if (stderr.length > 32 * 1024 * 1024) stderr = stderr.slice(-16 * 1024 * 1024); });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ ok: false, result: null, stdout, stderr: stderr + "\n" + (err?.message ?? err), timedOut: false, exitCode: null });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      let result = null;
      const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        try {
          const parsed = JSON.parse(lines[i]);
          if (parsed && typeof parsed === "object") { result = parsed; break; }
        } catch { /* not JSON line */ }
      }
      const ok = code === 0 && Boolean(result) && result.ok !== false;
      resolve({ ok, result, stdout, stderr, timedOut, exitCode: code });
    });
  });
}

export function buildSprintChatArgs({ harness, worktree, prompt, resume = null }) {
  const args = ["chat", "--harness", harness, "--mode", "solo", "--json", "--work", worktree];
  if (resume) args.push("--resume", resume);
  args.push("--prompt", prompt);
  return args;
}

async function defaultTurn({ sprint, packet, harness, timeoutMs, prompt, resume, facetScript = null, env = process.env }) {
  const script = facetScript || path.join(path.dirname(fileURLToPath(import.meta.url)), "facet.js");
  const args = buildSprintChatArgs({ harness, worktree: packet.worktree, prompt, resume });
  const childEnv = { ...env };
  if (packet.memoryBinding) {
    childEnv.FACET_SPRINT_MEMORY_SCOPE = packet.memoryBinding.scope;
    childEnv.FACET_SPRINT_MEMORY_KEY_BY = packet.memoryBinding.keyBy;
    childEnv.FACET_SPRINT_MEMORY_KEY_VALUE = packet.memoryBinding.keyValue;
  }
  if (packet.abilityBinding) {
    childEnv.FACET_SPRINT_ABILITY_PACKS = (packet.abilityBinding.packs ?? []).join(",");
    childEnv.FACET_SPRINT_ABILITY_SKILLS = (packet.abilityBinding.skills ?? []).join(",");
    if (packet.abilityBinding.note) childEnv.FACET_SPRINT_ABILITY_NOTE = packet.abilityBinding.note;
  }
  const out = await spawnFacetTurn({ facetScript: script, args, cwd: sprint.repoRoot, timeoutMs, env: childEnv });
  if (!out.result && out.ok) {
    const sid = readSessionFile(packet.worktree);
    if (sid) out.result = { ok: true, sessionId: sid, text: out.stdout.slice(-1200) };
  }
  if (!out.result && out.ok) out.result = { ok: false, text: out.stdout.slice(-600) };
  return out;
}

function usageNumberOf(usage, keys) {
  if (!usage || typeof usage !== "object") return null;
  for (const key of keys) {
    const value = Number(usage[key]);
    if (Number.isFinite(value) && value >= 0) return value;
  }
  return null;
}

/** Accumulate per-packet turn count/duration and harness-reported token/cost usage. */
function recordTurnUsage(packet, outcome, durationMs) {
  const prev = packet.usage && typeof packet.usage === "object" ? packet.usage : {};
  const source = outcome?.session?.result?.usage ?? outcome?.session?.result?.turnUsage ?? outcome?.session?.usage ?? outcome?.usage ?? null;
  const input = usageNumberOf(source, ["inputTokens", "input_tokens", "promptTokens", "prompt_tokens"]);
  const output = usageNumberOf(source, ["outputTokens", "output_tokens", "completionTokens", "completion_tokens"]);
  const total = usageNumberOf(source, ["totalTokens", "total_tokens"]) ?? (input !== null || output !== null ? (input ?? 0) + (output ?? 0) : null);
  const cost = usageNumberOf(source, ["costUsd", "cost_usd", "totalCostUsd", "total_cost_usd"]);
  const next = {
    turns: (Number(prev.turns) || 0) + 1,
    durationMs: (Number(prev.durationMs) || 0) + Math.max(0, Number(durationMs) || 0),
    inputTokens: (Number(prev.inputTokens) || 0) + (input ?? 0),
    outputTokens: (Number(prev.outputTokens) || 0) + (output ?? 0),
    totalTokens: (Number(prev.totalTokens) || 0) + (total ?? 0),
    updatedAt: Date.now(),
  };
  if (input !== null || output !== null || total !== null) next.usageReported = true;
  else if (prev.usageReported) next.usageReported = true;
  if (cost !== null) {
    next.costUsd = (Number(prev.costUsd) || 0) + cost;
    next.costBasis = typeof source?.costBasis === "string" && source.costBasis ? source.costBasis : (typeof source?.cost_basis === "string" && source.cost_basis ? source.cost_basis : (prev.costBasis ?? "harness"));
  } else if (prev.costUsd !== undefined) {
    next.costUsd = prev.costUsd;
    if (prev.costBasis) next.costBasis = prev.costBasis;
  }
  packet.usage = next;
}

function dirtyEntries(worktree) {
  const raw = tryGit(worktree, ["status", "--porcelain"]);
  if (!raw) return [];
  return raw.split(/\r?\n/).filter(Boolean).map((line) => line.slice(3).trim()).filter((f) => f && !NOISE_PATHS.has(f));
}

function commitPacketWorktree({ sprint, packet }) {
  const wt = packet.worktree;
  const baseSha = sprint.baseSha;
  const dirty = dirtyEntries(wt);
  if (dirty.length) {
    // Restore tracked runtime noise before staging. NEVER pass an ignored path as
    // an explicit git pathspec (e.g. `:(exclude).facet-chat-session.json`):
    // `git add` rejects it with "paths are ignored by .gitignore" and the whole
    // packet commit fails even though the agent's work is intact.
    tryGit(wt, ["checkout", "--", ".facet-acp-sessions.json"]);
    const add = tryGitWithError(wt, ["add", "-A"]);
    if (!add.ok) return { ok: false, error: add.stderr || "git add failed" };
    const staged = tryGit(wt, ["diff", "--cached", "--name-only"]);
    if (staged) {
      const msg = `sprint(${sprint.sprintId}): ${packet.id} ${String(packet.title ?? "").slice(0, 80)}`;
      const commit = tryGitWithError(wt, ["-c", "user.name=Tide Sprint", "-c", "user.email=tide-sprint@local", "commit", "-m", msg]);
      if (!commit.ok) return { ok: false, error: commit.stderr || "git commit failed" };
    }
  }
  const head = tryGit(wt, ["rev-parse", "HEAD"]);
  if (!head || head === baseSha) {
    return { ok: true, changed: false, commitSha: null, changedFiles: [] };
  }
  const branchCheckout = tryGitWithError(wt, ["checkout", "-q", "-B", packet.branch]);
  if (!branchCheckout.ok) return { ok: false, error: branchCheckout.stderr || "git checkout -B failed" };
  const changedFiles = (tryGit(wt, ["diff", "--name-only", `${baseSha}..HEAD`]) || "").split(/\r?\n/).filter(Boolean);
  return { ok: true, changed: changedFiles.length > 0, commitSha: head, changedFiles };
}

async function runOnePacket({ sprint, packet, harness, timeoutMs, config, deps, persist, facetScript, isCircuitOpen = null, verifyCommand = null }) {
  const env = deps.env ?? process.env;
  const modeMethod = sprint.modeSnapshot?.method ?? sprint.modePlugin?.method ?? null;
  const serialStages = isSerialStageExecution(modeMethod) ? modeMethod.stages : null;
  const resumingInterrupted = packet.status === "interrupted";
  const initialStageIndex = serialStages ? stageIndexForPacket(packet, modeMethod) : 0;
  const sleepFn = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  packet.status = "running";
  packet.attempts = (packet.attempts ?? 0) + 1;
  packet.startedAt = Date.now();
  packet.finishedAt = null;
  packet.lastError = null;
  packet.failureKind = null;
  packet.failureRetryable = null;
  packet.resultMarker = null;
  packet.a2aNotification = null;
  packet.documentScaffold = null;
  packet.documentAutofill = null;
  refreshSprintStats(sprint);
  persist();

  const requeueSystemic = (errText, kind = "systemic_acp_failure") => {
    packet.status = "queued";
    packet.attempts = 0;
    packet.sessionId = null;
    packet.lastError = `${kind}: ${String(errText ?? "").trim().slice(-280)}`;
    packet.finishedAt = null;
    if (packet.worktree && fs.existsSync(packet.worktree)) {
      let clean = false;
      try { clean = dirtyEntries(packet.worktree).length === 0; } catch { clean = false; }
      if (clean) {
        for (const name of [".facet-chat-session.json", ".facet-acp-sessions.json"]) {
          try { fs.rmSync(path.join(packet.worktree, name), { force: true }); } catch { /* ignore */ }
        }
      }
    }
    refreshSprintStats(sprint);
    persist();
    return packet;
  };

  const notifyPacketEvent = async () => {
    const event = packet.status === "blocked"
      ? "packet_blocked"
      : packet.status === "verify_failed"
        ? "verify_failed"
        : packet.status === "failed"
          ? "packet_failed"
          : packet.status === "awaiting_integration"
            ? "packet_ready"
            : null;
    if (!event) return;
    await notifyPacketA2A({
      sprint,
      packet,
      event,
      modeMethod,
      env,
      fetchImpl: deps.fetch ?? null,
      persist,
    });
  };
  try {
    const root = sprint.worktreeRoot || path.join(sprintStoreDir(env), sprint.sprintId);
    packet.worktree = packet.worktree || path.join(root, "workbenches", packet.id);
    if (!isInsideWorktree(packet.worktree)) {
      await (deps.ensureWorktreeAsync ?? ensureWorktreeAsync)({ repo: sprint.repoRoot, baseRef: sprint.baseSha, worktree: packet.worktree, label: packet.id });
    }
    const effectiveDocs = packetEffectiveDocuments(packet, { sprint });
    const scaffold = scaffoldObjectDocuments({ worktree: packet.worktree, packet: { ...packet, documents: effectiveDocs } });
    if (scaffold.initialized.length || scaffold.skipped.length || scaffold.errors.length) packet.documentScaffold = scaffold;
    const turn = deps.runChatTurn
      ? async (text, { resume }) => deps.runChatTurn({ sprint, packet, harness, timeoutMs, prompt: text, resume })
      : async (text, { resume }) => defaultTurn({ sprint, packet, harness, timeoutMs, prompt: text, resume, facetScript, env });
    const maxTransient = Math.max(0, Number(env.FACET_SPRINT_TRANSIENT_RETRIES ?? 3) || 0);
    const retryBaseMs = Math.max(0, Number(env.FACET_SPRINT_RETRY_DELAY_MS ?? 15000) || 0);
    const executeTurnFlow = async ({ firstPrompt, fullPrompt }) => {
      let session = null;
      for (let attempt = 0; ; attempt += 1) {
        const sidForTurn = packet.sessionId || readSessionFile(packet.worktree);
        const prompt = attempt === 0 ? firstPrompt : (sidForTurn ? "继续" : fullPrompt);
        session = await runSessionWithQuotaContinue({
          turn,
          prompt,
          sessionId: sidForTurn || null,
          config,
          sleep: sleepFn,
          log: deps.log ?? (() => {}),
        });
        packet.sessionId = session.sessionId || packet.sessionId || readSessionFile(packet.worktree);
        if (session.ok && session.result) break;
        if (session.quotaExhausted || session.timedOut) break;
        const errText = [session.stderr, session.stdout, session.result?.text].filter(Boolean).join("\n");
        if (isImmediateSystemicAcpError(errText)) return { kind: "requeue", errText };
        if (isCircuitOpen?.()) break;
        if (!isTransientAcpError(errText) || attempt >= maxTransient) break;
        packet.lastError = `transient ACP failure; retry ${attempt + 1}/${maxTransient}: ${errText.trim().slice(-280)}`;
        refreshSprintStats(sprint);
        persist();
        if (retryBaseMs > 0) await sleepFn(retryBaseMs * (attempt + 1));
      }
      if (session.quotaExhausted) {
        return {
          kind: "stop",
          status: "interrupted",
          error: `quota still exhausted after ${session.quotaContinues} continue(s): ${session.quotaNotice ?? "quota notice"}`,
        };
      }
      if (session.timedOut) {
        return { kind: "stop", status: "interrupted", error: `session timed out after ${timeoutMs}ms` };
      }
      if (!session.ok || !session.result) {
        const finalErr = [session.stderr, session.stdout, session.result?.text].filter(Boolean).join("\n") || "facet chat failed";
        if (isSystemicAcpError(finalErr)) return { kind: "requeue", errText: finalErr };
        const error = String(session.stderr || session.stdout || "facet chat failed").slice(-800);
        markFailureClassification(packet, finalErr);
        return { kind: "stop", status: "failed", error };
      }
      return {
        kind: "ok",
        session,
        parsed: parseSprintResult(session.result.text ?? session.result.output ?? ""),
      };
    };
    const gateCtx = () => ({
      method: modeMethod,
      documents: packetEffectiveDocuments(packet, { sprint }),
      packet,
      worktree: packet.worktree,
      verifyCommand,
      executeCommand: deps.executeGateCommand ?? null,
    });
    const evaluateGatesWithAutoJudge = async (options) => {
      let evalResult = evaluatePacketGates(options);
      if (String(env.FACET_SPRINT_AUTO_JUDGE ?? "1") === "0") return evalResult;
      const methodGates = Array.isArray(modeMethod?.gates) ? modeMethod.gates : [];
      const stageFilter = typeof options?.stage === "string" && options.stage.trim() ? options.stage.trim() : null;
      const blockingJudgeIds = new Set(
        (evalResult.blocking ?? []).filter((g) => g && g.type === "judge" && g.id).map((g) => g.id),
      );
      const candidates = methodGates.filter(
        (gate) => blockingJudgeIds.has(gate.id) && (!stageFilter || gate.stage === stageFilter) && judgeConfigOf(gate).auto,
      );
      if (!candidates.length) return evalResult;
      let ran = false;
      for (const gate of candidates) {
        const config = judgeConfigOf(gate);
        if (!config.command && !config.harness) continue;
        packet.documentResults = evalResult.documentResults;
        packet.gateResults = mergeGateResults(packet.gateResults, evalResult.gateResults);
        const context = buildJudgeContext({
          sprint,
          packet: { ...packet, documentResults: evalResult.documentResults, gateResults: packet.gateResults },
          gate,
          worktree: packet.worktree,
        });
        const result = await runJudgeGateAsync({
          gate,
          context,
          env,
          ...(deps.executeJudgeCommand ? { executeCommand: deps.executeJudgeCommand } : {}),
          ...(deps.executeJudgeHarness ? { executeHarness: deps.executeJudgeHarness } : {}),
        });
        const at = new Date().toISOString();
        const runRecord = {
          gateId: gate.id,
          at,
          auto: true,
          ok: Boolean(result.ok),
          approved: result.ok ? result.approved === true : null,
          runner: result.runner ?? null,
          ...(result.ok
            ? { verdict: result.verdict }
            : { code: result.code, message: result.message, rawTail: result.rawTail ?? null }),
        };
        packet.gateJudgeRuns = [...(Array.isArray(packet.gateJudgeRuns) ? packet.gateJudgeRuns : []), runRecord].slice(-50);
        if (result.ok) {
          const verdict = result.verdict;
          const by = `judge:auto:${result.runner?.kind === "harness" ? result.runner.harness : "command"}`;
          const note = [
            verdict.summary,
            verdict.score !== undefined ? `score=${verdict.score}` : null,
            verdict.findings.length ? `findings=${verdict.findings.length}` : null,
          ].filter(Boolean).join("；").slice(0, 500);
          decideSprintGate(sprint, {
            packetId: packet.id,
            gateId: gate.id,
            approved: verdict.approved === true,
            by,
            note,
            now: Date.parse(at),
          });
          const judgeMeta = {
            runner: result.runner,
            approved: verdict.approved === true,
            summary: verdict.summary,
            ...(verdict.score !== undefined ? { score: verdict.score } : {}),
            findings: verdict.findings,
            at,
          };
          if (Array.isArray(packet.gateResults)) {
            packet.gateResults = packet.gateResults.map((g) => (g.id === gate.id ? { ...g, judge: judgeMeta } : g));
          }
        } else {
          packet.lastError = `auto judge failed for gate ${gate.id}: ${result.code ?? "JUDGE_FAILED"}: ${String(result.message ?? "").slice(-300)}`;
        }
        ran = true;
        persist();
      }
      if (!ran) return evalResult;
      evalResult = evaluatePacketGates(options);
      packet.documentResults = evalResult.documentResults;
      packet.gateResults = mergeGateResults(packet.gateResults, evalResult.gateResults);
      return evalResult;
    };

    const commitWithDocAutofill = ({ commit, stage = null }) => {
      if (!commit.ok || !commit.changed) return commit;
      let verificationReceipt = null;
      if (verifyCommand && String(verifyCommand).trim()) {
        const v = spawnSync("/bin/sh", ["-c", verifyCommand], {
          cwd: packet.worktree,
          encoding: "utf8",
          timeout: timeoutMs,
          maxBuffer: 16 * 1024 * 1024,
        });
        const output = [v.stdout, v.stderr].filter(Boolean).join("\n").trim();
        const timedOut = Boolean(v.error && v.error.code === "ETIMEDOUT");
        const status = !timedOut && v.status === 0 ? "passed" : "failed";
        const tail = output ? output.replace(/\s+/g, " ").trim().slice(-360) : (v.error ? String(v.error.message) : `exit ${v.status ?? "null"}`);
        verificationReceipt = {
          command: String(verifyCommand),
          status,
          result: `${timedOut ? "verify command timed out" : `exit ${v.status ?? "null"}`}${tail ? `；输出：${tail}` : ""}`,
        };
      }
      const effectivePacket = { ...packet, documents: packetEffectiveDocuments(packet, { sprint }) };
      const autofill = autofillObjectDocuments({ worktree: packet.worktree, packet: effectivePacket, sprint, commit, stage, verificationReceipt });
      if (autofill.filled.length || autofill.skipped.length || autofill.errors.length) packet.documentAutofill = autofill;
      if (!autofill.filled.length) return commit;
      const paths = autofill.filled.map((f) => f.path).filter(Boolean);
      const add = tryGitWithError(packet.worktree, ["add", "--", ...paths]);
      if (!add.ok) {
        autofill.errors.push({ id: "*", error: add.stderr || "git add autofilled docs failed" });
        return commit;
      }
      const amend = tryGitWithError(packet.worktree, ["-c", "user.name=Tide Sprint", "-c", "user.email=tide-sprint@local", "commit", "--amend", "--no-edit"]);
      if (!amend.ok) {
        autofill.errors.push({ id: "*", error: amend.stderr || "git commit --amend failed" });
        return commit;
      }
      const newSha = tryGit(packet.worktree, ["rev-parse", "HEAD"]);
      const changedFiles = (tryGit(packet.worktree, ["diff", "--name-only", `${sprint.baseSha}..HEAD`]) || "").split(/\r?\n/).filter(Boolean);
      return { ...commit, commitSha: newSha || commit.commitSha, changedFiles };
    };

    if (serialStages) {
      // Stage-breakpoint serial execution: one ACP turn per stage, commit and
      // evaluate that stage's gates before moving on. A blocking gate parks the
      // packet as verify_failed; after approval or rerun it resumes at the same
      // stage without losing earlier stage commits.
      let idx = initialStageIndex;
      packet.stageIndex = idx;
      packet.stageResults = Array.isArray(packet.stageResults) ? packet.stageResults.slice() : [];
      const finalizeSerialPacket = async () => {
        const finalEval = await evaluateGatesWithAutoJudge(gateCtx());
        packet.documentResults = finalEval.documentResults;
        packet.gateResults = mergeGateResults(packet.gateResults, finalEval.gateResults);
        if (!finalEval.ok) {
          packet.status = "verify_failed";
          packet.lastError = "method gate failed: " + finalEval.blocking.map((g) => `${g.id} (${g.detail})`).join("; ").slice(-800);
          const lastIdx = serialStages.length - 1;
          packet.stageIndex = lastIdx;
          if (packet.stageResults[lastIdx]) {
            packet.stageResults[lastIdx] = {
              ...packet.stageResults[lastIdx],
              status: "blocked",
              gateBlocking: finalEval.blocking.map((g) => g.id),
              detail: packet.lastError,
            };
          }
        } else if (packet.changedFiles?.length) {
          packet.status = "awaiting_integration";
          packet.lastError = null;
        } else {
          packet.status = "no_changes";
          packet.lastError = packet.lastError || "session finished without changing files";
        }
      };
      if (idx >= serialStages.length) {
        await finalizeSerialPacket();
        await notifyPacketEvent();
      } else {
        while (idx < serialStages.length) {
          const stage = serialStages[idx];
          const priorStage = packet.stageResults[idx];
          if (priorStage && priorStage.marker === "DONE" && priorStage.status !== "running") {
            packet.resultMarker = priorStage.marker;
            const preEval = await evaluateGatesWithAutoJudge({ ...gateCtx(), stage: stage.id });
            packet.documentResults = preEval.documentResults;
            packet.gateResults = mergeGateResults(packet.gateResults, preEval.gateResults);
            if (preEval.ok) {
              packet.stageResults[idx] = { ...priorStage, status: "passed", gateBlocking: [] };
              idx += 1;
              packet.stageIndex = idx;
              packet.resultMarker = priorStage.marker;
              refreshSprintStats(sprint);
              persist();
              continue;
            }
            // Still waiting on a manual/judge decision only: do not burn another
            // model turn for the same completed stage.
            if (preEval.blocking.length && preEval.blocking.every((g) => g.type !== "auto")) {
              packet.status = "verify_failed";
              packet.lastError = `method gate failed at stage ${stage.id}: ` + preEval.blocking.map((g) => `${g.id} (${g.detail})`).join("; ").slice(-800);
              packet.stageResults[idx] = { ...priorStage, status: "blocked", gateBlocking: preEval.blocking.map((g) => g.id), detail: packet.lastError };
              break;
            }
          }
          packet.status = "running";
          packet.lastError = null;
          const stageStartedAt = Date.now();
          const fullPrompt = buildPacketPrompt(packet, { sprint, stage });
          const priorSession = packet.sessionId || readSessionFile(packet.worktree);
          const firstPrompt = resumingInterrupted && priorSession && idx === initialStageIndex ? "继续" : fullPrompt;
          const outcome = await executeTurnFlow({ firstPrompt, fullPrompt });
          if (outcome.kind === "requeue") return requeueSystemic(outcome.errText);
          recordTurnUsage(packet, outcome, Date.now() - stageStartedAt);
          if (outcome.kind === "stop") {
            packet.status = outcome.status;
            packet.lastError = outcome.error;
            packet.stageResults[idx] = {
              ...(packet.stageResults[idx] ?? {}),
              stage: stage.id,
              title: stage.title,
              index: idx,
              status: "failed",
              detail: outcome.error,
              finishedAt: Date.now(),
            };
            break;
          }
          const parsed = outcome.parsed;
          packet.resultMarker = parsed.marker;
          packet.summary = parsed.summary;
          let commit = commitPacketWorktree({ sprint, packet });
          commit = commitWithDocAutofill({ commit, stage: stage.id });
          if (commit.ok && commit.changed) {
            packet.commitSha = commit.commitSha;
            packet.changedFiles = commit.changedFiles;
          }
          packet.conditions = resolvePacketConditions(packet);
          const stageEval = await evaluateGatesWithAutoJudge({ ...gateCtx(), stage: stage.id });
          packet.documentResults = stageEval.documentResults;
          packet.gateResults = mergeGateResults(packet.gateResults, stageEval.gateResults);
          const stageEntry = {
            stage: stage.id,
            title: stage.title,
            index: idx,
            marker: parsed.marker,
            summary: String(parsed.summary ?? "").slice(0, 300),
            startedAt: stageStartedAt,
            finishedAt: Date.now(),
            ...(packet.commitSha ? { commitSha: packet.commitSha } : {}),
          };
          if (!commit.ok) {
            packet.status = "failed";
            packet.lastError = "commit failed: " + commit.error;
            markFailureClassification(packet, packet.lastError);
            packet.stageResults[idx] = { ...stageEntry, status: "failed", detail: packet.lastError };
            break;
          }
          if (parsed.marker === "BLOCKED") {
            packet.status = "blocked";
            packet.lastError = `stage ${stage.id} reported BLOCKED`;
            packet.stageResults[idx] = { ...stageEntry, status: "blocked", detail: packet.lastError };
            break;
          }
          if (parsed.marker !== "DONE") {
            packet.status = "verify_failed";
            packet.lastError = `stage ${stage.id} missing SPRINT_RESULT: DONE`;
            packet.stageResults[idx] = { ...stageEntry, status: "failed", gateBlocking: ["result-marker"], detail: packet.lastError };
            break;
          }
          if (!stageEval.ok) {
            packet.status = "verify_failed";
            packet.lastError = `method gate failed at stage ${stage.id}: ` + stageEval.blocking.map((g) => `${g.id} (${g.detail})`).join("; ").slice(-800);
            packet.stageResults[idx] = { ...stageEntry, status: "blocked", gateBlocking: stageEval.blocking.map((g) => g.id), detail: packet.lastError };
            break;
          }
          packet.stageResults[idx] = { ...stageEntry, status: "passed", gateBlocking: [] };
          idx += 1;
          packet.stageIndex = idx;
          refreshSprintStats(sprint);
          persist();
          if (idx >= serialStages.length) {
            await finalizeSerialPacket();
            break;
          }
        }
        if (packet.status === "running") packet.status = "queued";
        await notifyPacketEvent();
      }
    } else {
      const fullPrompt = buildPacketPrompt(packet, { sprint });
      const priorSession = packet.sessionId || readSessionFile(packet.worktree);
      const firstPrompt = resumingInterrupted && priorSession ? "继续" : fullPrompt;
      const turnStartedAt = Date.now();
      const outcome = await executeTurnFlow({ firstPrompt, fullPrompt });
      if (outcome.kind === "requeue") return requeueSystemic(outcome.errText);
      recordTurnUsage(packet, outcome, Date.now() - turnStartedAt);
      if (outcome.kind === "stop") {
        packet.status = outcome.status;
        packet.lastError = outcome.error;
        packet.finishedAt = Date.now();
        refreshSprintStats(sprint);
        persist();
        return packet;
      }
      const parsed = outcome.parsed;
      packet.resultMarker = parsed.marker;
      packet.summary = parsed.summary;
      let commit = commitPacketWorktree({ sprint, packet });
      commit = commitWithDocAutofill({ commit });
      // Conditions derived from the actual diff (e.g. architecture_changed) must
      // be visible to the gate evaluator, so pin commit provenance first.
      if (commit.ok && commit.changed) {
        packet.commitSha = commit.commitSha;
        packet.changedFiles = commit.changedFiles;
      }
      packet.conditions = resolvePacketConditions(packet);
      const gateEval = await evaluateGatesWithAutoJudge(gateCtx());
      packet.documentResults = gateEval.documentResults;
      packet.gateResults = gateEval.gateResults;
      if (!commit.ok) {
        packet.status = "failed";
        packet.lastError = "commit failed: " + commit.error;
        markFailureClassification(packet, packet.lastError);
      } else if (commit.changed) {
        if (parsed.marker === "BLOCKED") {
          packet.status = "blocked";
        } else if (!gateEval.ok) {
          packet.status = "verify_failed";
          packet.lastError = "method gate failed: " + gateEval.blocking.map((g) => `${g.id} (${g.detail})`).join("; ").slice(-800);
        } else {
          packet.status = "awaiting_integration";
        }
      } else if (parsed.marker === "BLOCKED") {
        packet.status = "blocked";
      } else {
        packet.status = "no_changes";
        packet.lastError = packet.lastError || "session finished without changing files";
      }
      await notifyPacketEvent();
    }
  } catch (err) {
    packet.status = "failed";
    packet.lastError = String(err?.message ?? err);
    markFailureClassification(packet, packet.lastError);
  }
  packet.finishedAt = Date.now();
  const stagedIncomplete = isStagedIncompletePacket(packet, modeMethod);
  if (!stagedIncomplete && (packet.status === "blocked" || packet.status === "no_changes")) removePacketWorktree({ sprint, packet });
  refreshSprintStats(sprint);
  persist();
  return packet;
}

async function runRun({ flags, deps = {} }) {
  const env = deps.env ?? process.env;
  const sprint = loadRecordOrThrow(flags);
  const dir = flags.dir ? path.resolve(flags.dir) : null;
  const persist = () => saveSprintRecord(sprint, { dir: dir ?? (sprint._recordDir ?? null) });
  if (!sprint.worktreeRoot) sprint.worktreeRoot = path.join(dir ?? sprintStoreDir(env), sprint.sprintId);
  const modeExec = sprint.modeSnapshot?.execution ?? sprint.modePlugin?.execution ?? {};
  const runMethod = sprint.modeSnapshot?.method ?? sprint.modePlugin?.method ?? null;
  const capacityLimit = resolveSprintCapacityLimit(env);
  const capacity = intFlag(flags.capacity, "capacity", { min: 1, max: capacityLimit, fallback: Math.max(1, Math.min(capacityLimit, Number(sprint.capacity) || capacityLimit)) });
  const harnessRequested = String(flags.harness ?? modeExec.harness ?? "doubao-acp").trim();
  const harness = facetHarnessName(harnessRequested);
  const timeoutMs = intFlag(flags["timeout-ms"], "timeout-ms", { min: 1000, max: 7200000, fallback: modeExec.timeoutMs ?? 1800000 });
  const config = quotaContinueConfig(env);
  const integrationBranch = flags.branch ? String(flags.branch) : sprintIntegrationBranch(sprint.sprintId);
  const only = flags.only ? new Set(String(flags.only).split(",").map((s) => s.trim()).filter(Boolean)) : null;
  const retryStatuses = new Set(["queued", "interrupted", "blocked", "needs_attention", "no_changes", "failed"]);
  const defaultStatuses = new Set(["queued", "interrupted"]);
  // `--only` / `--force` also re-run integration-failed packets (`merge_conflict`,
  // `verify_failed`) in a fresh branch/worktree from the latest integration head;
  // default loop runs still never re-run them implicitly.
  const shouldRunPacket = (p) => {
    if (only && !only.has(p.id)) return false;
    if (p.status === "integrated" || p.status === "awaiting_integration") return false;
    if (INTEGRATION_ATTENTION_STATUSES.has(p.status)) return Boolean(only || flags.force);
    if (flags.force || only) return retryStatuses.has(p.status);
    return defaultStatuses.has(p.status);
  };
  const autoIntegrate = flags["no-auto-integrate"] ? false : (flags["auto-integrate"] !== undefined ? Boolean(flags["auto-integrate"]) : Boolean(modeExec.autoIntegrate));
  const autoLand = flags["no-auto-land"] ? false : (flags["auto-land"] !== undefined ? Boolean(flags["auto-land"]) : Boolean(modeExec.autoLand));
  const landRemote = String(flags["land-remote"] ?? modeExec.landRemote ?? "gitee");
  if (flags["dry-run"]) {
    const wouldRun = sprint.packets.filter(shouldRunPacket);
    return {
      ok: true,
      dryRun: true,
      sprintId: sprint.sprintId,
      mode: sprint.mode ?? null,
      harnessRequested,
      harness,
      capacity,
      autoIntegrate,
      autoLand,
      wouldRun: wouldRun.map((p) => ({ id: p.id, title: p.title, status: p.status, worktree: p.worktree || path.join(sprint.worktreeRoot, "workbenches", p.id) })),
    };
  }

  const releaseLock = acquireRunnerLock(sprint);
  let results = [];
  let lowDisk = false;
  let resetStale = 0;
  let storagePrune = null;
  let systemicPause = null;
  try {
    // A live lock guarantees no other runner owns this sprint; any `running`
    // packet left in the record is from a crashed/killed runner. Requeue it as
    // interrupted so it resumes in the same worktree + same ACP session.
    resetStale = resetStaleRunningPackets(sprint, persist);
    const a2aFlush = await flushA2APending({ sprint, env, fetchImpl: deps.fetch ?? null, persist });
    try {
      storagePrune = pruneDoubaoAcpLocalStorage({ env, sprintRoot: dir ?? sprint._recordDir ?? sprintStoreDir(env) });
    } catch (err) {
      storagePrune = { ok: false, error: String(err?.message ?? err) };
    }
    const packets = sprint.packets.filter(shouldRunPacket);
    if (!packets.length) {
      return { ok: true, sprintId: sprint.sprintId, ran: 0, skipped: true, reason: "no runnable packets", resetStale, a2aFlush, storagePrune, stats: summarizeSprintPackets(sprint.packets) };
    }
    // Worktrees are created lazily right before a slot launches, bounded by a
    // small concurrency window: this repo has 26k tracked files, so a single
    // `git worktree add` can take minutes under load; serializing all 18 slots
    // behind it starves dispatch while creating all 200 up front would waste
    // minutes and disk on packets that may never run. `git worktree add` is
    // asynchronous here so the event loop keeps handling running sessions and
    // finished packets while checkouts proceed.
    for (const packet of packets) packet.worktree = packet.worktree || path.join(sprint.worktreeRoot, "workbenches", packet.id);
    const queue = packets.slice();
    const configuredWorktreeConcurrency = Number(env.FACET_SPRINT_WORKTREE_CONCURRENCY ?? Math.min(capacity, 6));
    const worktreeConcurrency = Number.isInteger(configuredWorktreeConcurrency) && configuredWorktreeConcurrency >= 1
      ? Math.min(capacity, configuredWorktreeConcurrency)
      : Math.min(capacity, 6);
    let worktreeSlots = worktreeConcurrency;
    const worktreeWaiters = [];
    const acquireWorktreeSlot = () => {
      if (worktreeSlots > 0) {
        worktreeSlots -= 1;
        return Promise.resolve();
      }
      return new Promise((resolve) => worktreeWaiters.push(resolve));
    };
    const releaseWorktreeSlot = () => {
      const next = worktreeWaiters.shift();
      if (next) next();
      else worktreeSlots += 1;
    };
    const ensureWorktreeAsyncImpl = deps.ensureWorktreeAsync ?? ensureWorktreeAsync;
    const ensurePacketWorktree = async (packet) => {
      if (isInsideWorktree(packet.worktree)) return;
      await acquireWorktreeSlot();
      try {
        if (isInsideWorktree(packet.worktree)) return;
        const free = diskFreeMb(fs.existsSync(sprint.worktreeRoot) ? sprint.worktreeRoot : sprint.repoRoot);
        const need = minFreeMb(env);
        if (free !== null && free < need) {
          throw Object.assign(new Error(`free disk ${free}MB < ${need}MB before creating worktree for ${packet.id}`), { code: "SPRINT_DISK_LOW", freeMb: free, needMb: need });
        }
        // Start from the latest integrated head when one exists: new packets
        // see earlier packets' changes and are far less likely to conflict.
        const integrationHead = tryGit(sprint.repoRoot, ["rev-parse", "--verify", `refs/heads/${integrationBranch}`]);
        await ensureWorktreeAsyncImpl({ repo: sprint.repoRoot, baseRef: integrationHead || sprint.baseSha, worktree: packet.worktree, label: packet.id });
      } finally {
        releaseWorktreeSlot();
      }
    };
    const facetScript = deps.facetScript || null;
    const centralVerify = resolveCentralVerify({ modeExecution: modeExec, flags, sprintIntegration: sprint.integration });
    const verifyCommand = centralVerify ? null : (flags["verify-command"] ?? sprint.integration?.verifyCommand ?? null);
    const integrationTimeoutMs = intFlag(flags["integration-timeout-ms"], "integration-timeout-ms", { min: 1000, max: 3600000, fallback: 900000 });
    let integrationWt = null;
    let integrationChain = Promise.resolve();
    const worktreeCleanupTimeoutMs = Math.max(100, Number(env.FACET_SPRINT_WORKTREE_CLEANUP_TIMEOUT_MS ?? 300000) || 300000);
    const configuredCleanupConcurrency = Number(env.FACET_SPRINT_WORKTREE_CLEANUP_CONCURRENCY ?? 4);
    const cleanupLimit = Math.max(1, resolveSlotTarget(env));
    const cleanupConcurrency = Number.isInteger(configuredCleanupConcurrency) && configuredCleanupConcurrency >= 1
      ? Math.min(cleanupLimit, configuredCleanupConcurrency)
      : Math.min(cleanupLimit, 4);
    let cleanupSlots = cleanupConcurrency;
    const cleanupWaiters = [];
    const acquireCleanupSlot = () => {
      if (cleanupSlots > 0) {
        cleanupSlots -= 1;
        return Promise.resolve();
      }
      return new Promise((resolve) => cleanupWaiters.push(resolve));
    };
    const releaseCleanupSlot = () => {
      const next = cleanupWaiters.shift();
      if (next) next();
      else cleanupSlots += 1;
    };
    const cleanupTasks = new Set();
    const cleanupInFlight = new Map();
    const trackCleanupTask = (promise, wt) => {
      const tracked = promise.finally(() => {
        cleanupTasks.delete(tracked);
        if (wt && cleanupInFlight.get(wt) === tracked) cleanupInFlight.delete(wt);
      });
      tracked.catch(() => {});
      cleanupTasks.add(tracked);
      if (wt) cleanupInFlight.set(wt, tracked);
      return tracked;
    };
    const waitCleanupIdle = async () => {
      while (cleanupTasks.size > 0) await Promise.allSettled([...cleanupTasks]);
    };
    const cleanupStats = { pending: 0, scheduled: 0, started: 0, completed: 0, failed: 0, timedOut: 0, lastStartedAt: null, lastFinishedAt: null };
    const syncCleanupState = () => {
      sprint.cleanup = { ...cleanupStats, updatedAt: Date.now() };
    };
    const removeWorktree = deps.removeWorktree ?? ((wt, { repo, signal }) => new Promise((resolve) => {
      const child = spawn("git", ["-C", repo, "worktree", "remove", "--force", wt], { stdio: "ignore" });
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      const abort = () => {
        try { child.kill("SIGKILL"); } catch { /* ignore */ }
        finish({ ok: false, timedOut: true });
      };
      if (signal?.aborted) { abort(); return; }
      signal?.addEventListener("abort", abort, { once: true });
      child.on("error", () => finish({ ok: false, timedOut: false }));
      child.on("close", (code) => finish({ ok: code === 0, timedOut: false }));
    }));
    const cleanupWorktree = (wt) => new Promise((resolve) => {
      const controller = new AbortController();
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => {
        controller.abort();
        finish({ ok: false, timedOut: true });
      }, worktreeCleanupTimeoutMs);
      Promise.resolve()
        .then(() => removeWorktree(wt, { repo: sprint.repoRoot, timeoutMs: worktreeCleanupTimeoutMs, signal: controller.signal }))
        .then((result) => finish(result === true ? { ok: true, timedOut: false } : { ok: Boolean(result?.ok), timedOut: Boolean(result?.timedOut) }))
        .catch(() => finish({ ok: false, timedOut: false }));
    });
    const finishCleanupStats = (packet, result) => {
      cleanupStats.pending = Math.max(0, cleanupStats.pending - 1);
      cleanupStats.lastFinishedAt = Date.now();
      if (result?.ok) {
        cleanupStats.completed += 1;
        packet.worktreeRemovedAt = Date.now();
        packet.worktreeCleanupPending = false;
        delete packet.worktreeCleanupTimedOutAt;
        delete packet.worktreeCleanupLastError;
      } else if (result?.timedOut) {
        cleanupStats.timedOut += 1;
        packet.worktreeCleanupTimedOutAt = Date.now();
        packet.worktreeCleanupPending = true;
      } else {
        cleanupStats.failed += 1;
        packet.worktreeCleanupPending = true;
      }
      syncCleanupState();
      persist();
    };
    const finishOrphanCleanupStats = (result) => {
      cleanupStats.pending = Math.max(0, cleanupStats.pending - 1);
      cleanupStats.lastFinishedAt = Date.now();
      if (result?.ok) cleanupStats.completed += 1;
      else if (result?.timedOut) cleanupStats.timedOut += 1;
      else cleanupStats.failed += 1;
      syncCleanupState();
      persist();
    };
    const scheduleWorktreeCleanup = (packet) => {
      if (!packet?.worktreeCleanupPending) return Promise.resolve();
      packet.worktreeCleanupPending = false;
      const wt = packet.worktree;
      if (!wt || !sprint.worktreeRoot) return Promise.resolve();
      const root = path.resolve(sprint.worktreeRoot);
      if (!path.resolve(wt).startsWith(path.join(root, "workbenches") + path.sep)) return Promise.resolve();
      if (cleanupInFlight.has(wt)) return cleanupInFlight.get(wt);
      cleanupStats.pending += 1;
      cleanupStats.scheduled += 1;
      syncCleanupState();
      const task = (async () => {
        await acquireCleanupSlot();
        try {
          if (!fs.existsSync(wt)) {
            finishCleanupStats(packet, { ok: true });
            return;
          }
          cleanupStats.started += 1;
          cleanupStats.lastStartedAt = Date.now();
          const result = await cleanupWorktree(wt);
          if (!result.ok && !result.timedOut) {
            try { await fs.promises.rm(wt, { recursive: true, force: true, maxRetries: 0 }); } catch { /* ignore */ }
            tryGit(sprint.repoRoot, ["worktree", "prune"], { timeout: 30000 });
          }
          if (result.ok || !fs.existsSync(wt)) finishCleanupStats(packet, { ok: true });
          else finishCleanupStats(packet, result);
        } catch {
          finishCleanupStats(packet, { ok: false, timedOut: false });
        } finally {
          releaseCleanupSlot();
        }
      })();
      return trackCleanupTask(task, wt);
    };
    let manualRequeued = 0;
    for (const packet of packets) {
      if (!INTEGRATION_ATTENTION_STATUSES.has(packet.status)) continue;
      if (requeueStagedIncompletePacket({ sprint, packet, method: runMethod })) {
        manualRequeued += 1;
        continue;
      }
      if (requeueIntegrationFailedPacket({ sprint, packet, scheduleCleanup: scheduleWorktreeCleanup })) manualRequeued += 1;
    }
    if (manualRequeued > 0) persist();
    const sleepFn = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    const reclaimableStatuses = new Set(["integrated", "blocked", "no_changes", "merge_conflict", "verify_failed"]);
    const activeWorktreeKeepSet = () => {
      const keep = new Set([
        path.resolve(path.join(sprint.worktreeRoot, "workbenches", "integration")),
        path.resolve(path.join(sprint.worktreeRoot, "workbenches", "landing")),
      ]);
      const preserveIds = new Set(packets.map((p) => p.id));
      for (const p of sprint.packets) {
        if (!p.worktree) continue;
if (preserveIds.has(p.id) || isStagedIncompletePacket(p, runMethod)) { keep.add(path.resolve(p.worktree)); continue; }
        if (reclaimableStatuses.has(p.status)) continue;
        if (p.status === "failed") {
          // A failed session may still hold uncommitted work (e.g. ACP error
          // mid-turn). Keep its worktree until it is clean or explicitly cleaned.
          if (fs.existsSync(p.worktree) && dirtyEntries(p.worktree).length > 0) keep.add(path.resolve(p.worktree));
          continue;
        }
        keep.add(path.resolve(p.worktree));
      }
      return keep;
    };
    // Self-healing disk guard: reclaim terminal/orphan worktrees and stale git
    // worktree registrations without blocking dispatch while disk is healthy.
    // Each delete is bounded; a slow worktree is left for the next reclaim pass.
    const reclaimDiskNow = () => {
      const preserveIds = new Set(packets.map((p) => p.id));
      let scheduled = 0;
      for (const p of sprint.packets) {
        if (preserveIds.has(p.id)) continue;
        if (!p.worktree || !fs.existsSync(p.worktree)) continue;
        if (isStagedIncompletePacket(p, runMethod)) continue;
        if (reclaimableStatuses.has(p.status)) {
          p.worktreeCleanupPending = true;
          scheduleWorktreeCleanup(p);
          scheduled += 1;
        } else if (p.status === "failed") {
          let dirty = 1;
          try { dirty = dirtyEntries(p.worktree).length; } catch { /* keep */ }
          if (dirty === 0) {
            p.worktreeCleanupPending = true;
            scheduleWorktreeCleanup(p);
            scheduled += 1;
          }
        }
      }
      const wbRoot = path.join(sprint.worktreeRoot, "workbenches");
      if (fs.existsSync(wbRoot)) {
        const keep = activeWorktreeKeepSet();
        for (const name of fs.readdirSync(wbRoot)) {
          const full = path.resolve(path.join(wbRoot, name));
          if (keep.has(full) || cleanupInFlight.has(full)) continue;
          cleanupStats.pending += 1;
          cleanupStats.scheduled += 1;
          const task = (async () => {
            let result = { ok: false, timedOut: false };
            try {
              await acquireCleanupSlot();
              try {
                if (!fs.existsSync(full)) {
                  result = { ok: true };
                  return;
                }
                cleanupStats.started += 1;
                cleanupStats.lastStartedAt = Date.now();
                result = await cleanupWorktree(full);
                if (!result.ok && !result.timedOut) {
                  try { await fs.promises.rm(full, { recursive: true, force: true, maxRetries: 0 }); } catch { /* ignore */ }
                  tryGit(sprint.repoRoot, ["worktree", "prune"], { timeout: 30000 });
                }
                if (result.ok || !fs.existsSync(full)) result = { ok: true };
              } finally {
                releaseCleanupSlot();
              }
            } catch { /* ignore */ } finally {
              finishOrphanCleanupStats(result);
            }
          })();
          trackCleanupTask(task, full);
        }
      }
      syncCleanupState();
      persist();
      const done = waitCleanupIdle().then(() => {
        tryGit(sprint.repoRoot, ["worktree", "prune"], { timeout: 30000 });
      });
      return { done, scheduled };
    };
    const diskWaitMaxMs = Math.max(0, Number(env.FACET_SPRINT_DISK_WAIT_MS ?? 3600000) || 0);
    const diskPollMs = Math.max(100, Number(env.FACET_SPRINT_DISK_POLL_MS ?? 5000) || 5000);
    const hasActiveRunners = () => sprint.packets.some((p) => p.status === "running");
    let diskRecovery = null;
    const recoverDiskCapacity = () => {
      if (diskRecovery) return diskRecovery;
      diskRecovery = (async () => {
        const started = Date.now();
        const cleanup = reclaimDiskNow();
        let cleanupSettled = false;
        cleanup.done.then(() => { cleanupSettled = true; }, () => { cleanupSettled = true; });
        for (;;) {
          const free = diskFreeMb(fs.existsSync(sprint.worktreeRoot) ? sprint.worktreeRoot : sprint.repoRoot);
          if (free === null || free >= minFreeMb(env)) return { ok: true, freeMb: free };
          // While cleanup is still running, poll disk instead of awaiting one
          // slow delete; space may become sufficient before the whole queue drains.
          if (!hasActiveRunners() && cleanupSettled) return { ok: false, freeMb: free };
          if (diskWaitMaxMs <= 0 || Date.now() - started >= diskWaitMaxMs) return { ok: false, freeMb: free };
          const remaining = diskWaitMaxMs > 0 ? Math.max(1000, diskWaitMaxMs - (Date.now() - started)) : diskPollMs;
          await sleepFn(Math.min(diskPollMs, remaining));
        }
      })().finally(() => { diskRecovery = null; });
      return diskRecovery;
    };
    const summarizeDone = (packet, extra = {}) => ({
      id: packet.id,
      status: packet.status,
      sessionId: packet.sessionId,
      branch: packet.branch,
      commitSha: packet.commitSha,
      changedFiles: packet.changedFiles?.length ?? 0,
      error: packet.lastError ?? null,
      ...extra,
    });
    if (autoIntegrate && !only && !flags.force) {
      const retryConflicts = [];
      for (const p of sprint.packets) {
        if (p.status !== "merge_conflict") continue;
        if (requeueMergeConflictPacket({ sprint, packet: p, env, persist, scheduleCleanup: scheduleWorktreeCleanup })) {
          retryConflicts.push(p);
        }
      }
      if (retryConflicts.length) {
        queue.unshift(...retryConflicts);
        persist();
      }
    }
    // Start a cleanup pass on every run, but only wait for it when disk is
    // actually below the threshold. Healthy-disk runs dispatch immediately;
    // cleanup proceeds in the background and is bounded per worktree.
    const startupCleanup = reclaimDiskNow();
    const freeAtStart = diskFreeMb(fs.existsSync(sprint.worktreeRoot) ? sprint.worktreeRoot : sprint.repoRoot);
    if (freeAtStart !== null && freeAtStart < minFreeMb(env)) await startupCleanup.done;
    syncCleanupState();
    persist();
    const landIntegrationImpl = deps.landIntegration ?? landIntegration;
    let landPending = false;
    let landChain = Promise.resolve();
    const recordLandError = (err) => {
      sprint.integration = {
        ...(sprint.integration ?? {}),
        lastLandError: String(err?.message ?? err).slice(-700),
        lastLandAttemptAt: Date.now(),
      };
      persist();
    };
    // Auto-land runs off the integration/worker critical path: landing creates
    // a fresh worktree from remote main, which is slow; blocking workers here
    // starves dispatch and freezes session event handling. Requests coalesce
    // while one landing is in flight; a newer integration sets landPending so
    // one more landing follows.
    let centralLandFailed = false;
    let centralLandInFlight = false;
    const requestAutoLand = () => {
      if (!autoLand) return Promise.resolve();
      landPending = true;
      landChain = landChain.then(async () => {
        if (!landPending) return;
        landPending = false;
        if (lowDisk || systemicPause) return;
        if (centralVerify) {
          // A failed batch blocks further auto-landing in this run (new work
          // or manual `sprint land` retries); never run two central CIs at once.
          if (centralLandFailed || centralLandInFlight) return;
          if (!hasUnlandedIntegratedPackets(sprint)) return;
          centralLandInFlight = true;
        }
        try {
          await landIntegrationImpl({ sprint, persist, remote: landRemote, push: true, verifyCommand: null, centralVerify, timeoutMs: integrationTimeoutMs, env });
          if (centralVerify) centralLandFailed = false;
        } catch (err) {
          if (centralVerify) centralLandFailed = true;
          recordLandError(err);
        } finally {
          if (centralVerify) centralLandInFlight = false;
        }
      }).catch((err) => {
        if (centralVerify) {
          centralLandFailed = true;
          centralLandInFlight = false;
        }
        recordLandError(err);
      });
      return landChain;
    };
    const flushAutoLand = async () => {
      if (landPending) await requestAutoLand();
      await landChain;
    };
    const autoIntegratePacket = (packet) => {
      integrationChain = integrationChain.then(async () => {
        try {
          if (!integrationWt) integrationWt = await prepareIntegrationWorktreeAsync({ sprint, integrationBranch });
          integrateTargetPackets({
            sprint,
            targets: [packet],
            persist,
            integrationWt,
            integrationBranch,
            verifyCommand,
            timeoutMs: integrationTimeoutMs,
            centralVerify,
          });
          if (autoIntegrate && packet.status === "merge_conflict") {
            if (requeueMergeConflictPacket({ sprint, packet, env, persist, scheduleCleanup: scheduleWorktreeCleanup })) {
              queue.unshift(packet);
              refreshSprintStats(sprint);
              persist();
              return;
            }
          }
          scheduleWorktreeCleanup(packet);
          if (packet.status === "integrated") {
            await notifyPacketA2A({
              sprint,
              packet,
              event: "packet_integrated",
              env,
              fetchImpl: deps.fetch ?? null,
              persist,
            });
          }
          if (autoLand && packet.status === "integrated") {
            if (centralVerify) {
              // After a red central batch, do not hammer CI again inside this
              // run; new integrations in a later run (or manual `sprint land`)
              // retry with the updated batch.
              if (!centralLandFailed && countUnlandedIntegratedPackets(sprint) >= centralVerify.batchSize) void requestAutoLand();
            } else {
              void requestAutoLand();
            }
          }
        } catch (err) {
          packet.status = "verify_failed";
          packet.lastError = "auto-integrate failed: " + String(err?.message ?? err).slice(-800);
        }
        refreshSprintStats(sprint);
        persist();
      });
      return integrationChain;
    };
    const systemicThreshold = Math.max(1, Number(env.FACET_SPRINT_SYSTEMIC_FAILURE_THRESHOLD ?? 3) || 3);
    const systemicWindowMs = Math.max(1000, Number(env.FACET_SPRINT_SYSTEMIC_FAILURE_WINDOW_MS ?? 180000) || 180000);
    const systemicFailures = [];
    const useGlobalSlotPool = Boolean(sprint.workstreamId || sprint.globalSlotPool || env.TIDE_GLOBAL_SLOT_POOL === "1");
    const globalSlotLimit = Math.max(1, Math.floor(Number(env.TIDE_SLOT_TARGET || sprint.slotPoolLimit || resolveSlotTarget(env)) || resolveSlotTarget(env)));
    const worker = async () => {
      for (;;) {
        if (lowDisk || systemicPause) return;
        const packet = queue.shift();
        if (!packet) return;
        let worktreeReady = true;
        for (;;) {
          try {
            await ensurePacketWorktree(packet);
            break;
          } catch (err) {
            if (err?.code === "SPRINT_DISK_LOW") {
              const recovered = await recoverDiskCapacity();
              if (recovered.ok) continue;
              lowDisk = true;
              queue.unshift(packet);
              return;
            }
            worktreeReady = false;
            packet.status = "failed";
            packet.lastError = String(err?.message ?? err);
            markFailureClassification(packet, packet.lastError);
            packet.finishedAt = Date.now();
            refreshSprintStats(sprint);
            persist();
            results.push(summarizeDone(packet));
            break;
          }
        }
        if (!worktreeReady) continue;
        let globalSlotLease = null;
        if (useGlobalSlotPool) {
          globalSlotLease = await acquireGlobalSlot({
            dispatchDir: resolveSlotDispatchDir(env),
            limit: globalSlotLimit,
            owner: { runId: sprint.sprintId, workstreamId: sprint.workstreamId ?? null, packetId: packet.id },
            timeoutMs: Math.max(0, Number(env.TIDE_GLOBAL_SLOT_WAIT_MS ?? 2 * 60 * 60 * 1000) || 0),
            pollMs: Math.max(100, Number(env.TIDE_GLOBAL_SLOT_POLL_MS || 500) || 500),
          });
          if (!globalSlotLease) {
            packet.status = "queued";
            queue.unshift(packet);
            persist();
            return;
          }
        }
        let done;
        try {
          done = await runOnePacket({ sprint, packet, harness, timeoutMs, config, deps, persist, facetScript, isCircuitOpen: () => Boolean(systemicPause), verifyCommand });
        } finally {
          if (globalSlotLease) globalSlotLease.release();
        }
        if (done.status === "queued" && isSystemicAcpError(done.lastError)) {
          const now = Date.now();
          systemicFailures.push(now);
          while (systemicFailures.length && systemicFailures[0] < now - systemicWindowMs) systemicFailures.shift();
          if (!systemicPause && systemicFailures.length >= systemicThreshold) {
            systemicPause = {
              reason: "systemic_acp_failure",
              count: systemicFailures.length,
              windowMs: systemicWindowMs,
              sample: String(done.lastError).slice(-300),
              at: now,
            };
            try {
              storagePrune = pruneDoubaoAcpLocalStorage({ env, sprintRoot: dir ?? sprint._recordDir ?? sprintStoreDir(env) });
            } catch (err) {
              storagePrune = { ok: false, error: String(err?.message ?? err) };
            }
            refreshSprintStats(sprint);
            persist();
          }
          results.push(summarizeDone(done));
          if (systemicPause) return;
          continue;
        }
        if (autoIntegrate && done.status === "awaiting_integration") {
          await autoIntegratePacket(done);
          results.push(summarizeDone(done, { integration: done.status }));
          continue;
        }
        results.push(summarizeDone(done));
      }
    };
    sprint.status = "running";
    refreshSprintStats(sprint);
    persist();
    await Promise.all(Array.from({ length: Math.min(capacity, queue.length) }, () => worker()));
    if (autoIntegrate && integrationChain) await integrationChain;
    if (autoIntegrate) await waitCleanupIdle();
    if (autoLand && autoIntegrate) {
      if (centralVerify) {
        if (!centralLandFailed && !lowDisk && !systemicPause && hasUnlandedIntegratedPackets(sprint)) await requestAutoLand();
        await flushAutoLand();
      } else {
        await flushAutoLand();
        if (!lowDisk && !systemicPause && hasUnlandedIntegratedPackets(sprint)) {
          try {
            await landIntegrationImpl({ sprint, persist, remote: landRemote, push: true, verifyCommand: null, timeoutMs: integrationTimeoutMs });
          } catch (err) {
            recordLandError(err);
          }
        }
      }
    }
    refreshSprintStats(sprint);
    const by = sprint.stats.byStatus;
    if (lowDisk) sprint.status = "paused_low_disk";
    else if (systemicPause) sprint.status = "paused_systemic_acp";
    else if (by.awaiting_integration) sprint.status = "awaiting_integration";
    else if (by.queued || by.running || by.interrupted || by.failed || by.blocked || by.no_changes || by.merge_conflict || by.verify_failed) sprint.status = "partially_integrated";
    else if (sprint.integration?.lastLandError && hasUnlandedIntegratedPackets(sprint)) sprint.status = "partially_integrated";
    else sprint.status = "integrated";
    syncCleanupState();
    persist();
    return {
      ok: true,
      sprintId: sprint.sprintId,
      name: resolveSprintName(sprint).name,
      nameSource: resolveSprintName(sprint).source,
      mode: sprint.mode ?? null,
      capacity,
      harnessRequested,
      harness,
      ran: results.length,
      resetStale,
      lowDisk,
      systemicPause,
      a2aFlush,
      storagePrune,
      cleanup: { ...cleanupStats },
      freeDiskMb: diskFreeMb(sprint.repoRoot),
      stats: sprint.stats,
      integration: sprint.integration ?? null,
      ...(centralVerify ? { centralVerify: { command: centralVerify.command, timeoutMs: centralVerify.timeoutMs, batchSize: centralVerify.batchSize }, landFailedThisRun: centralLandFailed } : {}),
      results,
    };
  } finally {
    releaseLock();
  }
}

function runStatus({ flags }) {
  const record = loadRecordOrThrow(flags);
  const resolvedName = resolveSprintName(record);
  return {
    ok: true,
    sprintId: record.sprintId,
    name: resolvedName.name,
    nameSource: resolvedName.source,
    status: record.status,
    mode: record.mode ?? null,
    modePlugin: modeSummaryOfRecord(record),
    stats: summarizeSprintPackets(record.packets),
    integration: record.integration ?? null,
    packets: packetRows(record.packets),
  };
}

function runRecover({ flags }) {
  const sprint = loadRecordOrThrow(flags);
  const dir = flags.dir ? path.resolve(flags.dir) : null;
  const persist = () => saveSprintRecord(sprint, { dir: dir ?? null });
  if (!sprint.worktreeRoot) sprint.worktreeRoot = path.join(dir ?? sprintStoreDir(process.env), sprint.sprintId);
  const recovered = [];
  for (const packet of sprint.packets) {
    if (packet.status === "running") continue;
    if (!["failed", "no_changes", "interrupted", "blocked"].includes(packet.status)) continue;
    if (!packet.worktree || !isInsideWorktree(packet.worktree)) continue;
    const commit = commitPacketWorktree({ sprint, packet });
    if (!commit.ok) {
      packet.status = "failed";
      packet.lastError = "recover commit failed: " + commit.error;
      markFailureClassification(packet, packet.lastError);
      continue;
    }
    if (!commit.changed) {
      if (packet.resultMarker === "BLOCKED") {
        packet.status = "blocked";
        if (String(packet.lastError ?? "").startsWith("commit failed")) packet.lastError = null;
      }
      continue;
    }
    packet.commitSha = commit.commitSha;
    packet.changedFiles = commit.changedFiles;
    packet.status = packet.resultMarker === "BLOCKED" ? "blocked" : "awaiting_integration";
    packet.lastError = null;
    packet.failureKind = null;
    packet.failureRetryable = null;
    recovered.push({ id: packet.id, status: packet.status, commitSha: packet.commitSha, changedFiles: packet.changedFiles.length });
  }
  refreshSprintStats(sprint);
  const open = sprint.packets.filter((p) => ["queued", "running", "interrupted", "failed", "blocked", "no_changes", "awaiting_integration"].includes(p.status));
  sprint.status = open.some((p) => p.status === "awaiting_integration") ? "awaiting_integration" : (open.length ? "planned" : "integrated");
  persist();
  return { ok: true, sprintId: sprint.sprintId, recovered, stats: sprint.stats };
}

function prepareIntegrationWorktree({ sprint, integrationBranch }) {
  const integrationWt = path.join(sprint.worktreeRoot, "workbenches", "integration");
  const existingBranchSha = tryGit(sprint.repoRoot, ["rev-parse", "--verify", `refs/heads/${integrationBranch}`]);
  if (!isInsideWorktree(integrationWt)) {
    ensureWorktree({ repo: sprint.repoRoot, baseRef: existingBranchSha || sprint.baseSha, worktree: integrationWt, label: "integration" });
  }
  const current = tryGit(integrationWt, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (!current || current === "HEAD") {
    const co = tryGitWithError(integrationWt, ["checkout", "-q", "-B", integrationBranch]);
    if (!co.ok) throw Object.assign(new Error("cannot checkout integration branch: " + co.stderr), { code: "SPRINT_INTEGRATE_FAILED" });
  }
  return integrationWt;
}

async function prepareIntegrationWorktreeAsync({ sprint, integrationBranch }) {
  const integrationWt = path.join(sprint.worktreeRoot, "workbenches", "integration");
  const existingBranchSha = await tryGitAsync(sprint.repoRoot, ["rev-parse", "--verify", `refs/heads/${integrationBranch}`]);
  if (!(await isInsideWorktreeAsync(integrationWt))) {
    await ensureWorktreeAsync({ repo: sprint.repoRoot, baseRef: existingBranchSha || sprint.baseSha, worktree: integrationWt, label: "integration" });
  }
  const current = await tryGitAsync(integrationWt, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (!current || current === "HEAD") {
    const co = await gitAsync(integrationWt, ["checkout", "-q", "-B", integrationBranch], { timeout: 60000 });
    if (!co.ok) throw Object.assign(new Error("cannot checkout integration branch: " + (co.stderr || co.stdout || co.error || "timeout")), { code: "SPRINT_INTEGRATE_FAILED" });
  }
  return integrationWt;
}

function requeueMergeConflictPacket({ sprint, packet, env, persist, scheduleCleanup = null }) {
  const maxRetries = Math.max(0, Number(env.FACET_SPRINT_CONFLICT_RETRIES ?? 1) || 0);
  const used = Number(packet.conflictRetries ?? 0);
  if (used >= maxRetries || !packet.branch) return false;
  const oldWorktree = packet.worktree;
  const baseBranch = packet.baseBranch || packet.branch;
  const next = used + 1;
  packet.conflictHistory = [
    ...(packet.conflictHistory ?? []),
    { branch: packet.branch, commitSha: packet.commitSha ?? null, error: packet.lastError ?? null, at: Date.now() },
  ];
  packet.baseBranch = baseBranch;
  packet.conflictRetries = next;
  packet.branch = `${baseBranch}-c${next}`;
  packet.worktree = path.join(sprint.worktreeRoot, "workbenches", `${packet.id}-c${next}`);
  packet.worktreeCleanupPending = false;
  packet.worktreeRemovedAt = null;
  packet.commitSha = null;
  packet.changedFiles = null;
  packet.sessionId = null;
  packet.resultMarker = null;
  packet.summary = null;
  packet.lastError = null;
  packet.finishedAt = null;
  packet.status = "queued";
  if (oldWorktree) {
    if (scheduleCleanup) scheduleCleanup({ worktree: oldWorktree, worktreeCleanupPending: true });
    else removePacketWorktree({ sprint, packet: { worktree: oldWorktree } });
  }
  refreshSprintStats(sprint);
  persist();
  return true;
}

function requeueIntegrationFailedPacket({ sprint, packet, scheduleCleanup = null }) {
  if (!INTEGRATION_ATTENTION_STATUSES.has(packet.status)) return false;
  const oldWorktree = packet.worktree;
  const baseBranch = packet.baseBranch || packet.branch || `sprint/${sprint.sprintId}/${packet.id}`;
  const next = Number(packet.manualRetries ?? 0) + 1;
  packet.retryHistory = [
    ...(packet.retryHistory ?? []),
    {
      branch: packet.branch ?? null,
      commitSha: packet.commitSha ?? null,
      status: packet.status,
      error: packet.lastError ?? null,
      at: Date.now(),
    },
  ];
  packet.baseBranch = baseBranch;
  packet.manualRetries = next;
  packet.branch = `${baseBranch}-r${next}`;
  packet.worktree = path.join(sprint.worktreeRoot, "workbenches", `${packet.id}-r${next}`);
  packet.worktreeCleanupPending = false;
  packet.worktreeRemovedAt = null;
  packet.conflictRetries = 0;
  packet.commitSha = null;
  packet.changedFiles = null;
  packet.sessionId = null;
  packet.resultMarker = null;
  packet.summary = null;
  packet.lastError = null;
  packet.finishedAt = null;
  packet.integratedAt = null;
  packet.landedAt = null;
  packet.landedSha = null;
  packet.status = "queued";
  packet.manualRetriedAt = Date.now();
  if (oldWorktree) {
    if (scheduleCleanup) scheduleCleanup({ worktree: oldWorktree, worktreeCleanupPending: true });
    else removePacketWorktree({ sprint, packet: { worktree: oldWorktree } });
  }
  refreshSprintStats(sprint);
  return true;
}

function requeueStagedIncompletePacket({ sprint, packet, method }) {
  if (!isStagedIncompletePacket(packet, method)) return false;
  packet.retryHistory = [
    ...(Array.isArray(packet.retryHistory) ? packet.retryHistory : []),
    {
      branch: packet.branch ?? null,
      commitSha: packet.commitSha ?? null,
      status: packet.status,
      error: packet.lastError ?? null,
      at: Date.now(),
    },
  ];
  packet.manualRetries = Number(packet.manualRetries ?? 0) + 1;
  packet.status = "queued";
  packet.lastError = null;
  packet.finishedAt = null;
  packet.manualRetriedAt = Date.now();
  refreshSprintStats(sprint);
  return true;
}

function integrateTargetPackets({ sprint, targets, persist, integrationWt, integrationBranch, verifyCommand, timeoutMs, centralVerify = null }) {
  const results = [];
  const method = sprint.modeSnapshot?.method ?? sprint.modePlugin?.method ?? null;
  const centralPending = Boolean(centralVerify);
  for (const packet of targets) {
    const preMerge = tryGit(integrationWt, ["rev-parse", "HEAD"]);
    const already = gitIsAncestor(integrationWt, packet.branch, "HEAD");
    if (already) {
      packet.status = "integrated";
      packet.lastError = null;
      packet.integratedAt = packet.integratedAt || Date.now();
      packet.worktreeCleanupPending = true;
      if (centralPending) {
        applyIntegrationGateResults({ method, packet, status: "pending", detail: "already merged into integration branch; awaiting central batch verification" });
      } else {
        applyIntegrationGateResults({ method, packet, passed: true, detail: "already merged" });
      }
      results.push({ id: packet.id, status: packet.status, note: "already merged" });
      persist();
      continue;
    }
    const merge = tryGitWithError(integrationWt, ["merge", "--no-ff", "--no-edit", packet.branch]);
    if (!merge.ok) {
      tryGit(integrationWt, ["merge", "--abort"]);
      packet.status = "merge_conflict";
      packet.lastError = String(merge.stderr || merge.stdout || "merge failed").slice(-800);
      applyIntegrationGateResults({ method, packet, passed: false, detail: "merge conflict: " + packet.lastError.slice(0, 300) });
      results.push({ id: packet.id, status: packet.status, error: packet.lastError });
      persist();
      continue;
    }
    let failure = null;
    const whitespace = tryGitWithError(integrationWt, ["diff", "--check", `${preMerge}..HEAD`]);
    if (!whitespace.ok) failure = "git diff --check failed: " + String(whitespace.stderr || whitespace.stdout).slice(-500);
    // In central-verify mode the configured verifier runs ONCE on the landing
    // tree after the whole batch is merged; never run per-packet verification.
    if (!failure && !centralPending && verifyCommand) {
      const v = spawnSync("/bin/sh", ["-c", verifyCommand], { cwd: integrationWt, encoding: "utf8", timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 });
      if (v.status !== 0) {
        failure = `verify command failed (exit ${v.status}): ` + String((v.stderr || "") + "\n" + (v.stdout || "")).trim().slice(-800);
      }
    }
    if (failure) {
      if (preMerge) tryGit(integrationWt, ["reset", "--hard", preMerge]);
      packet.status = "verify_failed";
      packet.lastError = failure;
      applyIntegrationGateResults({ method, packet, passed: false, detail: failure.slice(0, 500) });
      results.push({ id: packet.id, status: packet.status, error: failure });
      persist();
      continue;
    }
    packet.status = "integrated";
    packet.lastError = null;
    packet.integratedAt = Date.now();
    packet.worktreeCleanupPending = true;
    if (centralPending) {
      applyIntegrationGateResults({ method, packet, status: "pending", detail: "merged into integration branch; awaiting central batch verification" });
    } else {
      applyIntegrationGateResults({ method, packet, passed: true, detail: verifyCommand ? `git diff --check + verify command passed: ${verifyCommand}` : "git diff --check passed" });
    }
    results.push({ id: packet.id, status: packet.status, head: tryGit(integrationWt, ["rev-parse", "HEAD"]) });
    persist();
  }
  const head = tryGit(integrationWt, ["rev-parse", "HEAD"]);
  sprint.integration = {
    ...(sprint.integration ?? {}),
    branch: integrationBranch,
    worktree: integrationWt,
    verifyCommand,
    ...(centralPending ? { centralVerify } : {}),
    head,
    updatedAt: Date.now(),
    results: [...(sprint.integration?.results ?? []), ...results],
  };
  return results;
}

async function fetchRemoteMain({ sprint, remote }) {
  const refspec = `+refs/heads/main:refs/remotes/${remote}/main`;
  const res = await gitAsync(sprint.repoRoot, ["fetch", remote, refspec], { timeout: 60000 });
  if (!res.ok) {
    throw Object.assign(new Error(`land fetch ${remote} main failed: ` + String(res.stderr || res.stdout || res.error || "timeout").slice(-500)), { code: "SPRINT_LAND_FETCH_FAILED" });
  }
  const sha = await tryGitAsync(sprint.repoRoot, ["rev-parse", "--verify", `refs/remotes/${remote}/main`]);
  if (!sha) throw Object.assign(new Error(`land fetch ${remote} main did not produce refs/remotes/${remote}/main`), { code: "SPRINT_LAND_FETCH_FAILED" });
  return sha;
}

async function landIntegrationUnlocked({ sprint, persist, remote = "gitee", push = true, verifyCommand = null, timeoutMs = 600000, centralVerify = null, env = process.env }) {
  if (!sprint.worktreeRoot) throw Object.assign(new Error("sprint has no worktreeRoot"), { code: "SPRINT_LAND_FAILED" });
  const integrationBranch = sprint.integration?.branch || sprintIntegrationBranch(sprint.sprintId);
  const integrationWt = path.join(sprint.worktreeRoot, "workbenches", "integration");
  const method = sprint.modeSnapshot?.method ?? sprint.modePlugin?.method ?? null;
  const batchPackets = (sprint.packets ?? []).filter((p) => p.status === "integrated" && !p.landedAt && !p.landedSha);
  const batchPacketIds = batchPackets.map((p) => p.id);
  const batchPacketSummaries = batchPackets.map((p) => ({
    id: p.id,
    title: p.title ?? null,
    blueprint: p.blueprint ?? null,
    group: p.group ?? null,
    branch: p.branch ?? null,
    commitSha: p.commitSha ?? null,
  }));
  const packetById = (id) => (sprint.packets ?? []).find((p) => p.id === id) ?? null;
  const applyBatchGates = (passed, status, detail) => {
    for (const id of batchPacketIds) {
      const packet = packetById(id);
      if (packet) applyIntegrationGateResults({ method, packet, passed, status, detail });
    }
  };
  const recordVerificationFailure = (record) => {
    recordCentralVerification(sprint, record);
    applyBatchGates(false, "failed", `central verification ${record.status}: ${String(record.outputTail || record.error || "").slice(-300)}`);
    persist?.();
  };
  const runBatchVerify = async (wt, verifiedCommit) => {
    const batchId = `${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${String(verifiedCommit || "head").slice(0, 7)}`;
    return runCentralVerify({
      sprintId: sprint.sprintId,
      batchId,
      packetIds: batchPacketIds,
      worktree: wt,
      verifiedCommit,
      command: centralVerify.command,
      timeoutMs: centralVerify.timeoutMs ?? timeoutMs,
      env: { ...(env ?? process.env), ...(centralVerify.env ?? {}) },
    });
  };
  const writeVerificationEvidence = async (landingWt, verification) => {
    const evidencePath = `docs/tide/sprints/${safeSprintPathSegment(sprint.sprintId)}/central-verification-${safeSprintPathSegment(verification.batchId)}.json`;
    const evidenceDoc = {
      schema: "tide-sprint-central-verification-record/1",
      sprintId: sprint.sprintId,
      batchId: verification.batchId,
      verifiedCommit: verification.verifiedCommit ?? null,
      createdAt: new Date().toISOString(),
      packets: batchPacketSummaries,
      verification,
    };
    const abs = path.join(landingWt, evidencePath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, JSON.stringify(evidenceDoc, null, 2) + "\n", "utf8");
    const added = await gitAsync(landingWt, ["add", "--", evidencePath], { timeout: 30000 });
    if (!added.ok) {
      throw Object.assign(new Error("central verification evidence git add failed: " + String(added.stderr || added.stdout || added.error || "").slice(-300)), { code: "SPRINT_LAND_EVIDENCE_FAILED" });
    }
    const committed = await gitAsync(landingWt, ["-c", "user.name=Tide", "-c", "user.email=tide@localhost", "commit", "-q", "-m", `sprint(${sprint.sprintId}): record central verification ${verification.batchId}`, "--", evidencePath], { timeout: 60000 });
    if (!committed.ok) {
      throw Object.assign(new Error("central verification evidence commit failed: " + String(committed.stderr || committed.stdout || committed.error || "").slice(-300)), { code: "SPRINT_LAND_EVIDENCE_FAILED" });
    }
    return evidencePath;
  };
  if (!push) {
    const wt = await prepareIntegrationWorktreeAsync({ sprint, integrationBranch });
    let verification = null;
    if (centralVerify) {
      const verifiedCommit = await tryGitAsync(wt, ["rev-parse", "HEAD"]);
      verification = await runBatchVerify(wt, verifiedCommit);
      if (!verification.ok) {
        recordVerificationFailure(verification);
        throw Object.assign(new Error(`central verify failed (${verification.status}): ` + String(verification.outputTail || verification.error || "").slice(-600)), { code: "SPRINT_LAND_VERIFY_FAILED", details: { verification } });
      }
      recordCentralVerification(sprint, { ...verification, evidencePath: null, persistedToRepo: false, landedSha: null });
    } else if (verifyCommand) {
      const v = await runProcessAsync("/bin/sh", ["-c", verifyCommand], { cwd: wt, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 });
      if (!v.ok) {
        throw Object.assign(new Error(`land verify failed (exit ${v.status}): ` + String((v.stderr || "") + "\n" + (v.stdout || "")).trim().slice(-600)), { code: "SPRINT_LAND_VERIFY_FAILED" });
      }
    }
    const head = await tryGitAsync(wt, ["rev-parse", "HEAD"]);
    sprint.integration = { ...(sprint.integration ?? {}), branch: integrationBranch, worktree: integrationWt, head, updatedAt: Date.now() };
    if (centralVerify) sprint.integration.centralVerify = centralVerify;
    persist();
    return { ok: true, pushed: false, head, ...(verification ? { verification } : {}) };
  }

  // Land on a dedicated worktree rooted at the LATEST remote main. The live
  // integration worktree may be merged concurrently by the sprint runner, and
  // other agents also push main while a sprint runs. So:
  //  - fetch with an explicit refspec (never rely on ambiguous `gitee/main`);
  //  - merge the integration branch into a fresh remote-main checkout;
  //  - in central-verify mode run the batch verifier ONCE here, persist its
  //    evidence in the repo, then push;
  //  - retry merge+push when main advanced underneath us (non-fast-forward).
  // Every git step here is async: landing must never freeze the sprint event
  // loop or block workers from dispatching the next queued packet.
  const landingWt = path.join(sprint.worktreeRoot, "workbenches", "landing");
  const dropLanding = async () => {
    await removeWorktreeAsync({ repo: sprint.repoRoot, worktree: landingWt, timeoutMs: 120000 });
    if (fs.existsSync(landingWt)) {
      try { await fs.promises.rm(landingWt, { recursive: true, force: true, maxRetries: 0 }); } catch { /* ignore */ }
      await gitAsync(sprint.repoRoot, ["worktree", "prune"], { timeout: 30000 });
    }
  };
  let lastError = null;
  const maxAttempts = 4;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const remoteMainSha = await fetchRemoteMain({ sprint, remote });
    await dropLanding();
    await ensureWorktreeAsync({ repo: sprint.repoRoot, baseRef: remoteMainSha, worktree: landingWt, label: "landing" });
    try {
      const currentTip = await tryGitAsync(sprint.repoRoot, ["rev-parse", "--verify", `refs/heads/${integrationBranch}`]);
      if (currentTip && !(await gitIsAncestorAsync(landingWt, currentTip, "HEAD"))) {
        const merge = await gitAsync(landingWt, ["merge", "--no-ff", "--no-edit", currentTip], { timeout: 180000 });
        if (!merge.ok) {
          await gitAsync(landingWt, ["merge", "--abort"], { timeout: 30000 });
          throw Object.assign(new Error(`land merge ${remote}/main conflict: ` + String(merge.stderr || merge.stdout || merge.error || "timeout").trim().slice(-500)), { code: "SPRINT_LAND_CONFLICT" });
        }
      }
      let verificationRecord = null;
      if (centralVerify) {
        const verifiedCommit = await tryGitAsync(landingWt, ["rev-parse", "HEAD"]);
        const verification = await runBatchVerify(landingWt, verifiedCommit);
        if (!verification.ok) {
          const detail = `central verification ${verification.status}` + (verification.exitCode !== null ? ` (exit ${verification.exitCode})` : "") + (verification.error ? `: ${verification.error}` : "");
          const record = { ...verification, verifiedCommit, landedSha: null, evidencePath: null, persistedToRepo: false };
          recordVerificationFailure(record);
          sprint.integration = { ...(sprint.integration ?? {}), lastLandError: detail.slice(-700), lastLandAttemptAt: Date.now() };
          persist?.();
          throw Object.assign(new Error(`${detail}: ${String(verification.outputTail || "").slice(-500)}`), { code: "SPRINT_LAND_VERIFY_FAILED", details: { verification: record } });
        }
        let evidencePath = null;
        try {
          evidencePath = await writeVerificationEvidence(landingWt, verification);
        } catch (err) {
          recordCentralVerification(sprint, { ...verification, verifiedCommit, evidencePath: null, persistedToRepo: false, landedSha: null, evidenceError: String(err?.message ?? err).slice(-300) });
          persist?.();
          throw err;
        }
        const evidenceCommit = await tryGitAsync(landingWt, ["rev-parse", "HEAD"]);
        verificationRecord = { ...verification, verifiedCommit, evidencePath, evidenceCommit, persistedToRepo: true, landedSha: null };
      } else if (verifyCommand) {
        const v = await runProcessAsync("/bin/sh", ["-c", verifyCommand], { cwd: landingWt, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 });
        if (!v.ok) {
          throw Object.assign(new Error(`land verify failed (exit ${v.status}): ` + String((v.stderr || "") + "\n" + (v.stdout || "")).trim().slice(-600)), { code: "SPRINT_LAND_VERIFY_FAILED" });
        }
      }
      const pushRes = await gitAsync(landingWt, ["push", "--no-verify", remote, "HEAD:refs/heads/main"], { timeout: 120000 });
      if (!pushRes.ok) {
        const msg = String(pushRes.stderr || pushRes.stdout || pushRes.error || "").trim();
        const race = /non-fast-forward|fetch first|behind its remote|rejected|failed to push/i.test(msg);
        if (race && attempt < maxAttempts) {
          lastError = msg;
          await dropLanding();
          continue;
        }
        throw Object.assign(new Error(`land push failed: ${msg.slice(-500)}`), { code: "SPRINT_LAND_PUSH_FAILED" });
      }
      const head = await tryGitAsync(landingWt, ["rev-parse", "HEAD"]);
      const landedAt = Date.now();
      if (centralVerify) {
        if (verificationRecord) {
          verificationRecord.landedSha = head;
          verificationRecord.landedAt = landedAt;
          recordCentralVerification(sprint, verificationRecord);
        }
        const verifier = verificationRecord?.verifier ?? null;
        const runUrl = verifier?.runUrl ?? verifier?.run_url ?? null;
        const conclusion = verifier?.conclusion ?? null;
        applyBatchGates(true, "passed", `central verification passed${runUrl ? `: ${runUrl}` : ""}${conclusion ? ` (${conclusion})` : ""}`);
        for (const id of batchPacketIds) {
          const p = packetById(id);
          if (p && p.status === "integrated") {
            p.landedAt = p.landedAt ?? landedAt;
            p.landedSha = p.landedSha ?? head;
          }
        }
      } else {
        for (const p of sprint.packets) {
          if (p.status === "integrated") {
            p.landedAt = p.landedAt ?? landedAt;
            p.landedSha = p.landedSha ?? head;
          }
        }
      }
      sprint.integration = {
        ...(sprint.integration ?? {}),
        branch: integrationBranch,
        worktree: integrationWt,
        ...(centralVerify ? { centralVerify } : {}),
        head: (await tryGitAsync(sprint.repoRoot, ["rev-parse", "--verify", `refs/heads/${integrationBranch}`])) || sprint.integration?.head || null,
        landedSha: head,
        landedAt,
        landedRemote: remote,
        updatedAt: landedAt,
        lastLandError: null,
      };
      await dropLanding();
      persist();
      return { ok: true, pushed: true, remote, head, ...(verificationRecord ? { verification: verificationRecord } : {}) };
    } catch (err) {
      await dropLanding();
      throw err;
    }
  }
  throw Object.assign(new Error(`land push failed after ${maxAttempts} attempts: ${String(lastError ?? "").slice(-500)}`), { code: "SPRINT_LAND_PUSH_FAILED" });
}

async function runJudge({ flags, deps = {} }) {
  const sprint = loadRecordOrThrow(flags);
  const packetId = String(flags.packet ?? "").trim();
  const gateId = String(flags.gate ?? "").trim();
  if (!packetId || !gateId) {
    throw Object.assign(new Error("sprint judge requires --packet and --gate"), { code: "USAGE" });
  }
  const packet = (sprint.packets ?? []).find((p) => p.id === packetId);
  if (!packet) {
    throw Object.assign(new Error("packet not found: " + packetId), { code: "PACKET_NOT_FOUND", details: { packetId } });
  }
  const method = sprint.modeSnapshot?.method ?? sprint.modePlugin?.method ?? null;
  const gate = (Array.isArray(method?.gates) ? method.gates : []).find((g) => g.id === gateId);
  if (!gate) {
    throw Object.assign(new Error("gate not found: " + gateId), { code: "GATE_NOT_FOUND", details: { gateId } });
  }
  if (gate.type !== "judge") {
    throw Object.assign(new Error(`gate ${gateId} is ${gate.type}; sprint judge only evaluates judge gates`), {
      code: "GATE_NOT_JUDGE",
      details: { gateId, type: gate.type },
    });
  }
  if (packet.status === "integrated" || packet.status === "landed") {
    throw Object.assign(new Error(`packet ${packetId} is already ${packet.status}; judge runs are frozen`), {
      code: "PACKET_ALREADY_INTEGRATED",
      details: { packetId, status: packet.status },
    });
  }
  if (!packet.worktree || !fs.existsSync(packet.worktree)) {
    throw Object.assign(new Error("packet worktree is missing: " + String(packet.worktree ?? "")), {
      code: "JUDGE_WORKTREE_MISSING",
      details: { packetId, worktree: packet.worktree ?? null },
    });
  }
  const timeoutMs = intFlag(flags["timeout-ms"], "timeout-ms", { min: 1000, max: 3_600_000, fallback: 600_000 });
  const context = buildJudgeContext({ sprint, packet, gate, worktree: packet.worktree });
  const result = runJudgeGate({
    gate,
    context,
    command: typeof flags.command === "string" ? flags.command : null,
    harness: typeof flags.harness === "string" ? flags.harness : null,
    rubric: typeof flags.rubric === "string" ? flags.rubric : null,
    timeoutMs,
    env: deps.env ?? process.env,
    executeCommand: deps.executeJudgeCommand ?? null,
    executeHarness: deps.executeJudgeHarness ?? null,
  });
  const at = new Date().toISOString();
  const persist = () => {
    if (flags.file) fs.writeFileSync(path.resolve(flags.file), JSON.stringify(sprint, null, 2) + "\n", "utf8");
    else saveSprintRecord(sprint, { dir: flags.dir ? path.resolve(flags.dir) : null });
  };
  const runRecord = {
    gateId,
    at,
    ok: Boolean(result.ok),
    approved: result.ok ? result.approved === true : null,
    runner: result.runner ?? null,
    ...(result.ok ? { verdict: result.verdict } : { code: result.code, message: result.message, rawTail: result.rawTail ?? null }),
  };
  packet.gateJudgeRuns = [...(Array.isArray(packet.gateJudgeRuns) ? packet.gateJudgeRuns : []), runRecord].slice(-50);
  if (!result.ok) {
    persist();
    return {
      ok: false,
      sprintId: sprint.sprintId,
      packetId,
      gateId,
      error: {
        code: result.code ?? "JUDGE_FAILED",
        message: result.message ?? "judge failed",
        details: { runner: result.runner ?? null, rawTail: result.rawTail ?? null },
      },
      judge: runRecord,
    };
  }
  const verdict = result.verdict;
  const by = `judge:${result.runner?.kind === "harness" ? result.runner.harness : "command"}`;
  const note = [
    verdict.summary,
    verdict.score !== undefined ? `score=${verdict.score}` : null,
    verdict.findings.length ? `findings=${verdict.findings.length}` : null,
  ].filter(Boolean).join("；").slice(0, 500);
  const decision = decideSprintGate(sprint, {
    packetId,
    gateId,
    approved: verdict.approved === true,
    by,
    note,
    now: Date.parse(at),
  });
  const judgeMeta = {
    runner: result.runner,
    approved: verdict.approved === true,
    summary: verdict.summary,
    ...(verdict.score !== undefined ? { score: verdict.score } : {}),
    findings: verdict.findings,
    at,
  };
  if (Array.isArray(packet.gateResults)) {
    packet.gateResults = packet.gateResults.map((g) => (g.id === gateId ? { ...g, judge: judgeMeta } : g));
  }
  persist();
  if (decision.statusChanged && decision.packetStatus === "awaiting_integration") {
    await notifyPacketA2A({
      sprint,
      packet,
      event: "packet_ready",
      modeMethod: method,
      env: deps.env ?? process.env,
      fetchImpl: deps.fetch ?? null,
      persist,
    });
  }
  return {
    ok: true,
    sprintId: sprint.sprintId,
    packetId,
    gateId,
    approved: decision.approved,
    approval: decision.approval,
    statusChanged: decision.statusChanged,
    packetStatus: decision.packetStatus,
    blocking: decision.blocking,
    gateResult: packet.gateResults?.find((g) => g.id === gateId) ?? decision.gateResult,
    judge: judgeMeta,
    stats: summarizeSprintPackets(sprint.packets),
  };
}

async function runApprove({ flags, deps = {} }) {
  const sprint = loadRecordOrThrow(flags);
  const decision = decideSprintGate(sprint, {
    packetId: flags.packet,
    gateId: flags.gate,
    approved: !flags.revoke,
    by: flags.by ?? "operator",
    note: flags.note ?? "",
  });
  const persist = () => {
    if (flags.file) {
      fs.writeFileSync(path.resolve(flags.file), JSON.stringify(sprint, null, 2) + "\n", "utf8");
    } else {
      saveSprintRecord(sprint, { dir: flags.dir ? path.resolve(flags.dir) : null });
    }
  };
  persist();
  if (decision.statusChanged && decision.packetStatus === "awaiting_integration") {
    const packet = (sprint.packets ?? []).find((p) => p.id === decision.packetId);
    if (packet) {
      await notifyPacketA2A({
        sprint,
        packet,
        event: "packet_ready",
        modeMethod: sprint.modeSnapshot?.method ?? sprint.modePlugin?.method ?? null,
        env: deps.env ?? process.env,
        fetchImpl: deps.fetch ?? null,
        persist,
      });
    }
  }
  return {
    ok: true,
    sprintId: sprint.sprintId,
    packetId: decision.packetId,
    gateId: decision.gateId,
    approved: decision.approved,
    approval: decision.approval,
    statusChanged: decision.statusChanged,
    packetStatus: decision.packetStatus,
    blocking: decision.blocking,
    gateResult: decision.gateResult,
    stats: summarizeSprintPackets(sprint.packets),
  };
}

function runOwner({ flags }) {
  const sprint = loadRecordOrThrow(flags);
  const decision = decideSprintOwnership(sprint, {
    packetId: flags.packet,
    action: flags.action,
    to: flags.to ?? "",
    by: flags.by ?? "operator",
    note: flags.note ?? "",
  });
  if (decision.changed) {
    if (flags.file) {
      fs.writeFileSync(path.resolve(flags.file), JSON.stringify(sprint, null, 2) + "\n", "utf8");
    } else {
      saveSprintRecord(sprint, { dir: flags.dir ? path.resolve(flags.dir) : null });
    }
  }
  return decision;
}

async function runNotify({ flags, deps = {} }) {
  const sprint = loadRecordOrThrow(flags);
  const packetId = String(flags.packet ?? "").trim();
  if (!packetId) throw Object.assign(new Error("notify requires --packet packetId"), { code: "USAGE" });
  const event = String(flags.event ?? "").trim();
  if (!event || !A2A_EVENTS.includes(event)) {
    throw Object.assign(new Error(`notify requires --event one of: ${A2A_EVENTS.join(", ")}`), { code: "USAGE" });
  }
  const packet = (sprint.packets ?? []).find((p) => p.id === packetId);
  if (!packet) throw Object.assign(new Error("packet not found: " + packetId), { code: "PACKET_NOT_FOUND", details: { packetId } });
  const persist = () => {
    if (flags.file) fs.writeFileSync(path.resolve(flags.file), JSON.stringify(sprint, null, 2) + "\n", "utf8");
    else saveSprintRecord(sprint, { dir: flags.dir ? path.resolve(flags.dir) : null });
  };
  const note = await notifyPacketA2A({
    sprint,
    packet,
    event,
    env: deps.env ?? process.env,
    fetchImpl: deps.fetch ?? null,
    persist,
  });
  return {
    ok: true,
    sprintId: sprint.sprintId,
    packetId,
    event,
    delivered: note?.ok === true,
    skipped: Boolean(note?.skipped),
    reason: note?.reason ?? null,
    notification: note,
    a2aLogCount: Array.isArray(packet.a2aLog) ? packet.a2aLog.length : 0,
    a2aOutboxPending: (Array.isArray(packet.a2aOutbox) ? packet.a2aOutbox : []).filter((entry) => entry?.status === "pending").length,
  };
}

function runReopen({ flags }) {
  const sprint = loadRecordOrThrow(flags);
  const dir = flags.dir ? path.resolve(flags.dir) : null;
  const packetId = String(flags.packet ?? "").trim();
  if (!packetId) throw Object.assign(new Error("reopen requires --packet packetId"), { code: "USAGE" });
  const packet = (sprint.packets ?? []).find((p) => p.id === packetId);
  if (!packet) throw Object.assign(new Error("packet not found: " + packetId), { code: "PACKET_NOT_FOUND", details: { packetId } });
  if (packet.status === "integrated" || packet.status === "landed") {
    throw Object.assign(new Error(`packet ${packetId} is already ${packet.status}; reopening is frozen`), {
      code: "PACKET_ALREADY_INTEGRATED",
      details: { packetId, status: packet.status },
    });
  }
  const method = sprint.modeSnapshot?.method ?? sprint.modePlugin?.method ?? null;
  if (!isSerialStageExecution(method)) {
    throw Object.assign(new Error("reopen requires a serial stageExecution mode"), { code: "REOPEN_NOT_SERIAL" });
  }
  const stages = method.stages;
  const stageId = String(flags.stage ?? "").trim();
  if (!stageId) throw Object.assign(new Error("reopen requires --stage stageId"), { code: "USAGE" });
  const idx = stages.findIndex((s) => s.id === stageId);
  if (idx < 0) {
    throw Object.assign(new Error(`stage not found in mode: ${stageId}`), { code: "STAGE_NOT_FOUND", details: { stageId, stages: stages.map((s) => s.id) } });
  }
  const currentIdx = stageIndexForPacket(packet, method);
  if (idx > currentIdx) {
    throw Object.assign(new Error(`stage ${stageId} has not been reached yet (current stage index=${currentIdx})`), {
      code: "STAGE_NOT_REACHED",
      details: { stageId, stageIndex: idx, currentStageIndex: currentIdx },
    });
  }
  const results = Array.isArray(packet.stageResults) ? packet.stageResults : [];
  if (idx === currentIdx && !results[idx] && packet.status === "queued") {
    throw Object.assign(new Error(`stage ${stageId} has no recorded attempt to reopen`), {
      code: "STAGE_NOT_STARTED",
      details: { stageId, stageIndex: idx, status: packet.status },
    });
  }
  const wt = packet.worktree;
  if (!wt || !fs.existsSync(wt)) {
    throw Object.assign(new Error("packet worktree is missing: " + String(wt ?? "")), { code: "WORKTREE_MISSING", details: { packetId } });
  }
  const dirty = dirtyEntries(wt);
  if (dirty.length && !flags.force) {
    throw Object.assign(new Error(`packet worktree has uncommitted changes; commit or discard them before reopen (or pass --force)`), {
      code: "WORKTREE_DIRTY",
      details: { packetId, files: dirty.slice(0, 30) },
    });
  }
  let priorCommit = null;
  for (let j = idx - 1; j >= 0; j -= 1) {
    if (results[j]?.commitSha) { priorCommit = results[j].commitSha; break; }
  }
  if (!priorCommit) priorCommit = packet.baseSha ?? sprint.baseSha ?? null;
  if (!priorCommit) {
    throw Object.assign(new Error("cannot resolve commit before reopened stage"), { code: "ISOLATED_BASE_MISSING", details: { packetId, stageId } });
  }
  const currentHead = tryGit(wt, ["rev-parse", "HEAD"]);
  if (!currentHead) {
    throw Object.assign(new Error("cannot read packet worktree HEAD"), { code: "WORKTREE_HEAD_UNREADABLE", details: { packetId } });
  }
  if (!gitIsAncestor(wt, priorCommit, currentHead)) {
    throw Object.assign(new Error("stage base commit is not an ancestor of packet HEAD"), {
      code: "STAGE_BASE_NOT_ANCESTOR",
      details: { packetId, stageId, priorCommit, currentHead },
    });
  }
  const now = Date.now();
  const at = new Date(now).toISOString();
  const actor = String(flags.by ?? "operator").trim().slice(0, 80) || "operator";
  const note = String(flags.note ?? "").trim().slice(0, 500);
  const backupRef = `refs/facet/reopen/${sprint.sprintId}/${packetId}/${now}`;
  const backup = tryGitWithError(wt, ["update-ref", backupRef, currentHead]);
  if (!backup.ok) {
    throw Object.assign(new Error("failed to preserve pre-reopen commit: " + (backup.stderr || "git update-ref failed")), {
      code: "REOPEN_BACKUP_FAILED",
      details: { packetId, currentHead, backupRef },
    });
  }
  const reset = tryGitWithError(wt, ["reset", "--hard", priorCommit]);
  if (!reset.ok) {
    throw Object.assign(new Error("failed to reset packet worktree: " + (reset.stderr || "git reset failed")), {
      code: "REOPEN_ROLLBACK_FAILED",
      details: { packetId, priorCommit, backupRef },
    });
  }
  let cleanWarning = null;
  if (dirty.length && flags.force) {
    const clean = tryGitWithError(wt, ["clean", "-fd"]);
    if (!clean.ok) cleanWarning = clean.stderr || "git clean failed";
  }
  const oldResults = results.slice(idx).map((r) => (r && typeof r === "object" ? JSON.parse(JSON.stringify(r)) : r));
  const historyEntry = {
    at,
    by: actor,
    note,
    action: "reopen",
    stageId,
    stageIndex: idx,
    fromStageIndex: currentIdx,
    fromCommit: currentHead,
    restoredCommit: priorCommit,
    backupRef,
    stageResults: oldResults,
  };
  packet.stageHistory = [...(Array.isArray(packet.stageHistory) ? packet.stageHistory : []), historyEntry].slice(-20);
  packet.stageResults = results.slice(0, idx);
  packet.stageIndex = idx;
  packet.status = "queued";
  packet.lastError = null;
  packet.resultMarker = null;
  packet.summary = null;
  packet.commitSha = priorCommit === (packet.baseSha ?? sprint.baseSha) ? null : priorCommit;
  packet.changedFiles = (tryGit(wt, ["diff", "--name-only", `${sprint.baseSha}..HEAD`]) || "").split(/\r?\n/).filter(Boolean);
  const reopenedGateIds = [];
  if (Array.isArray(packet.gateResults)) {
    packet.gateResults = packet.gateResults.map((g) => {
      const gi = stages.findIndex((s) => s.id === g?.stage);
      if (gi < idx) return g;
      reopenedGateIds.push(g.id);
      const { judge: _judge, ...rest } = g;
      return { ...rest, status: "pending", blocking: false, detail: "阶段回退后待重新评估" };
    });
  }
  const prevApprovals = packet.gateApprovals && typeof packet.gateApprovals === "object" ? { ...packet.gateApprovals } : {};
  for (const gateId of reopenedGateIds) {
    if (Object.hasOwn(prevApprovals, gateId)) {
      delete prevApprovals[gateId];
      packet.gateApprovalLog = [
        ...(Array.isArray(packet.gateApprovalLog) ? packet.gateApprovalLog : []),
        { gateId, approved: false, by: actor, note: `阶段回退（${stageId}）自动撤销${note ? `：${note}` : ""}`, at, reason: "stage_reopen" },
      ].slice(-100);
    }
  }
  packet.gateApprovals = prevApprovals;
  if (Array.isArray(packet.documentResults)) {
    packet.documentResults = packet.documentResults.map((d) => {
      const di = stages.findIndex((s) => s.id === d?.stage);
      if (di < idx) return d;
      const { object: _object, ...rest } = d;
      return { ...rest, status: "pending", detail: "阶段回退后待重新产出" };
    });
  }
  refreshSprintStats(sprint);
  if (flags.file) fs.writeFileSync(path.resolve(flags.file), JSON.stringify(sprint, null, 2) + "\n", "utf8");
  else saveSprintRecord(sprint, { dir });
  return {
    ok: true,
    sprintId: sprint.sprintId,
    packetId,
    stageId,
    stageIndex: idx,
    previousStageIndex: currentIdx,
    previousCommit: currentHead,
    restoredCommit: priorCommit,
    backupRef,
    ...(cleanWarning ? { warning: cleanWarning } : {}),
    packetStatus: packet.status,
    stageHistory: packet.stageHistory,
    stats: summarizeSprintPackets(sprint.packets),
  };
}


function parseDocumentListFlag(raw, name) {
  if (raw === undefined) return undefined;
  let textValue = String(raw ?? "").trim();
  if (textValue.startsWith("@")) {
    const file = path.resolve(textValue.slice(1));
    try { textValue = fs.readFileSync(file, "utf8"); } catch (err) {
      throw Object.assign(new Error(`cannot read --${name} file ${file}: ${err?.message ?? err}`), { code: "USAGE" });
    }
  }
  let parsed;
  try { parsed = JSON.parse(textValue); } catch (err) {
    throw Object.assign(new Error(`--${name} must be a JSON array of document requirements: ${err?.message ?? err}`), { code: "USAGE" });
  }
  if (!Array.isArray(parsed)) {
    throw Object.assign(new Error(`--${name} must be a JSON array of document requirements`), { code: "USAGE" });
  }
  return parsed;
}

function runStageOverride({ flags }) {
  const sprint = loadRecordOrThrow(flags);
  const dir = flags.dir ? path.resolve(flags.dir) : null;
  const packetId = String(flags.packet ?? "").trim();
  if (!packetId) throw Object.assign(new Error("stage-override requires --packet packetId"), { code: "USAGE" });
  const packet = (sprint.packets ?? []).find((p) => p.id === packetId);
  if (!packet) throw Object.assign(new Error("packet not found: " + packetId), { code: "PACKET_NOT_FOUND", details: { packetId } });
  const method = sprint.modeSnapshot?.method ?? sprint.modePlugin?.method ?? null;
  if (!method || !Array.isArray(method.stages) || !method.stages.length) {
    throw Object.assign(new Error("stage-override requires a mode with method stages"), { code: "STAGE_OVERRIDE_UNAVAILABLE" });
  }
  const input = { stage: String(flags.stage ?? "").trim() };
  if (flags.method !== undefined) input.method = String(flags.method);
  if (flags.role !== undefined) input.role = String(flags.role);
  if (flags.practices !== undefined) input.practices = String(flags.practices);
  if (flags["exit-criteria"] !== undefined) input.exitCriteria = String(flags["exit-criteria"]);
  if (flags["add-documents"] !== undefined) input.addDocuments = parseDocumentListFlag(flags["add-documents"], "add-documents");
  if (flags["replace-documents"] !== undefined) input.replaceDocuments = parseDocumentListFlag(flags["replace-documents"], "replace-documents");
  if (flags.note !== undefined) input.note = String(flags.note);
  const outcome = recordStageOverride(packet, method, input, {
    by: flags.by ?? "operator",
    clear: Boolean(flags.clear),
    repoRoot: sprint.repoRoot ?? null,
    documents: sprint.modeSnapshot?.documents ?? sprint.modePlugin?.documents ?? [],
    sprintId: sprint.sprintId,
  });
  refreshSprintStats(sprint);
  if (flags.file) fs.writeFileSync(path.resolve(flags.file), JSON.stringify(sprint, null, 2) + "\n", "utf8");
  else saveSprintRecord(sprint, { dir });
  return {
    ok: true,
    sprintId: sprint.sprintId,
    packetId,
    action: outcome.action,
    stageId: outcome.stageId,
    override: outcome.override,
    stageOverrides: outcome.stageOverrides,
    stageOverrideLog: outcome.stageOverrideLog,
    effectiveDocuments: outcome.effectiveDocuments ?? packetEffectiveDocuments(packet, { sprint }),
    stageProgress: deriveStageProgress(method, packet),
    responsibility: deriveStageResponsibility(method, packet),
  };
}

function runDocumentMigrate({ flags }) {
  const sprint = loadRecordOrThrow(flags);
  const dir = flags.dir ? path.resolve(flags.dir) : null;
  const packetId = String(flags.packet ?? "").trim();
  if (!packetId) throw Object.assign(new Error("document-migrate requires --packet packetId"), { code: "USAGE" });
  const packet = (sprint.packets ?? []).find((p) => p.id === packetId);
  if (!packet) throw Object.assign(new Error("packet not found: " + packetId), { code: "PACKET_NOT_FOUND", details: { packetId } });
  const worktree = packet.worktree
    || path.join(sprint.worktreeRoot || path.join(dir ?? sprintStoreDir(process.env), sprint.sprintId), "workbenches", packetId);
  const effectiveDocs = packetEffectiveDocuments(packet, { sprint });
  const outcome = migratePacketDocuments({
    sprint,
    packet,
    documents: effectiveDocs,
    worktree,
    toRef: flags.to !== undefined ? String(flags.to).trim() : null,
    docId: flags.doc !== undefined ? String(flags.doc).trim() : null,
    fill: Boolean(flags.fill),
    write: Boolean(flags.write),
    by: flags.by ?? "operator",
    note: flags.note ?? "",
  });
  if (flags.write && outcome.migrated > 0) {
    refreshSprintStats(sprint);
    if (flags.file) fs.writeFileSync(path.resolve(flags.file), JSON.stringify(sprint, null, 2) + "\n", "utf8");
    else saveSprintRecord(sprint, { dir });
  }
  return {
    ...outcome,
    effectiveDocuments: packetEffectiveDocuments(packet, { sprint }),
    documentResults: Array.isArray(packet.documentResults) ? packet.documentResults : [],
    documentMigrations: Array.isArray(packet.documentMigrations) ? packet.documentMigrations.slice(-20) : [],
  };
}

const CLOSEABLE_PACKET_STATUSES = new Set(["failed", "verify_failed", "interrupted", "blocked", "no_changes", "merge_conflict", "needs_attention"]);
const UNRESOLVED_DOCUMENT_STATUSES = new Set(["pending", "invalid", "missing", "unverified", "unknown"]);

function runClosePacket({ flags }) {
  const sprint = loadRecordOrThrow(flags);
  const dir = flags.dir ? path.resolve(flags.dir) : null;
  const packetArg = String(flags.packet ?? "").trim();
  if (!packetArg) throw Object.assign(new Error("close-packet requires --packet packetId[,packetId]"), { code: "USAGE" });
  const note = String(flags.note ?? "").trim();
  if (!note) throw Object.assign(new Error("close-packet requires --note explaining why the packet is abandoned"), { code: "USAGE" });
  const actor = String(flags.by ?? "operator").trim() || "operator";
  const write = Boolean(flags.write);
  const at = new Date().toISOString();
  const closed = [];
  const skipped = [];
  for (const packetId of packetArg.split(",").map((v) => v.trim()).filter(Boolean)) {
    const packet = (sprint.packets ?? []).find((p) => p.id === packetId);
    if (!packet) { skipped.push({ id: packetId, reason: "PACKET_NOT_FOUND" }); continue; }
    if (!CLOSEABLE_PACKET_STATUSES.has(packet.status)) {
      skipped.push({ id: packetId, reason: "PACKET_NOT_CLOSEABLE", status: packet.status });
      continue;
    }
    const fromStatus = packet.status;
    const unresolved = (Array.isArray(packet.documentResults) ? packet.documentResults : [])
      .filter((doc) => UNRESOLVED_DOCUMENT_STATUSES.has(doc?.status));
    const waived = unresolved.map((doc) => ({ id: doc.id ?? null, fromStatus: doc.status, toStatus: "not_applicable" }));
    if (write) {
      packet.closedFromStatus = fromStatus;
      packet.status = "canceled";
      packet.canceledAt = at;
      packet.canceledBy = actor;
      packet.cancelNote = note;
      packet.cancelLog = [...(Array.isArray(packet.cancelLog) ? packet.cancelLog : []), {
        at, by: actor, note, fromStatus, toStatus: "canceled", source: "close-packet",
      }].slice(-50);
      for (const doc of unresolved) {
        doc.closedFromStatus = doc.status;
        doc.status = "not_applicable";
        doc.closedAt = at;
        doc.closedBy = actor;
        doc.closeNote = note;
      }
    }
    closed.push({ id: packetId, fromStatus, toStatus: "canceled", waivedDocuments: waived });
  }
  if (write && closed.length) {
    sprint.packetCloseLog = [...(Array.isArray(sprint.packetCloseLog) ? sprint.packetCloseLog : []), {
      at, by: actor, note, packetIds: closed.map((entry) => entry.id),
    }].slice(-50);
    refreshSprintStats(sprint);
    saveSprintRecord(sprint, { dir });
  }
  return {
    ok: true,
    sprintId: sprint.sprintId,
    dryRun: !write,
    closed,
    skipped,
    packetCloseLog: Array.isArray(sprint.packetCloseLog) ? sprint.packetCloseLog.slice(-20) : [],
  };
}

function runWaiveDocument({ flags }) {
  const sprint = loadRecordOrThrow(flags);
  const dir = flags.dir ? path.resolve(flags.dir) : null;
  const packetId = String(flags.packet ?? "").trim();
  const docId = String(flags.doc ?? "").trim();
  if (!packetId || !docId) throw Object.assign(new Error("waive-document requires --packet and --doc"), { code: "USAGE" });
  const note = String(flags.note ?? "").trim();
  if (!note) throw Object.assign(new Error("waive-document requires --note explaining why the conditional document is not applicable"), { code: "USAGE" });
  const actor = String(flags.by ?? "operator").trim() || "operator";
  const write = Boolean(flags.write);
  const packet = (sprint.packets ?? []).find((p) => p.id === packetId);
  if (!packet) throw Object.assign(new Error("packet not found: " + packetId), { code: "PACKET_NOT_FOUND", details: { packetId } });
  if (["queued", "running"].includes(packet.status)) {
    throw Object.assign(new Error(`packet ${packetId} is still ${packet.status}; wait for it to stop before waiving`), { code: "PACKET_ACTIVE", details: { packetId, status: packet.status } });
  }
  const doc = (Array.isArray(packet.documentResults) ? packet.documentResults : []).find((entry) => entry?.id === docId);
  if (!doc) throw Object.assign(new Error("document not found: " + docId), { code: "DOCUMENT_NOT_FOUND", details: { packetId, docId } });
  if (doc.required === true) {
    throw Object.assign(new Error(`document ${docId} is required=true and cannot be waived; complete it or close the packet`), { code: "DOCUMENT_REQUIRED_NOT_WAIVABLE", details: { packetId, docId } });
  }
  const alreadyResolved = ["present", "not_applicable"].includes(doc.status);
  const at = new Date().toISOString();
  if (write && !alreadyResolved) {
    const fromStatus = doc.status;
    doc.waivedFromStatus = fromStatus;
    doc.waivedAt = at;
    doc.waivedBy = actor;
    doc.waiveReason = note;
    doc.status = "not_applicable";
    packet.documentWaiverLog = [...(Array.isArray(packet.documentWaiverLog) ? packet.documentWaiverLog : []), {
      at, by: actor, docId, fromStatus, toStatus: "not_applicable", note,
    }].slice(-50);
    sprint.documentWaiverLog = [...(Array.isArray(sprint.documentWaiverLog) ? sprint.documentWaiverLog : []), {
      at, by: actor, packetId, docId, fromStatus, toStatus: "not_applicable", note,
    }].slice(-100);
    refreshSprintStats(sprint);
    saveSprintRecord(sprint, { dir });
  }
  return {
    ok: true,
    sprintId: sprint.sprintId,
    dryRun: !write,
    packetId,
    docId,
    alreadyResolved,
    fromStatus: alreadyResolved ? doc.status : (write ? doc.waivedFromStatus : doc.status),
    toStatus: alreadyResolved ? doc.status : "not_applicable",
    documentWaiverLog: Array.isArray(packet.documentWaiverLog) ? packet.documentWaiverLog.slice(-20) : [],
  };
}

async function runIntegrate({ flags, deps = {} }) {
  const sprint = loadRecordOrThrow(flags);
  const dir = flags.dir ? path.resolve(flags.dir) : null;
  const persist = () => saveSprintRecord(sprint, { dir: dir ?? null });
  if (!sprint.worktreeRoot) sprint.worktreeRoot = path.join(dir ?? sprintStoreDir(process.env), sprint.sprintId);
  const integrationBranch = flags.branch ? String(flags.branch) : sprintIntegrationBranch(sprint.sprintId);
  const integrationWt = prepareIntegrationWorktree({ sprint, integrationBranch });
  const only = flags.only ? new Set(String(flags.only).split(",").map((s) => s.trim()).filter(Boolean)) : null;
  const modeExec = sprint.modeSnapshot?.execution ?? sprint.modePlugin?.execution ?? {};
  const centralVerify = resolveCentralVerify({ modeExecution: modeExec, flags, sprintIntegration: sprint.integration });
  const verifyCommand = centralVerify ? null : (flags["verify-command"] ?? sprint.integration?.verifyCommand ?? null);
  const timeoutMs = intFlag(flags["timeout-ms"], "timeout-ms", { min: 1000, max: 3600000, fallback: 600000 });
  const method = sprint.modeSnapshot?.method ?? sprint.modePlugin?.method ?? null;
  const targets = sprint.packets.filter((p) => {
    if (only && !only.has(p.id)) return false;
    if (isStagedIncompletePacket(p, method)) return false;
    const eligible = p.status === "awaiting_integration"
      || p.status === "merge_conflict"
      || (p.status === "verify_failed" && !hasBlockingGateFailures(p));
    return eligible && p.branch && p.commitSha;
  });
  const results = integrateTargetPackets({ sprint, targets, persist, integrationWt, integrationBranch, verifyCommand, timeoutMs, centralVerify });
  for (const packet of targets) {
    if (packet.worktreeCleanupPending) {
      packet.worktreeCleanupPending = false;
      removePacketWorktree({ sprint, packet });
    }
  }
  persist();
  const head = tryGit(integrationWt, ["rev-parse", "HEAD"]);
  refreshSprintStats(sprint);
  const open = sprint.packets.filter((p) => ["queued", "running", "interrupted", "failed", "blocked", "no_changes", "awaiting_integration"].includes(p.status));
  sprint.status = open.length ? "partially_integrated" : "integrated";
  persist();
  for (const packet of targets) {
    if (packet.status !== "integrated") continue;
    await notifyPacketA2A({
      sprint,
      packet,
      event: "packet_integrated",
      modeMethod: method,
      env: deps.env ?? process.env,
      fetchImpl: deps.fetch ?? null,
      persist,
    });
  }
  return {
    ok: true,
    sprintId: sprint.sprintId,
    branch: integrationBranch,
    worktree: integrationWt,
    head,
    integrated: results.filter((r) => r.status === "integrated").length,
    ...(centralVerify ? { centralVerifyPending: true, centralVerify: { command: centralVerify.command, timeoutMs: centralVerify.timeoutMs, batchSize: centralVerify.batchSize } } : {}),
    results,
    stats: summarizeSprintPackets(sprint.packets),
  };
}

function cleanupSprintRecord(sprint, { dir = null, env = process.env } = {}) {
  const persist = () => saveSprintRecord(sprint, { dir: dir ?? (sprint._recordDir ?? null) });
  if (!sprint.worktreeRoot) sprint.worktreeRoot = path.join(dir ?? sprintStoreDir(env), sprint.sprintId);
  const method = sprint.modeSnapshot?.method ?? sprint.modePlugin?.method ?? null;
  let removed = 0;
  for (const packet of sprint.packets) {
    if (isStagedIncompletePacket(packet, method)) continue;
    if (["integrated", "blocked", "no_changes", "merge_conflict", "verify_failed"].includes(packet.status)) {
      if (removePacketWorktree({ sprint, packet })) removed += 1;
    } else if (packet.status === "failed" && packet.worktree && fs.existsSync(packet.worktree)) {
      // Only reclaim failed worktrees with no uncommitted changes; a failed
      // session may have left recoverable edits behind.
      let dirty = 1;
      try { dirty = dirtyEntries(packet.worktree).length; } catch { /* keep */ }
      if (dirty === 0 && removePacketWorktree({ sprint, packet })) removed += 1;
    }
  }
  const keep = new Map();
  for (const packet of sprint.packets) {
    if (!packet.worktree) continue;
    if (isStagedIncompletePacket(packet, method)) { keep.set(path.resolve(packet.worktree), packet); continue; }
    if (["integrated", "blocked", "no_changes", "merge_conflict", "verify_failed"].includes(packet.status)) continue;
    if (packet.status === "failed" && fs.existsSync(packet.worktree)) {
      let dirty = 1;
      try { dirty = dirtyEntries(packet.worktree).length; } catch { /* keep */ }
      if (dirty === 0) continue;
    }
    keep.set(path.resolve(packet.worktree), packet);
  }
  const wbRoot = path.join(sprint.worktreeRoot, "workbenches");
  if (fs.existsSync(wbRoot)) {
    for (const name of fs.readdirSync(wbRoot)) {
      if (name === "integration" || name === "landing") continue;
      const full = path.join(wbRoot, name);
      if (keep.has(path.resolve(full))) continue;
      try { fs.rmSync(full, { recursive: true, force: true }); removed += 1; } catch { /* ignore */ }
    }
  }
  tryGit(sprint.repoRoot, ["worktree", "prune"], { timeout: 30000 });
  persist();
  return { sprintId: sprint.sprintId, removed };
}

function sprintHasLiveWork(record) {
  if (record?.status === "running") return true;
  return (record?.packets ?? []).some((p) => ["queued", "running", "awaiting_integration"].includes(p.status));
}

function runCleanup({ flags }) {
  const dir = flags.dir ? path.resolve(flags.dir) : null;
  if (flags["all-sprints"]) {
    const records = listSprintRecords({ dir });
    const sprints = [];
    let removed = 0;
    let skipped = 0;
    for (const record of records) {
      if (sprintHasLiveWork(record)) {
        skipped += 1;
        sprints.push({ sprintId: record.sprintId, skipped: "active" });
        continue;
      }
      const res = cleanupSprintRecord(record, { dir });
      removed += res.removed;
      sprints.push({ sprintId: record.sprintId, removed: res.removed });
    }
    return { ok: true, allSprints: true, sprints, skipped, removed, freeDiskMb: diskFreeMb(dir ?? sprintStoreDir(process.env)) };
  }
  const sprint = loadRecordOrThrow(flags);
  const res = cleanupSprintRecord(sprint, { dir });
  return { ok: true, sprintId: sprint.sprintId, removed: res.removed, freeDiskMb: diskFreeMb(sprint.repoRoot) };
}

async function runLand({ flags, deps = {} }) {
  const sprint = loadRecordOrThrow(flags);
  const dir = flags.dir ? path.resolve(flags.dir) : null;
  const persist = () => saveSprintRecord(sprint, { dir: dir ?? (sprint._recordDir ?? null) });
  if (!sprint.worktreeRoot) sprint.worktreeRoot = path.join(dir ?? sprintStoreDir(process.env), sprint.sprintId);
  const remote = String(flags.remote ?? flags["land-remote"] ?? "gitee");
  const push = !flags["no-push"];
  const timeoutMs = intFlag(flags["timeout-ms"], "timeout-ms", { min: 1000, max: 3600000, fallback: 600000 });
  const modeExec = sprint.modeSnapshot?.execution ?? sprint.modePlugin?.execution ?? {};
  const centralVerify = resolveCentralVerify({ modeExecution: modeExec, flags, sprintIntegration: sprint.integration });
  try {
    const res = await landIntegration({
      sprint,
      persist,
      remote,
      push,
      verifyCommand: centralVerify ? null : (flags["verify-command"] ?? sprint.integration?.verifyCommand ?? null),
      timeoutMs,
      centralVerify,
      env: deps.env ?? process.env,
    });
    return { ...res, sprintId: sprint.sprintId };
  } catch (err) {
    sprint.integration = { ...(sprint.integration ?? {}), lastLandError: String(err?.message ?? err).slice(-700), lastLandAttemptAt: Date.now() };
    if (sprint.status === "integrated" && hasUnlandedIntegratedPackets(sprint)) sprint.status = "partially_integrated";
    persist();
    throw err;
  }
}

async function runLoop({ flags, deps = {} }) {
  const env = deps.env ?? process.env;
  const dir = flags.dir ? path.resolve(flags.dir) : null;
  const id = String(flags.id ?? "").trim() || `sprint-${Date.now()}`;
  const existing = readSprintRecord(id, { dir, env });
  let plan = null;
  if (!existing) {
    plan = runPlan({ flags: { ...flags, id, limit: flags.limit ?? "200", capacity: flags.capacity ?? "18" }, deps });
    if (flags["dry-run"]) return { ok: true, mode: "loop", sprintId: id, planned: plan };
    if (Number(plan?.stats?.total ?? 0) === 0) {
      // Nothing fresh to plan: do not leave an empty sprint record behind for
      // the supervisor to keep rotating through every cooldown.
      try { fs.rmSync(path.join(dir ?? sprintStoreDir(env), `${id}.json`), { force: true }); } catch { /* ignore */ }
      return {
        ok: true,
        mode: "loop",
        sprintId: id,
        planned: plan?.stats ?? null,
        ran: 0,
        skipped: true,
        reason: "no gaps",
        stats: { total: 0, byStatus: {} },
      };
    }
  }
  const autoIntegrate = !flags["no-auto-integrate"];
  const recordForMode = existing ?? readSprintRecord(id, { dir, env });
  const modeExec = recordForMode?.modeSnapshot?.execution ?? recordForMode?.modePlugin?.execution ?? {};
  const autoLand = autoIntegrate && !flags["no-auto-land"] && (flags["auto-land"] !== undefined ? Boolean(flags["auto-land"]) : Boolean(modeExec.autoLand));
  const landRemote = String(flags["land-remote"] ?? flags.remote ?? modeExec.landRemote ?? "gitee");
  const effectiveFlags = { ...flags, id, "auto-integrate": autoIntegrate, ...(autoLand ? { "auto-land": true, "land-remote": landRemote } : {}), ...(modeExec.harness && flags.harness === undefined ? { harness: modeExec.harness } : {}), ...(modeExec.timeoutMs != null && flags["timeout-ms"] === undefined ? { "timeout-ms": String(modeExec.timeoutMs) } : {}) };
  const result = await runRun({ flags: effectiveFlags, deps });
  // If a previous runner died after committing packets but before integrating
  // them (or after integrating but before landing), finish that work now.
  let postIntegrate = null;
  let postLand = null;
  const latest = readSprintRecord(id, { dir, env });
  const latestMethod = latest?.modeSnapshot?.method ?? latest?.modePlugin?.method ?? null;
  const awaiting = (latest?.packets ?? []).filter((p) => (
    !isStagedIncompletePacket(p, latestMethod)
    && (
      p.status === "awaiting_integration"
      || p.status === "merge_conflict"
      || (p.status === "verify_failed" && !hasBlockingGateFailures(p))
    )
  ) && p.branch && p.commitSha);
  if (autoIntegrate && awaiting.length) {
    const integrateOut = await runIntegrate({ flags: { ...flags, id, "auto-integrate": autoIntegrate }, deps });
    postIntegrate = { integrated: integrateOut.integrated, results: integrateOut.results };
    if (autoLand && !result?.landFailedThisRun) {
      const afterIntegrate = readSprintRecord(id, { dir, env });
      const anyIntegrated = (afterIntegrate?.packets ?? []).some((p) => p.status === "integrated" && !p.landedAt);
      if (anyIntegrated && hasNewUnlandedSinceLandFailure(afterIntegrate)) {
        try {
          const landOut = await runLand({ flags: { ...flags, id, remote: landRemote }, deps });
          postLand = { head: landOut.head, remote: landOut.remote, pushed: landOut.pushed };
        } catch (err) {
          postLand = { error: String(err?.message ?? err) };
        }
      }
    }
  } else if (autoLand && result && !result.systemicPause && !result.lowDisk && !result.landFailedThisRun) {
    const afterRun = readSprintRecord(id, { dir, env });
    if (afterRun?.packets?.some((p) => p.status === "integrated" && !p.landedAt) && hasNewUnlandedSinceLandFailure(afterRun)) {
      try {
        const landOut = await runLand({ flags: { ...flags, id, remote: landRemote }, deps });
        postLand = { head: landOut.head, remote: landOut.remote, pushed: landOut.pushed };
      } catch (err) {
        postLand = { error: String(err?.message ?? err) };
      }
    }
  }
  const finalRecord = readSprintRecord(id, { dir, env });
  const finalName = finalRecord ? resolveSprintName(finalRecord) : null;
  return {
    ...result,
    mode: "loop",
    devMode: finalRecord?.mode ?? null,
    sprintId: id,
    name: finalName?.name ?? null,
    nameSource: finalName?.source ?? null,
    planned: plan?.stats ?? null,
    reusedPlan: Boolean(existing),
    stats: finalRecord?.stats ?? result.stats,
    postIntegrate,
    postLand,
  };
}

export async function sprintMain(argv = [], deps = {}) {
  const log = deps.log ?? ((line) => console.log(line));
  const logError = deps.logError ?? ((line) => console.error(line));
  try {
    const { flags, positional } = parseSprintArgs(argv);
    const cmd = String(positional[0] ?? (flags.help ? "help" : "")).trim();
    if (!cmd || cmd === "help" || flags.help) {
      outputJson({ ok: true, usage: USAGE }, log);
      return 0;
    }
    if (positional.length > 1) throw Object.assign(new Error("unexpected positional arguments for sprint " + cmd), { code: "USAGE" });
    let result;
    if (cmd === "plan") result = runPlan({ flags, deps });
    else if (cmd === "list") result = runList({ flags });
    else if (cmd === "show") result = runShow({ flags });
    else if (cmd === "status") result = runStatus({ flags });
    else if (cmd === "run") result = await runRun({ flags, deps });
    else if (cmd === "loop") result = await runLoop({ flags, deps });
    else if (cmd === "recover") result = runRecover({ flags });
    else if (cmd === "cleanup") result = runCleanup({ flags });
    else if (cmd === "approve") result = await runApprove({ flags, deps });
    else if (cmd === "owner") result = runOwner({ flags });
    else if (cmd === "notify") result = await runNotify({ flags, deps });
    else if (cmd === "reopen") result = runReopen({ flags });
    else if (cmd === "stage-override") result = runStageOverride({ flags });
    else if (cmd === "document-migrate") result = runDocumentMigrate({ flags });
    else if (cmd === "close-packet") result = runClosePacket({ flags });
    else if (cmd === "waive-document") result = runWaiveDocument({ flags });
    else if (cmd === "judge") result = await runJudge({ flags, deps });
    else if (cmd === "integrate") result = await runIntegrate({ flags, deps });
    else if (cmd === "land") result = await runLand({ flags, deps });
    else throw Object.assign(new Error("unknown sprint subcommand: " + cmd), { code: "USAGE" });
    outputJson(result, log);
    return result.ok === false ? 1 : 0;
  } catch (err) {
    logError(JSON.stringify(formatError(err)));
    return err?.code === "USAGE" ? 2 : 1;
  }
}

export default { sprintMain };
