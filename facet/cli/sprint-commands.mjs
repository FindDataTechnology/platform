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
import { scanDomainPatternGaps } from "../../lib/domain-pattern-gap-scanner.js";
import { facetHarnessName } from "../../lib/harness-alias.js";
import { resolveSlotTarget, resolveSprintCapacityLimit } from "../../lib/tide-concurrency.js";
import { withTideAcpStartupTimeout } from "../../lib/tide-acp-env.js";
import { listDevModes, loadDevModeSnapshot, resolveDevModeSelection, summarizeDevMode } from "../../lib/development-modes.js";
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
import { recordStageOverride } from "../../lib/development-stage-overrides.js";
import { migratePacketDocuments } from "../../lib/development-document-upgrade.js";
import { acquireGlobalSlot, resolveDispatchDir as resolveSlotDispatchDir, withLandLock } from "../../lib/tide-slot-pool.js";
import { readWorkstream, claimCandidates, normalizeRecoveryPolicy } from "../../lib/tide-workstreams.js";
import { resolveGovernance } from "../../lib/workflow-templates.js";
import {
  transitionPacketWorkflow,
  transitionStageWorkflow,
  stageCompletionEvidence,
  evaluatePreflight,
} from "../../lib/tide-workflow-state.js";
import {
  acquireLease,
  releaseLease,
  markLeaseTerminal,
  sweepOrphanLeases,
  leaseSweepSummary,
} from "../../lib/tide-worktree-lease.js";
import { gcMergedWorktrees } from "../../lib/tide-worktree-gc.js";
import {
  runLocalCi,
  runGithubActionsCi,
  appendCiRun,
  recordReleaseApproval,
  evaluateReleaseGate,
  summarizeReleaseState,
  integrationHeadSha,
  integrationWorktreeDir,
} from "../../lib/tide-ci-release.js";
import { resolveCentralVerify, runCentralVerify } from "../../lib/sprint-central-verify.js";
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
  failureInfoOfPacket,
} from "../../lib/facet-sprint.js";
import { classifyHarnessFailure } from "../../lib/harness-failure-profiles.js";

const BOOLEAN_FLAGS = new Set(["json", "help", "dry-run", "include-changes", "include-planned", "retry-failed", "force", "no-blueprints", "no-changes", "no-domain-patterns", "auto-integrate", "no-auto-integrate", "auto-land", "no-auto-land", "no-auto-verify", "no-auto-cleanup", "no-push", "revoke", "no-history", "all-sprints", "clear", "write", "fill", "approve", "reset", "observe", "land", "all", "prune-branches", "apply", "include-dirty"]);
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
// 心跳落盘节流（1 个 loop 进程内所有 worker 共享）：见 heartbeat() 处注释。
let lastSprintHeartbeatPersistAt = 0;

function governanceOfSprint(sprint, env = process.env) {
  const existing = sprint?.modeSnapshot?.governance ?? sprint?.modePlugin?.governance ?? null;
  if (existing && existing.schema && existing.invariants) return existing;
  const strategy = sprint?.modeSnapshot?.orchestration?.strategy ?? sprint?.modePlugin?.orchestration?.strategy ?? "batch";
  const resolved = resolveGovernance({ governance: existing ?? null, strategy, repoRoot: sprint?.repoRoot ?? null, env, modeId: sprint?.mode ?? null });
  return resolved.ok ? resolved.governance : null;
}

function dispatchDirOf(sprint, env = process.env) {
  return sprint?.dispatchDir || resolveSlotDispatchDir(env);
}

function runIdOf(sprint) {
  return sprint?.runId || sprint?.sprintId || "sprint";
}

function ensureWorktreeLease({ sprint, env = process.env, worktree, packetId = null, kind = "packet", branch = null, metadata = null }) {
  const governance = governanceOfSprint(sprint, env);
  const dispatchDir = dispatchDirOf(sprint, env);
  const lease = acquireLease({
    dispatchDir,
    repoRoot: sprint.repoRoot,
    worktree,
    branch,
    runId: runIdOf(sprint),
    workstreamId: sprint.workstreamId ?? null,
    packetId,
    kind,
    ownerPid: process.pid,
    maxPerRun: governance?.worktree?.maxPerRun ?? null,
    env,
    metadata,
  });
  return { lease, dispatchDir };
}

function releasePacketLease({ sprint = null, packet = null, env = process.env, markTerminal = false } = {}) {
  const dispatchDir = packet?.leaseStoreDir || sprint?.dispatchDir || resolveSlotDispatchDir(env);
  const leaseId = packet?.worktreeLeaseId || null;
  const worktree = packet?.worktree || null;
  try {
    if (markTerminal) markLeaseTerminal({ dispatchDir, leaseId, worktree, packetId: packet?.id ?? null, runId: sprint ? runIdOf(sprint) : null });
    releaseLease({ dispatchDir, leaseId, worktree, packetId: packet?.id ?? null, runId: sprint ? runIdOf(sprint) : null });
    if (packet) packet.worktreeLeaseReleasedAt = Date.now();
    return true;
  } catch {
    return false;
  }
}

const USAGE = [
  "facet mode recommend [--goal \"...\"] [--repo .] [--sprint-dir dir] [--no-history] [--json]",
  "facet sprint plan --repo . [--mode fast-sprint|recommend|none] [--goal \"...\"] [--limit 18] [--capacity 18] [--blueprint name] [--domain d] [--include-changes] [--include-planned] [--retry-failed] [--id id] [--name label] [--dir dir] [--out sprint.json]",
  "facet sprint list [--dir dir]",
  "facet sprint show --id sprintId [--dir dir]",
  "facet sprint run --id sprintId [--capacity 1..TIDE_SLOT_TARGET] [--harness doubao-acp] [--only pkt-001,pkt-002] [--force] [--auto-integrate] [--packet-verify-command '...'] [--verify-command '...'] [--timeout-ms 1800000] [--dir dir]",
  "facet sprint loop [--repo .] [--mode fast-sprint|recommend|none] [--limit 200] [--capacity 18] [--harness doubao-acp] [--id id] [--name label] [--include-changes] [--include-planned] [--retry-failed] [--no-auto-integrate] [--no-auto-verify] [--no-auto-cleanup] [--verify-command '...'] [--dir dir]",
  "facet sprint status --id sprintId [--dir dir]",
  "facet sprint recover --id sprintId [--reset] [--dir dir]",
  "facet sprint cleanup --id sprintId [--dir dir] [--prune-branches]",
  "facet sprint cleanup --all-sprints [--dir dir] [--prune-branches]",
  "facet sprint worktree sweep [--json]",
  "facet sprint worktree gc [--root dir] [--older-than-days 7] [--apply] [--include-dirty] [--protect path[:path]] [--backup-dir dir] [--json]",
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
  "facet sprint ci --id sprintId [--provider github-actions|local] [--workflow file] [--remote origin] [--verify-command '...'] [--dir dir]",
  "facet sprint release --id sprintId --approve --by <name> [--note text] [--check] [--land] [--remote gitee] [--dir dir]",
  "facet sprint land --id sprintId [--remote gitee] [--dir dir]   # requires passed batch CI + recorded release approval",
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
    // spawnSync kills the child on timeout: status null + signal set. That is a
    // machine-pressure failure, not git's own verdict ("conflict"), so callers
    // must not confuse the two.
    timedOut: Boolean(out.error && out.error.code === "ETIMEDOUT") || (out.status === null && Boolean(out.signal)),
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

// Single place that turns packet states into the sprint lifecycle status. Both
// the runner and `close-packet` settle through it, so a sprint cannot stay
// "partially_integrated" only because no further run happened after its last
// packet reached a terminal state.
function settleSprintStatus(sprint, { lowDisk = false, systemicPause = null } = {}) {
  const by = sprint.stats?.byStatus ?? summarizeSprintPackets(sprint.packets).byStatus;
  const live = ["queued", "running", "interrupted", "failed", "blocked", "no_changes", "merge_conflict", "verify_failed"].some((status) => by[status]);
  if (lowDisk) sprint.status = "paused_low_disk";
  else if (systemicPause) sprint.status = "paused_systemic_acp";
  else if (by.awaiting_integration) sprint.status = "awaiting_integration";
  else if (live) sprint.status = "partially_integrated";
  else if (sprint.integration?.lastLandError && hasUnlandedIntegratedPackets(sprint)) sprint.status = "partially_integrated";
  else sprint.status = "integrated";
  return sprint.status;
}

// A queued packet may be retired only when its change is no longer open in the
// repo; otherwise the honest move is to run it, not to close it.
function openChangeDirForPacket(sprint, packet) {
  const changeId = String(packet?.changeId ?? "").trim();
  const repoRoot = String(sprint?.repoRoot ?? "").trim();
  if (!changeId || !repoRoot) return null;
  const changeDir = path.join(repoRoot, "openspec", "changes", changeId);
  return fs.existsSync(changeDir) ? changeDir : null;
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

// workstream 的 modeSnapshot 是创建时的快照。mode.json 改了执行参数（如
// execution.timeoutMs 30min→60min，2027-01-01 b032567f3c）之后，老的 workstream
// 会一直钉在旧快照上：之后 plan 出来的 sprint 继承的 modeSnapshot 还是旧值
// （2027-01-02 实测：workstream 快照 timeoutMs=1800000，仓里 mode.json 已经是
// 3600000，16 个包 30 分钟到点全被杀掉）。快照只需要保证「同一个 sprint 从 plan
// 到执行结束」配置不变；跨 sprint 重新 plan 时按当前 mode 定义刷新。
function refreshPinnedModeSnapshot(pinned, repo, env) {
  if (!pinned || typeof pinned !== "object" || !pinned.id) return pinned;
  try {
    const current = loadDevModeSnapshot(pinned.id, { repoRoot: repo, env });
    if (current?.digest && pinned.digest && current.digest !== pinned.digest) return current;
  } catch { /* 读不到当前定义就退回旧快照 */ }
  return pinned;
}

function resolveModeForPlan(flags, repo, { env = process.env, sprintId = null } = {}) {
  if (flags._modeSnapshot) return { snapshot: refreshPinnedModeSnapshot(flags._modeSnapshot, repo, env), recommendation: null, experiment: null };
  const explicit = flags.mode === undefined ? "" : String(flags.mode).trim();
  if (explicit === "none") return { snapshot: null, recommendation: null, experiment: null, selection: { source: "explicit-none", id: null } };
  const selection = resolveDevModeSelection({ explicit, repoRoot: repo, env });
  if (selection.source === "explicit-none") return { snapshot: null, recommendation: null, experiment: null, selection };
  let id = selection.id;
  let recommendation = null;
  let experiment = null;
  if (explicit === "recommend" || explicit === "auto" || selection.source === "auto") {
    recommendation = null;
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
  if (!id) return { snapshot: null, recommendation, experiment, selection };
  try {
    const snapshot = loadDevModeSnapshot(id, { repoRoot: repo, env });
    return { snapshot, recommendation, experiment, selection: { ...selection, id, resolvedId: snapshot.id } };
  } catch (err) {
    if (!explicit && selection.source !== "explicit" && err?.code === "DEV_MODE_NOT_FOUND") {
      return { snapshot: null, recommendation, experiment, selection };
    }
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
  // An adopted existing project repo pins a domain pattern in
  // `domain-pattern.yaml` and has no openspec/blueprints: its gaps are the
  // rollout audit gaps (pending modules / missing platform bindings). Feed
  // them in as candidates so the same orchestration-solution mode shapes
  // project repos, not just this repository's own domains.
  const domainPatternsEnabled = !flags["no-domain-patterns"]
    && (fs.existsSync(path.join(repo, "domain-pattern.yaml")) || modeSources.has("domain-patterns"));
  const domainPatternScan = domainPatternsEnabled
    ? scanDomainPatternGaps({ repoRoot: repo, excludeIds, limit: 200 })
    : null;
  const blueprintIndex = loadBlueprintIndex(repo);
  let planCandidates = [...scan.candidates, ...(domainPatternScan?.candidates ?? [])];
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
    scanStats: domainPatternScan ? { ...scan.stats, domainPatterns: domainPatternScan.stats } : scan.stats,
    filters: domainPatternScan ? { ...scan.filters, domainPatterns: true } : scan.filters,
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
    sprint.orchestration = modeSnapshot?.orchestration ?? workstream.modeSnapshot?.orchestration ?? null;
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
    scan: domainPatternScan ? { ...scan.stats, domainPatterns: domainPatternScan.stats } : scan.stats,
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
    release: summarizeReleaseState(record, governanceOfSprint(record, process.env)),
    packetLeases: record.integrationLease ?? null,
    packets: record.packets,
  };
}

// 工作树根目录 .git 链接有效吗：工作树里 .git 是文件（`gitdir: <repo>/.git/worktrees/<name>`），
// 主仓里是目录。纯 fs 判定，不起 git 子进程。
function gitLinkPointsSomewhere(dir) {
  try {
    const gitPath = path.join(dir, ".git");
    const st = fs.statSync(gitPath);
    if (st.isDirectory()) return true;
    const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(gitPath, "utf8"));
    return Boolean(m && fs.existsSync(path.resolve(dir, m[1].trim())));
  } catch { return false; }
}

function isInsideWorktree(dir) {
  if (!dir || !fs.existsSync(dir)) return false;
  // 先走纯 fs 快路：以前每次都 spawnSync git rev-parse（15s 超时）。39k 文件仓库 +
  // 高负载时一次调用能慢到超时 → 被误判成「不在工作树里」→ 好的工作树被 git worktree
  // remove 拆掉重建（2027-01-02 05:55Z 实测 pkt-032）；18 路派发还会在主线程串行阻塞。
  if (gitLinkPointsSomewhere(dir)) return true;
  return tryGit(dir, ["rev-parse", "--is-inside-work-tree"]) === "true";
}

function appendWorktreeExcludes(worktree, patterns = []) {
  try {
    const wanted = patterns.map((p) => String(p ?? "").trim()).filter(Boolean);
    if (!wanted.length) return false;
    const rel = (tryGit(worktree, ["rev-parse", "--git-path", "info/exclude"]) || "").trim();
    if (!rel) return false;
    const excludePath = path.isAbsolute(rel) ? rel : path.resolve(worktree, rel);
    fs.mkdirSync(path.dirname(excludePath), { recursive: true });
    const existing = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, "utf8") : "";
    const lines = existing.split(/\r?\n/);
    const missing = wanted.filter((name) => !lines.includes(name));
    if (missing.length) {
      const prefix = existing && !existing.endsWith("\n") ? `${existing}\n` : existing;
      fs.writeFileSync(excludePath, `${prefix}${missing.join("\n")}\n`, "utf8");
    }
    return true;
  } catch { return false; }
}

function excludeRuntimeNoise(worktree) {
  appendWorktreeExcludes(worktree, [...NOISE_PATHS]);
}

function seedBuiltinObjects(worktree) {
  try {
    const objectsRoot = path.join(worktree, "objects");
    if (fs.existsSync(path.join(objectsRoot, "registry", "index.json"))) return;
    const builtinRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../objects");
    if (!fs.existsSync(path.join(builtinRoot, "registry", "index.json"))) return;
    fs.mkdirSync(objectsRoot, { recursive: true });
    const seeded = [];
    for (const sub of ["templates", "registry"]) {
      const src = path.join(builtinRoot, sub);
      const dest = path.join(objectsRoot, sub);
      if (!fs.existsSync(src)) continue;
      if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
      fs.cpSync(src, dest, { recursive: true });
      seeded.push(`objects/${sub}/`);
    }
    appendWorktreeExcludes(worktree, seeded);
  } catch { /* built-in object templates are optional for file-only modes */ }
}

function canonicalTreePath(p) {
  const abs = path.resolve(String(p));
  try { return fs.realpathSync(abs); } catch { /* path may be gone */ }
  try { return path.join(fs.realpathSync(path.dirname(abs)), path.basename(abs)); } catch { return abs; }
}

// A prior cleanup may have deleted a worktree directory while leaving its
// registration behind under <git-common-dir>/worktrees (and, in the worst
// case, a `locked` marker next to it). `git worktree prune` deliberately skips
// locked entries, so every later `git worktree add` for the same path fails
// with "is a missing but already registered worktree" and the packet can never
// run again. Clear only registrations whose checkout is already gone.
const worktreeAdminRootCache = new Map();

function clearStaleWorktreeRegistration({ repo, worktree }) {
  const target = path.resolve(String(worktree ?? ""));
  if (!repo || !worktree || fs.existsSync(target)) return 0;
  const cacheKey = path.resolve(repo);
  let adminRoot = worktreeAdminRootCache.get(cacheKey);
  if (!adminRoot) {
    const commonRaw = tryGit(repo, ["rev-parse", "--git-common-dir"], { timeout: 15000 });
    if (!commonRaw) return 0;
    adminRoot = path.join(path.resolve(repo, commonRaw), "worktrees");
    worktreeAdminRootCache.set(cacheKey, adminRoot);
  }
  let names = [];
  try { names = fs.readdirSync(adminRoot); } catch { return 0; }
  const targetKey = canonicalTreePath(target);
  let cleared = 0;
  for (const name of names) {
    const admin = path.join(adminRoot, name);
    let gitdirRaw = "";
    try { gitdirRaw = fs.readFileSync(path.join(admin, "gitdir"), "utf8").trim(); } catch { continue; }
    if (!gitdirRaw) continue;
    const gitdirAbs = path.resolve(admin, gitdirRaw);
    const registered = path.basename(gitdirAbs) === ".git" ? path.dirname(gitdirAbs) : gitdirAbs;
    if (canonicalTreePath(registered) !== targetKey) continue;
    try { fs.rmSync(path.join(admin, "locked"), { force: true }); } catch { /* ignore */ }
    try { fs.rmSync(admin, { recursive: true, force: true }); cleared += 1; } catch { /* ignore */ }
  }
  if (cleared > 0) tryGit(repo, ["worktree", "prune"], { timeout: 30000 });
  return cleared;
}

function isStaleWorktreeRegistrationError(text) {
  return /is a missing but already registered worktree|is a missing but locked worktree|already registered worktree/i.test(String(text ?? ""));
}

// 并发建/删 worktree 时 git 会去读别的 worktree 的 admin 元数据
// （`.git/worktrees/<other>/commondir`）。如果那个 worktree 正在被回收，读失败会让
// `git worktree add` 直接报 "failed to read .git/worktrees/.../commondir"——这是竞态，
// 不是这个包自己的问题。2027-01-02 18 槽位实测：pkt-002 因此被判 failed。
function isWorktreeAdminRaceError(text) {
  return /failed to read .*\.git\/worktrees\/|failed to read \.git\/worktrees\/|commondir/i.test(String(text ?? ""));
}

function sleepSyncMs(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* ignore */ }
}

function ensureWorktree({ repo, baseRef, worktree, label = "packet" }) {
  if (isInsideWorktree(worktree)) {
    excludeRuntimeNoise(worktree);
    seedBuiltinObjects(worktree);
    return { created: false, worktree };
  }
  if (fs.existsSync(worktree)) {
    tryGit(repo, ["worktree", "remove", "--force", worktree], { timeout: 30000 });
    fs.rmSync(worktree, { recursive: true, force: true });
    try { clearStaleWorktreeRegistration({ repo, worktree }); } catch { /* ignore */ }
  }
  fs.mkdirSync(path.dirname(worktree), { recursive: true });
  const addWorktree = () => spawnSync("git", ["-C", repo, "worktree", "add", "--detach", worktree, baseRef], {
    encoding: "utf8",
    timeout: 180000,
    maxBuffer: 8 * 1024 * 1024,
  });
  let out = addWorktree();
  if (out.status !== 0 && isStaleWorktreeRegistrationError(`${out.stderr || ""}\n${out.stdout || ""}`) && clearStaleWorktreeRegistration({ repo, worktree }) > 0) {
    out = addWorktree();
  }
  for (let attempt = 1; out.status !== 0 && attempt <= 3 && isWorktreeAdminRaceError(`${out.stderr || ""}\n${out.stdout || ""}`); attempt += 1) {
    sleepSyncMs(300 * attempt);
    try { tryGit(repo, ["worktree", "prune"], { timeout: 30000 }); } catch { /* ignore */ }
    out = addWorktree();
  }
  if (out.status !== 0) {
    throw Object.assign(new Error(`worktree add failed for ${label}: ` + String((out.stderr || out.stdout || "")).trim().slice(-500)), { code: "SPRINT_WORKTREE_FAILED" });
  }
  excludeRuntimeNoise(worktree);
  seedBuiltinObjects(worktree);
  return { created: true, worktree };
}

async function isInsideWorktreeAsync(dir) {
  if (!dir || !fs.existsSync(dir)) return false;
  if (gitLinkPointsSomewhere(dir)) return true;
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
  try { clearStaleWorktreeRegistration({ repo, worktree }); } catch { /* ignore */ }
  await gitAsync(repo, ["worktree", "prune"], { timeout: 30000 });
  return { ok: !fs.existsSync(worktree), removed: true };
}

async function ensureWorktreeAsync({ repo, baseRef, worktree, label = "packet", timeoutMs = 300000 }) {
  if (await isInsideWorktreeAsync(worktree)) {
    excludeRuntimeNoise(worktree);
    seedBuiltinObjects(worktree);
    return { created: false, worktree };
  }
  if (fs.existsSync(worktree)) await removeWorktreeAsync({ repo, worktree, timeoutMs: 30000 });
  await fs.promises.mkdir(path.dirname(worktree), { recursive: true });
  const addWorktree = () => gitAsync(repo, ["worktree", "add", "--detach", worktree, baseRef], { timeout: timeoutMs });
  let out = await addWorktree();
  if (!out.ok && isStaleWorktreeRegistrationError(`${out.stderr || ""}\n${out.stdout || ""}`) && clearStaleWorktreeRegistration({ repo, worktree }) > 0) {
    out = await addWorktree();
  }
  for (let attempt = 1; !out.ok && attempt <= 3 && isWorktreeAdminRaceError(`${out.stderr || ""}\n${out.stdout || ""}`); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 300 * attempt));
    await gitAsync(repo, ["worktree", "prune"], { timeout: 30000 });
    out = await addWorktree();
  }
  if (!out.ok) {
    throw Object.assign(new Error(`worktree add failed for ${label}: ` + String(out.stderr || out.stdout || out.error || "timeout").trim().slice(-500)), { code: "SPRINT_WORKTREE_FAILED" });
  }
  excludeRuntimeNoise(worktree);
  seedBuiltinObjects(worktree);
  return { created: true, worktree };
}

// 中断恢复的第二道保险：如果上一轮 runner 崩溃后 worktree 已被孤儿租约清理
// 删掉（或本来就丢失），重新建 worktree 时不能从 sprint.baseSha 裸起——那会
// 丢掉上一轮已经写好的文件，再让 ACP 会话「继续」就是对着空树重做。优先按
// WIP 快照 / 最近 stage 提交 / packet 提交 / packet 分支恢复出当时的工作树。
async function resolvePacketRestoreRef({ sprint, packet }) {
  const candidates = [];
  if (packet?.wipSnapshot?.sha) candidates.push({ ref: packet.wipSnapshot.sha, source: "wipSnapshot" });
  const stages = Array.isArray(packet?.stageResults) ? [...packet.stageResults].reverse() : [];
  for (const stage of stages) {
    if (stage?.commitSha) { candidates.push({ ref: stage.commitSha, source: "stageCommit" }); break; }
  }
  if (packet?.commitSha) candidates.push({ ref: packet.commitSha, source: "packetCommit" });
  if (packet?.branch) candidates.push({ ref: `refs/heads/${packet.branch}`, source: "packetBranch" });
  for (const candidate of candidates) {
    const sha = await tryGitAsync(sprint.repoRoot, ["rev-parse", "--verify", `${candidate.ref}^{commit}`], { timeout: 30000 });
    if (sha) return { ...candidate, sha: sha.trim() };
  }
  return { ref: sprint.baseSha, source: "base" };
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
    try { clearStaleWorktreeRegistration({ repo: sprint.repoRoot, worktree: wt }); } catch { /* ignore */ }
    packet.worktreeRemovedAt = packet.worktreeRemovedAt || Date.now();
    releasePacketLease({ sprint, packet: { ...packet, worktree: wt }, markTerminal: true });
    return false;
  }
  const r = spawnSync("git", ["-C", sprint.repoRoot, "worktree", "remove", "--force", wt], { encoding: "utf8", timeout: 120000, maxBuffer: 8 * 1024 * 1024 });
  if (r.status !== 0) {
    try { fs.rmSync(wt, { recursive: true, force: true }); } catch { return false; }
    try { clearStaleWorktreeRegistration({ repo: sprint.repoRoot, worktree: wt }); } catch { /* ignore */ }
    tryGit(sprint.repoRoot, ["worktree", "prune"], { timeout: 30000 });
  }
  packet.worktreeRemovedAt = Date.now();
  releasePacketLease({ sprint, packet: { ...packet, worktree: wt }, markTerminal: true });
  return true;
}

// 异步版 removePacketWorktree：runOnePacket 收尾（blocked / no_changes）时在事件循环里调用，
// 不能再用 spawnSync + fs.rmSync 把 loop 卡住（同 takePooledWorktree 的 rmSync 问题）。
async function removePacketWorktreeAsync({ sprint, packet }) {
  const wt = packet?.worktree;
  if (!wt || !sprint.worktreeRoot) return false;
  const root = path.resolve(sprint.worktreeRoot);
  if (!path.resolve(wt).startsWith(path.join(root, "workbenches") + path.sep)) return false;
  if (!fs.existsSync(wt)) {
    try { clearStaleWorktreeRegistration({ repo: sprint.repoRoot, worktree: wt }); } catch { /* ignore */ }
    packet.worktreeRemovedAt = packet.worktreeRemovedAt || Date.now();
    releasePacketLease({ sprint, packet: { ...packet, worktree: wt }, markTerminal: true });
    return false;
  }
  const r = await gitAsync(sprint.repoRoot, ["worktree", "remove", "--force", wt], { timeout: 120000 });
  if (!r.ok) {
    try { await fs.promises.rm(wt, { recursive: true, force: true, maxRetries: 0 }); } catch { return false; }
    try { clearStaleWorktreeRegistration({ repo: sprint.repoRoot, worktree: wt }); } catch { /* ignore */ }
    await gitAsync(sprint.repoRoot, ["worktree", "prune"], { timeout: 30000 });
  }
  packet.worktreeRemovedAt = Date.now();
  releasePacketLease({ sprint, packet: { ...packet, worktree: wt }, markTerminal: true });
  return true;
}

// Packet states whose worktree may still be needed to resume an interrupted /
// retried packet. Orphan-lease sweeps must keep these checkouts instead of
// deleting uncommitted WIP before the next runner re-attaches them.
const RESUMABLE_WORKTREE_STATUSES = new Set([
  "running",
  "queued",
  "interrupted",
  "verify_failed",
  "blocked",
  "needs_attention",
  "awaiting_integration",
  "merge_conflict",
  "failed",
]);

function resumableWorktreePaths(packets = []) {
  const paths = new Set();
  for (const packet of packets) {
    if (!packet?.worktree) continue;
    if (!RESUMABLE_WORKTREE_STATUSES.has(packet.status)) continue;
    paths.add(path.resolve(packet.worktree));
  }
  return paths;
}

// Release (without removing the directory) leases owned by a dead runner for
// resumable packets. `sweepOrphanLeases` skips released leases, so the worktree
// — including dirty files — survives into the runner that resumes the packet.
function releaseResumableWorktreeLeases(sprint, env = process.env) {
  let released = 0;
  for (const packet of sprint.packets) {
    if (!packet?.worktree) continue;
    if (!RESUMABLE_WORKTREE_STATUSES.has(packet.status)) continue;
    if (!fs.existsSync(packet.worktree)) continue;
    try {
      releasePacketLease({ sprint, packet, env });
      released += 1;
    } catch { /* best effort; keep the worktree protected via keepWorktrees too */ }
    packet.worktreeLeaseId = null;
    packet.leaseStoreDir = null;
  }
  return released;
}

function resetStaleRunningPackets(sprint, persist) {
  let reset = 0;
  for (const packet of sprint.packets) {
    if (packet.status !== "running") continue;
    const reason = "previous runner exited mid-session; will resume in the same session";
    try {
      transitionPacketWorkflow(packet, "interrupted", { actor: "runner", reason });
    } catch {
      packet.status = "interrupted";
      packet.workflowState = "interrupted";
    }
    packet.lastError = reason;
    packet.finishedAt = Date.now();
    if (!packet.sessionId && packet.worktree) packet.sessionId = readSessionFile(packet.worktree);
    // The old lease belonged to the dead runner (possibly already orphaned by
    // the supervisor). Clear it so runOnePacket re-acquires a fresh lease on
    // the preserved worktree instead of trusting a dead lease id.
    packet.worktreeLeaseId = null;
    packet.leaseStoreDir = null;
    reset += 1;
  }
  if (reset) {
    refreshSprintStats(sprint);
    persist();
  }
  return reset;
}

// 失败判定优先级（用户 2027-01-02）：先看 harness 自己的失败画像
// （lib/harness-failure-profiles.js，单 Harness / 单 ACP 通道的特异化行为），
// 命中就用画像的判定；没命中才落到通用表（classifySprintFailure，所有 harness
// 都适用的兜底）。所以下面三个 *AcpError 都带 harness 参数，且 harness 判定
// 永远优先于通用正则。
function isTransientAcpError(text, harness = null) {
  const verdict = classifyHarnessFailure(text, { harness });
  if (verdict.source === "harness") return verdict.kind === "transient" && !verdict.noInPacketRetry;
  return /MCP servers did not become ready in time|ACP Internal error|ACP "invalid argument"|ACP agent exited \(code \d+|ACP agent exited \(signal|Local execution is unavailable|SSE open failed|ECONNRESET|ECONNREFUSED|EPIPE|socket hang up|fetch failed|rate limit|too many requests|\b429\b|overloaded|temporarily unavailable|No space left on device/i.test(String(text ?? ""));
}

// Errors that indicate the local ACP runtime itself is broken for every
// session (e.g. Doubao CLI local storage full → `"invalid argument"` on
// session/new), not that one packet's task is bad. These must never burn a
// queued packet into `failed`: requeue the packet and trip a circuit breaker.
// harness_unavailable（画像判的「该 harness 运行时起不来」）同样只能 requeue。
function isSystemicAcpError(text, harness = null) {
  // Keep this aligned with classifySprintFailure's systemic bucket: errors like
  // `ACP session/new The requested permission mode is unavailable.` mean the
  // ACP runtime is broken for every session, so the packet must be requeued
  // (and counted toward the circuit breaker) rather than burned into `failed`.
  const verdict = classifyHarnessFailure(text, { harness });
  return verdict.kind === "systemic" || verdict.kind === "harness_unavailable";
}

function isImmediateSystemicAcpError(text) {
  return /ACP "invalid argument"/i.test(String(text ?? ""));
}

function markFailureClassification(packet, errorText, harness = null) {
  const info = classifyHarnessFailure(errorText, { harness });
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

// doubao-acp 专属：冷启动要排队过 ACP init 闸（18 槽串行 initialize +
// session/new|load，一轮 7–15 分钟）。这段时间不该吃工作包的工作预算，否则排在
// 闸后面的会话还没开始干活就被 turn 超时杀掉——2027-01-02 实测：16 个包 30 分钟
// 到点全灭、零文件改动（闸里就等了 4–10 分钟，initialize/session 建好之后只剩
// 20 分钟不到）。会话一旦建好，facet 会把 agent 会话 id 写进
// `<worktree>/.facet-acp-sessions.json`（mtime 晚于本次 spawn），看到它就把计时
// 器重置成一个完整的 timeoutMs。会话始终建不起来时，原来的 timeoutMs 仍然兜底。
export function spawnFacetTurn({ facetScript, args, cwd, timeoutMs, env = process.env, readyMarker = null, readySince = 0 }) {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let exitInfo = null;
    let exitFallback = null;
    let timeoutFallback = null;
    const child = spawn(process.execPath, [facetScript, ...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let timer = null;
    let readyPoll = null;
    const stopTimers = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      if (readyPoll) { clearInterval(readyPoll); readyPoll = null; }
      if (exitFallback) { clearTimeout(exitFallback); exitFallback = null; }
      if (timeoutFallback) { clearTimeout(timeoutFallback); timeoutFallback = null; }
    };
    const armTimeout = (ms) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        try { child.kill("SIGTERM"); } catch { /* ignore */ }
        setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* ignore */ } }, 5000).unref?.();
        // Last-resort settlement: even if a grandchild inherited stdout/stderr
        // (so Node never emits `close`), never leak the slot forever.
        if (timeoutFallback) clearTimeout(timeoutFallback);
        timeoutFallback = setTimeout(() => finalize(exitInfo?.code ?? null, exitInfo?.signal ?? "SIGKILL"), 7000);
        timeoutFallback.unref?.();
      }, ms);
      timer.unref?.();
    };
    const settle = (payload) => {
      if (settled) return;
      settled = true;
      stopTimers();
      // Release pipe handles so an inherited fd held by a background grandchild
      // cannot pin this child's slot after the chat process itself has exited.
      try { child.stdout?.destroy(); } catch { /* ignore */ }
      try { child.stderr?.destroy(); } catch { /* ignore */ }
      resolve(payload);
    };
    const finalize = (code, signal) => {
      if (settled) return;
      let result = null;
      const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        try {
          const parsed = JSON.parse(lines[i]);
          if (parsed && typeof parsed === "object") { result = parsed; break; }
        } catch { /* not JSON line */ }
      }
      const ok = code === 0 && Boolean(result) && result.ok !== false;
      settle({ ok, result, stdout, stderr, timedOut, exitCode: code ?? null, exitSignal: signal ?? null });
    };
    armTimeout(timeoutMs);
    if (readyMarker) {
      readyPoll = setInterval(() => {
        try {
          if (fs.statSync(readyMarker).mtimeMs >= readySince - 1000) {
            clearInterval(readyPoll);
            readyPoll = null;
            armTimeout(timeoutMs);
          }
        } catch { /* session not established yet */ }
      }, 1000);
      readyPoll.unref?.();
    }
    child.stdout.on("data", (d) => { stdout += d.toString(); if (stdout.length > 32 * 1024 * 1024) stdout = stdout.slice(-16 * 1024 * 1024); });
    child.stderr.on("data", (d) => { stderr += d.toString(); if (stderr.length > 32 * 1024 * 1024) stderr = stderr.slice(-16 * 1024 * 1024); });
    child.on("error", (err) => {
      settle({ ok: false, result: null, stdout, stderr: stderr + "\n" + (err?.message ?? err), timedOut: false, exitCode: null, exitSignal: null });
    });
    child.on("exit", (code, signal) => {
      exitInfo = { code: code ?? null, signal: signal ?? null };
      if (settled) return;
      // `close` waits for every pipe holder; a shared daemon that inherited
      // stdout/stderr can keep it from ever firing after the chat exits. Give
      // buffered output a short drain window, then settle from `exit`.
      if (exitFallback) return;
      exitFallback = setTimeout(() => finalize(exitInfo.code, exitInfo.signal), 1500);
      exitFallback.unref?.();
    });
    child.on("close", (code, signal) => finalize(code, signal));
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
  const childEnv = withTideAcpStartupTimeout(env);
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
  const out = await spawnFacetTurn({
    facetScript: script, args, cwd: sprint.repoRoot, timeoutMs, env: childEnv,
    // ACP init 闸里排队的时间不算工作预算：会话建好后 .facet-acp-sessions.json 被写新，计时器重置。
    readyMarker: packet.worktree ? path.join(packet.worktree, ".facet-acp-sessions.json") : null,
    readySince: Date.now(),
  });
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

// Long-running packets run 30-60 minutes inside their own worktree. When a turn
// stops badly (SSE drop, timeout, quota exhaustion) or the runner throws, the
// agent's uncommitted work would be lost the moment the worktree is swept as an
// orphan lease (observed 2027-01-01: three failed packets lost their worktrees
// after a runner restart). Snapshot the dirty tree into a `wip/<run>/<packet>`
// branch before the packet is marked failed/interrupted so a later retry, or a
// human, can always recover it.
// 同步 spawnSync 版本在 39k 文件的大仓上每条 git 命令 4–10s（git status 实测
// 9.4s），会卡住整个 loop 的事件循环：一波 12 个超时包仅快照就要 6+ 分钟才落完
// 账，期间所有 worker 的退出/定时器全被推迟（2027-01-02 实测超时漂移 31→39 分钟）。
// 改走异步子进程（gitAsync），git 依旧慢，但不再阻塞其它 worker。
async function snapshotPacketWorktree({ sprint, packet, reason = "" }) {
  const wt = packet?.worktree;
  if (!wt || !fs.existsSync(wt)) return null;
  const statusOut = await gitAsync(wt, ["status", "--porcelain"], { timeout: 60000 });
  if (!statusOut.ok) return null;
  const dirty = statusOut.stdout.split(/\r?\n/).filter(Boolean).map((line) => line.slice(3).trim()).filter((f) => f && !NOISE_PATHS.has(f));
  if (!dirty.length) return null;
  await gitAsync(wt, ["checkout", "--", ".facet-acp-sessions.json"]);
  const add = await gitAsync(wt, ["add", "-A"], { timeout: 180000 });
  if (!add.ok) return null;
  const staged = await tryGitAsync(wt, ["diff", "--cached", "--name-only"], { timeout: 60000 });
  if (!staged) return null;
  const files = staged.split(/\r?\n/).filter(Boolean);
  const msg = `wip(${sprint.sprintId}/${packet.id}): 在途工作快照（未验收）`;
  const commit = await gitAsync(wt, ["-c", "user.name=Tide Sprint", "-c", "user.email=tide-sprint@local", "commit", "-m", msg], { timeout: 180000 });
  if (!commit.ok) return null;
  const sha = await tryGitAsync(wt, ["rev-parse", "HEAD"], { timeout: 60000 });
  if (!sha) return null;
  const branch = `wip/${sprint.sprintId}/${packet.id}`;
  const ref = await gitAsync(sprint.repoRoot, ["branch", "-f", branch, sha], { timeout: 60000 });
  return { branch: ref.ok ? branch : null, sha, files: files.length, reason: String(reason ?? "").slice(0, 120), at: Date.now() };
}

// 一个包的真实 diff 基准。优先用建 worktree 时记下的 packet.baseSha；恢复/老记录
// 上该字段可能缺失，此时退回 `merge-base(sprint.baseSha, HEAD)`——worktree 分支正是
// 从那儿分出来的。直接拿 sprint.baseSha 做基准会把"建 worktree 之前别人合入的历史"
// 全算成本包改动：2027-01-02 实测每个包 7048 个文件 → 误派 architecture_changed，
// 逼所有包写 architecture-impact 文档，3 个包因此 verify_failed。
// 包的分支是从"当时的 integration/main HEAD"分出来的，不是从 sprint.baseSha 分出来的：
// `merge-base(sprint.baseSha, HEAD)` 会一路退回最老公共祖先（sprint.baseSha 自己就是祖先），
// 于是又变回"整个仓库都算本包改动"。要跟当前 integration 分支（没有就跟 repo HEAD）求
// merge-base，那才是这棵树真正的分叉点。
function packetDiffFallbackRef(sprint) {
  const repo = sprint?.repoRoot;
  if (!repo) return null;
  const branch = sprint.sprintId ? sprintIntegrationBranch(sprint.sprintId) : null;
  if (branch) {
    const sha = tryGit(repo, ["rev-parse", "--verify", `refs/heads/${branch}`]);
    if (sha) return sha;
  }
  return tryGit(repo, ["rev-parse", "--verify", "HEAD"]);
}

export function packetDiffBase(wt, sprint, packet) {
  if (packet.baseSha) return packet.baseSha;
  const ref = packetDiffFallbackRef(sprint);
  if (ref) {
    const mb = tryGit(wt, ["merge-base", ref, "HEAD"]);
    if (mb) return mb;
  }
  return sprint.baseSha;
}

async function packetDiffBaseAsync(wt, sprint, packet) {
  if (packet.baseSha) return packet.baseSha;
  const repo = sprint?.repoRoot;
  let ref = null;
  if (repo) {
    const branch = sprint.sprintId ? sprintIntegrationBranch(sprint.sprintId) : null;
    if (branch) ref = await tryGitAsync(repo, ["rev-parse", "--verify", `refs/heads/${branch}`], { timeout: 60000 });
    if (!ref) ref = await tryGitAsync(repo, ["rev-parse", "--verify", "HEAD"], { timeout: 60000 });
  }
  if (ref) {
    const mb = await tryGitAsync(wt, ["merge-base", ref, "HEAD"], { timeout: 60000 });
    if (mb) return mb;
  }
  return sprint.baseSha;
}

export function commitPacketWorktree({ sprint, packet }) {
  const wt = packet.worktree;
  const baseSha = packetDiffBase(wt, sprint, packet);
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
  if (!branchCheckout.ok) {
    // The agent can leave the worktree on a detached HEAD (e.g. after subtree
    // merges or manual checkouts). Re-attach the packet branch by moving the
    // ref instead of a worktree checkout, which can fail on lock/file
    // contention. HEAD already holds the commit, so nothing is lost.
    const ref = `refs/heads/${packet.branch}`;
    const update = tryGitWithError(wt, ["update-ref", ref, head]);
    const attach = update.ok ? tryGitWithError(wt, ["symbolic-ref", "HEAD", ref]) : update;
    if (!update.ok || !attach.ok) {
      return { ok: false, error: branchCheckout.stderr || update.stderr || attach.stderr || "git checkout -B failed" };
    }
  }
  const changedFiles = (tryGit(wt, ["diff", "--name-only", `${baseSha}..HEAD`]) || "").split(/\r?\n/).filter(Boolean);
  return { ok: true, changed: changedFiles.length > 0, commitSha: head, changedFiles };
}

// 同上（commitPacketWorktree）的异步版本：runOnePacket 成功收尾走这里。大仓上
// 一串 git（status 9.4s / add -A / commit / diff）同步跑会阻塞 loop 事件循环
// 30s+，18 个 worker 同时收尾时把其它 worker 的超时/退出全部拖住。runRecover
// 是同步 CLI 路径，仍保留同步版。
async function commitPacketWorktreeAsync({ sprint, packet }) {
  const wt = packet.worktree;
  const baseSha = await packetDiffBaseAsync(wt, sprint, packet);
  const statusOut = await gitAsync(wt, ["status", "--porcelain"], { timeout: 60000 });
  const dirty = !statusOut.ok ? [] : statusOut.stdout.split(/\r?\n/).filter(Boolean).map((line) => line.slice(3).trim()).filter((f) => f && !NOISE_PATHS.has(f));
  if (dirty.length) {
    // 与同步版同注释：禁止把 ignored 路径当显式 pathspec 传给 git add。
    await gitAsync(wt, ["checkout", "--", ".facet-acp-sessions.json"], { timeout: 60000 });
    const add = await gitAsync(wt, ["add", "-A"], { timeout: 180000 });
    if (!add.ok) return { ok: false, error: add.stderr || "git add failed" };
    const staged = await tryGitAsync(wt, ["diff", "--cached", "--name-only"], { timeout: 60000 });
    if (staged) {
      const msg = `sprint(${sprint.sprintId}): ${packet.id} ${String(packet.title ?? "").slice(0, 80)}`;
      const commit = await gitAsync(wt, ["-c", "user.name=Tide Sprint", "-c", "user.email=tide-sprint@local", "commit", "-m", msg], { timeout: 180000 });
      if (!commit.ok) return { ok: false, error: commit.stderr || "git commit failed" };
    }
  }
  const head = await tryGitAsync(wt, ["rev-parse", "HEAD"], { timeout: 60000 });
  if (!head || head === baseSha) {
    return { ok: true, changed: false, commitSha: null, changedFiles: [] };
  }
  const branchCheckout = await gitAsync(wt, ["checkout", "-q", "-B", packet.branch], { timeout: 120000 });
  if (!branchCheckout.ok) {
    const ref = `refs/heads/${packet.branch}`;
    const update = await gitAsync(wt, ["update-ref", ref, head], { timeout: 60000 });
    const attach = update.ok ? await gitAsync(wt, ["symbolic-ref", "HEAD", ref], { timeout: 60000 }) : update;
    if (!update.ok || !attach.ok) {
      return { ok: false, error: branchCheckout.stderr || update.stderr || attach.stderr || "git checkout -B failed" };
    }
  }
  const changedFiles = ((await tryGitAsync(wt, ["diff", "--name-only", `${baseSha}..HEAD`], { timeout: 120000 })) || "").split(/\r?\n/).filter(Boolean);
  return { ok: true, changed: changedFiles.length > 0, commitSha: head, changedFiles };
}

async function runOnePacket({ sprint, packet, harness, timeoutMs, config, deps, persist, facetScript, isCircuitOpen = null, verifyCommand = null }) {
  const env = deps.env ?? process.env;
  const modeMethod = sprint.modeSnapshot?.method ?? sprint.modePlugin?.method ?? null;
  const governance = governanceOfSprint(sprint, env);
  const serialStages = isSerialStageExecution(modeMethod) ? modeMethod.stages : null;
  const resumingInterrupted = packet.status === "interrupted" || packet.status === "verify_failed" || packet.status === "failed";
  const initialStageIndex = serialStages ? stageIndexForPacket(packet, modeMethod) : 0;
  const sleepFn = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  try {
    transitionPacketWorkflow(packet, "running", { actor: "runner", reason: "packet session started", evidence: { attempt: (packet.attempts ?? 0) + 1, sessionId: packet.sessionId ?? null } });
  } catch {
    packet.status = "running";
    packet.workflowState = "running";
  }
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
    packet.lastError = `${kind}: ${String(errText ?? "").trim().slice(-280)}`;
    try { transitionPacketWorkflow(packet, "queued", { actor: "runner", reason: "systemic ACP failure requeue", evidence: { reason: kind } }); } catch { packet.status = "queued"; packet.workflowState = "queued"; }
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
      const restore = resumingInterrupted ? await resolvePacketRestoreRef({ sprint, packet }) : null;
      const baseRef = restore?.ref || sprint.baseSha;
      // See runRun's worktree creation: remember the diff base of this packet.
      if (!restore) packet.baseSha = baseRef;
      const leaseInfo = ensureWorktreeLease({ sprint, env, worktree: packet.worktree, packetId: packet.id, kind: "packet", branch: packet.branch, metadata: { mode: sprint.mode ?? null } });
      packet.worktreeLeaseId = leaseInfo.lease.leaseId;
      packet.leaseStoreDir = leaseInfo.dispatchDir;
      try {
        await (deps.ensureWorktreeAsync ?? ensureWorktreeAsync)({ repo: sprint.repoRoot, baseRef, worktree: packet.worktree, label: packet.id });
      } catch (err) {
        releasePacketLease({ sprint, packet, env });
        throw err;
      }
      if (restore && restore.source !== "base") {
        packet.recoveryLog = [...(Array.isArray(packet.recoveryLog) ? packet.recoveryLog : []), {
          at: Date.now(), scope: "packet", action: "restore-worktree-ref", source: restore.source, sha: restore.sha ?? restore.ref, worktree: packet.worktree,
        }].slice(-50);
        persist();
      }
    } else if (!packet.worktreeLeaseId) {
      const leaseInfo = ensureWorktreeLease({ sprint, env, worktree: packet.worktree, packetId: packet.id, kind: "packet", branch: packet.branch, metadata: { mode: sprint.mode ?? null } });
      packet.worktreeLeaseId = leaseInfo.lease.leaseId;
      packet.leaseStoreDir = leaseInfo.dispatchDir;
    }
    const preflight = evaluatePreflight({ sprint, packet, worktree: packet.worktree, governance });
    packet.preflight = { ...preflight, at: Date.now() };
    if (!preflight.ok) {
      packet.lastError = "preflight failed: " + preflight.issues.join("; ").slice(-700);
      try { transitionPacketWorkflow(packet, "blocked", { actor: "preflight", reason: "document/story preflight failed", evidence: { reason: packet.lastError } }); } catch { packet.status = "blocked"; packet.workflowState = "blocked"; }
      packet.finishedAt = Date.now();
      refreshSprintStats(sprint);
      persist();
      return packet;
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
      const heartbeatMs = Math.max(500, Number(env.FACET_SPRINT_HEARTBEAT_MS ?? 15000) || 15000);
      const heartbeat = () => {
        const now = Date.now();
        packet.heartbeatAt = now;
        sprint.heartbeatAt = now;
        sprint.updatedAt = now;
        // heartbeatAt 是存活标记（仓库内没有读它的人）。此前每个 worker 每 15s
        // 各 persist 一次：18 槽 × 1/15s ≈ 1.2 次/秒全量重写 8MB 记录（读旧文件 +
        // JSON.parse + pretty stringify + rename + 事件 diff），把 loop 主线程打满，
        // 30 分钟 turn 超时定时器被饿到 31–39 分钟才落账（2027-01-02 实测）。
        // 改为所有 worker 共用节流：每个心跳周期最多落盘一次。
        if (now - lastSprintHeartbeatPersistAt < heartbeatMs) return;
        lastSprintHeartbeatPersistAt = now;
        try { persist(); } catch { /* heartbeat must never break execution */ }
      };
      const heartbeatTimer = setInterval(heartbeat, heartbeatMs);
      heartbeatTimer.unref?.();
      try {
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
        // harness 画像判的「该 harness 运行时不可用」（如 doubao 共享服务起不来）：
        // 包内 3 次 × 15s 原地重试只是白等（实测一次失败 5 分半），直接回
        // runOnePacket requeue → worker 按 harness 级停顿处理（见 worker 循环）。
        const verdict = classifyHarnessFailure(errText, { harness });
        if (verdict.kind === "harness_unavailable") return { kind: "requeue", errText };
        if (isImmediateSystemicAcpError(errText)) return { kind: "requeue", errText };
        if (isCircuitOpen?.()) break;
        if (!isTransientAcpError(errText, harness) || attempt >= maxTransient) break;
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
        // 静默退出（没有任何 stdio 输出）时把退出方式记进错误文本，便于事后归因；
        // 分类器把 `facet chat failed…` 认成 transient（见 classifySprintFailure）。
        const exitNote = session.exitSignal
          ? ` (signal ${session.exitSignal})`
          : (session.exitCode === undefined || session.exitCode === null ? "" : ` (exit code ${session.exitCode})`);
        const finalErr = [session.stderr, session.stdout, session.result?.text].filter(Boolean).join("\n") || `facet chat failed${exitNote}`;
        if (isSystemicAcpError(finalErr, harness)) return { kind: "requeue", errText: finalErr };
        const error = String(session.stderr || session.stdout || finalErr).slice(-800);
        markFailureClassification(packet, finalErr, harness);
        return { kind: "stop", status: "failed", error };
      }
      return {
        kind: "ok",
        session,
        parsed: parseSprintResult(session.result.text ?? session.result.output ?? ""),
      };
      } finally {
        clearInterval(heartbeatTimer);
      }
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
      const changedFiles = (tryGit(packet.worktree, ["diff", "--name-only", `${packetDiffBase(packet.worktree, sprint, packet)}..HEAD`]) || "").split(/\r?\n/).filter(Boolean);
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
          packet.lastError = "method gate failed: " + finalEval.blocking.map((g) => `${g.id} (${g.detail})`).join("; ").slice(-800);
          try { transitionPacketWorkflow(packet, "verify_failed", { actor: "runtime", reason: "final method gate failed", evidence: { gateIds: finalEval.blocking.map((g) => g.id) } }); } catch { packet.status = "verify_failed"; packet.workflowState = "verify_failed"; }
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
          packet.lastError = null;
          try { transitionPacketWorkflow(packet, "awaiting_integration", { actor: "runtime", reason: "all stages passed and final gates satisfied", evidence: { commitSha: packet.commitSha ?? null, changedFiles: packet.changedFiles.length } }); } catch { packet.status = "awaiting_integration"; packet.workflowState = "awaiting_integration"; }
        } else {
          packet.lastError = packet.lastError || "session finished without changing files";
          try { transitionPacketWorkflow(packet, "no_changes", { actor: "runtime", reason: "no committed changes after finalize" }); } catch { packet.status = "no_changes"; packet.workflowState = "no_changes"; }
        }
      };
      if (idx >= serialStages.length) {
        await finalizeSerialPacket();
        await notifyPacketEvent();
      } else {
        while (idx < serialStages.length) {
          const stage = serialStages[idx];
          const priorStage = packet.stageResults[idx];
          if (priorStage && priorStage.status !== "running" && governance?.recovery?.reusePassedStages !== false) {
            if (priorStage.status === "passed") {
              packet.stageResults[idx] = { ...priorStage, status: "passed" };
              packet.reusedStages = [...new Set([...(Array.isArray(packet.reusedStages) ? packet.reusedStages : []), stage.id])];
              packet.recoveryLog = [...(Array.isArray(packet.recoveryLog) ? packet.recoveryLog : []), {
                at: Date.now(), scope: "stage", action: "reused-passed-stage", stage: stage.id, stageIndex: idx,
                commitSha: priorStage.commitSha ?? packet.commitSha ?? null,
              }].slice(-50);
              idx += 1;
              packet.stageIndex = idx;
              packet.resultMarker = priorStage.marker ?? packet.resultMarker;
              refreshSprintStats(sprint);
              persist();
              continue;
            }
            // A stage previously parked on manual/judge gates already has its
            // commit + document evidence; after approval, re-evaluate gates only
            // instead of burning another model turn.
            if (priorStage.status === "blocked" && (priorStage.commitSha || packet.commitSha) && (priorStage.evidence || priorStage.marker === "DONE")) {
              const preEval = await evaluateGatesWithAutoJudge({ ...gateCtx(), stage: stage.id });
              packet.documentResults = preEval.documentResults;
              packet.gateResults = mergeGateResults(packet.gateResults, preEval.gateResults);
              if (preEval.ok) {
                packet.stageResults[idx] = { ...priorStage, status: "passed", gateBlocking: [] };
                packet.reusedStages = [...new Set([...(Array.isArray(packet.reusedStages) ? packet.reusedStages : []), stage.id])];
                packet.recoveryLog = [...(Array.isArray(packet.recoveryLog) ? packet.recoveryLog : []), {
                  at: Date.now(), scope: "stage", action: "reused-evidence-after-approval", stage: stage.id, stageIndex: idx,
                  commitSha: priorStage.commitSha ?? packet.commitSha ?? null, gateIds: (preEval.gateResults ?? []).filter((g) => g.status === "passed").map((g) => g.id),
                }].slice(-50);
                idx += 1;
                packet.stageIndex = idx;
                packet.resultMarker = priorStage.marker ?? "DONE";
                refreshSprintStats(sprint);
                persist();
                continue;
              }
              if (preEval.blocking.length && preEval.blocking.every((g) => g.type !== "auto")) {
                packet.lastError = `method gate failed at stage ${stage.id}: ` + preEval.blocking.map((g) => `${g.id} (${g.detail})`).join("; ").slice(-800);
                try { transitionPacketWorkflow(packet, "verify_failed", { actor: "runtime", reason: "stage waiting on non-auto gate approval", evidence: { stage: stage.id, gateIds: preEval.blocking.map((g) => g.id) } }); } catch { packet.status = "verify_failed"; packet.workflowState = "verify_failed"; }
                packet.stageResults[idx] = { ...priorStage, status: "blocked", gateBlocking: preEval.blocking.map((g) => g.id), detail: packet.lastError };
                break;
              }
            }
          }
          try { transitionStageWorkflow(packet, idx, "running", { actor: "runner", reason: "stage turn started", evidence: { stage: stage.id } }); } catch { packet.stageResults[idx] = { ...(packet.stageResults[idx] ?? {}), stage: stage.id, status: "running" }; }
          packet.workflowState = "running";
          packet.lastError = null;
          const stageStartedAt = Date.now();
          const fullPrompt = buildPacketPrompt(packet, { sprint, stage });
          const priorSession = packet.sessionId || readSessionFile(packet.worktree);
          const firstPrompt = resumingInterrupted && priorSession && idx === initialStageIndex ? "继续" : fullPrompt;
          const outcome = await executeTurnFlow({ firstPrompt, fullPrompt });
          if (outcome.kind === "requeue") return requeueSystemic(outcome.errText);
          recordTurnUsage(packet, outcome, Date.now() - stageStartedAt);
          if (outcome.kind === "stop") {
            packet.lastError = outcome.error;
            try { transitionPacketWorkflow(packet, outcome.status === "interrupted" ? "interrupted" : "failed", { actor: "runtime", reason: "stage turn stopped", evidence: { reason: outcome.error } }); } catch { packet.status = outcome.status; packet.workflowState = outcome.status; }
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
          let commit = await commitPacketWorktreeAsync({ sprint, packet });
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
            packet.lastError = "commit failed: " + commit.error;
            markFailureClassification(packet, packet.lastError);
            try { transitionPacketWorkflow(packet, "failed", { actor: "runtime", reason: "stage commit failed", evidence: { reason: String(commit.error ?? "") } }); } catch { packet.status = "failed"; packet.workflowState = "failed"; }
            packet.stageResults[idx] = { ...stageEntry, status: "failed", detail: packet.lastError };
            break;
          }
          if (parsed.marker === "BLOCKED") {
            packet.lastError = `stage ${stage.id} reported BLOCKED`;
            try { transitionPacketWorkflow(packet, "blocked", { actor: "agent", reason: "packet reported BLOCKED", evidence: { stage: stage.id } }); } catch { packet.status = "blocked"; packet.workflowState = "blocked"; }
            packet.stageResults[idx] = { ...stageEntry, status: "blocked", detail: packet.lastError };
            break;
          }
          if (!stageEval.ok) {
            packet.lastError = `method gate failed at stage ${stage.id}: ` + stageEval.blocking.map((g) => `${g.id} (${g.detail})`).join("; ").slice(-800);
            try { transitionPacketWorkflow(packet, "verify_failed", { actor: "runtime", reason: "stage gates failed", evidence: { stage: stage.id, gateIds: stageEval.blocking.map((g) => g.id) } }); } catch { packet.status = "verify_failed"; packet.workflowState = "verify_failed"; }
            packet.stageResults[idx] = { ...stageEntry, status: "blocked", gateBlocking: stageEval.blocking.map((g) => g.id), detail: packet.lastError };
            break;
          }
          const stageEvidence = stageCompletionEvidence(packet, { stage: stage.id, commit, stageEval });
          if (!stageEvidence.ok) {
            packet.lastError = `stage ${stage.id} evidence insufficient: ${stageEvidence.issues.join("; ")}`;
            try { transitionPacketWorkflow(packet, "verify_failed", { actor: "runtime", reason: "stage evidence insufficient", evidence: { stage: stage.id, issues: stageEvidence.issues } }); } catch { packet.status = "verify_failed"; packet.workflowState = "verify_failed"; }
            packet.stageResults[idx] = { ...stageEntry, status: "blocked", gateBlocking: ["stage-evidence"], detail: packet.lastError, evidence: stageEvidence.evidence };
            break;
          }
          try { transitionStageWorkflow(packet, idx, "passed", { actor: "runtime", reason: "stage evidence satisfied", evidence: stageEvidence.evidence }); } catch { /* stage result overwritten below with passed evidence */ }
          packet.stageResults[idx] = { ...stageEntry, status: "passed", gateBlocking: [], evidence: stageEvidence.evidence };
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
        packet.lastError = outcome.error;
        const wip = await snapshotPacketWorktree({ sprint, packet, reason: outcome.status });
        if (wip) packet.wipSnapshot = wip;
        try { transitionPacketWorkflow(packet, outcome.status === "interrupted" ? "interrupted" : "failed", { actor: "runtime", reason: "packet turn stopped", evidence: { reason: outcome.error, wipBranch: wip?.branch ?? null, wipSha: wip?.sha ?? null } }); } catch { packet.status = outcome.status; packet.workflowState = outcome.status; }
        packet.finishedAt = Date.now();
        refreshSprintStats(sprint);
        persist();
        return packet;
      }
      const parsed = outcome.parsed;
      packet.resultMarker = parsed.marker;
      packet.summary = parsed.summary;
      let commit = await commitPacketWorktreeAsync({ sprint, packet });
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
      const doneGate = (Array.isArray(gateEval.gateResults) ? gateEval.gateResults : []).find((g) => g.check === "result-done");
      packet.completionEvidence = {
        ...(doneGate?.evidence ?? {}),
        gateIds: (gateEval.gateResults ?? []).filter((g) => g.status === "passed").map((g) => g.id),
        markerAdvisory: parsed.marker ?? null,
        checkedAt: Date.now(),
      };
      const setState = (to, reason, evidence = null) => {
        try { transitionPacketWorkflow(packet, to, { actor: "runtime", reason, evidence }); } catch { packet.status = to; packet.workflowState = to; }
      };
      if (!commit.ok) {
        packet.lastError = "commit failed: " + commit.error;
        markFailureClassification(packet, packet.lastError);
        setState("failed", "packet commit failed", { reason: String(commit.error ?? "") });
      } else if (commit.changed) {
        if (parsed.marker === "BLOCKED") {
          setState("blocked", "packet reported BLOCKED", { commitSha: commit.commitSha ?? null });
        } else if (!gateEval.ok) {
          packet.lastError = "method gate failed: " + gateEval.blocking.map((g) => `${g.id} (${g.detail})`).join("; ").slice(-800);
          setState("verify_failed", "packet gates failed", { gateIds: gateEval.blocking.map((g) => g.id), commitSha: commit.commitSha ?? null });
        } else {
          setState("awaiting_integration", "runtime completion evidence satisfied", { commitSha: commit.commitSha ?? null, changedFiles: commit.changedFiles?.length ?? 0, gateIds: packet.completionEvidence.gateIds });
        }
      } else if (parsed.marker === "BLOCKED") {
        setState("blocked", "packet reported BLOCKED");
      } else {
        packet.lastError = packet.lastError || "session finished without changing files";
        setState("no_changes", "no committed changes");
      }
      await notifyPacketEvent();
    }
  } catch (err) {
    packet.lastError = String(err?.message ?? err);
    markFailureClassification(packet, packet.lastError);
    const wip = await snapshotPacketWorktree({ sprint, packet, reason: "runner-error" });
    if (wip) packet.wipSnapshot = wip;
    try { transitionPacketWorkflow(packet, "failed", { actor: "runtime", reason: "packet runner error", evidence: { reason: String(err?.message ?? err), wipBranch: wip?.branch ?? null, wipSha: wip?.sha ?? null } }); } catch { packet.status = "failed"; packet.workflowState = "failed"; }
  }
  packet.finishedAt = Date.now();
  const stagedIncomplete = isStagedIncompletePacket(packet, modeMethod);
  if (!stagedIncomplete && (packet.status === "blocked" || packet.status === "no_changes")) await removePacketWorktreeAsync({ sprint, packet });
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
  // The loop itself re-queues `failed` packets whose failure is classified as
  // retryable infrastructure (infra/systemic/transient), so an outage does not
  // strand 40+ packets until a human resets the record. Bounded per packet and
  // overridable/disablable via env.
  const failedAutoRetryMax = Math.max(0, Number(env.FACET_SPRINT_FAILED_AUTO_RETRY ?? 1) || 0);
  const autoRetryableFailure = (p) => {
    if (p.status !== "failed" || failedAutoRetryMax <= 0) return false;
    if (Number(p.autoRetryCount ?? 0) >= failedAutoRetryMax) return false;
    return Boolean(failureInfoOfPacket(p).retryable);
  };
  // `--only` / `--force` also re-run integration-failed packets (`merge_conflict`,
  // `verify_failed`) in a fresh branch/worktree from the latest integration head;
  // default loop runs still never re-run them implicitly.
  const shouldRunPacket = (p) => {
    if (only && !only.has(p.id)) return false;
    if (p.status === "integrated" || p.status === "awaiting_integration") return false;
    if (INTEGRATION_ATTENTION_STATUSES.has(p.status)) return Boolean(only || flags.force);
    if (flags.force || only) return retryStatuses.has(p.status);
    return defaultStatuses.has(p.status) || autoRetryableFailure(p);
  };
  const autoIntegrate = flags["no-auto-integrate"] ? false : (flags["auto-integrate"] !== undefined ? Boolean(flags["auto-integrate"]) : Boolean(modeExec.autoIntegrate));
  // Automatic landing to main is forbidden: landing requires batch CI evidence
  // bound to the integration commit plus an explicit release approval.
  const autoLandRequested = Boolean(flags["auto-land"]);
  const governance = governanceOfSprint(sprint, env);
  const dispatchDir = dispatchDirOf(sprint, env);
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
      autoLand: false,
      autoLandRequested,
      ...(autoLandRequested ? { autoLandNote: "auto-land is disabled; use `facet sprint ci` then `facet sprint release --approve --by <name>` and `facet sprint land`" } : {}),
      governance: governance ? { template: governance.template, release: governance.release, verification: governance.verification } : null,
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
    // Preserve worktrees of resumable packets BEFORE sweeping orphan leases.
    // Otherwise a crashed runner's dead lease takes the packet's uncommitted
    // WIP down with it and the retried session resumes in an empty tree.
    const keepWorktrees = resumableWorktreePaths(sprint.packets);
    let preservedWorktrees = 0;
    try { preservedWorktrees = releaseResumableWorktreeLeases(sprint, env); } catch { /* keepWorktrees still protects */ }
    // Reclaim worktrees leased by crashed/killed runners before starting new
    // work. Leases are the hard ownership record for worktree lifecycle.
    let leaseSweep = null;
    try {
      leaseSweep = sweepOrphanLeases({ dispatchDir, removeWorktrees: true, keepWorktrees });
      if (leaseSweep.swept.length) {
        sprint.leaseSweep = { at: Date.now(), swept: leaseSweep.swept.length, active: leaseSweep.active };
        persist();
      }
    } catch (err) {
      leaseSweep = { error: String(err?.message ?? err) };
    }
    // A live lock guarantees no other runner owns this sprint; any `running`
    // packet left in the record is from a crashed/killed runner. Requeue it as
    // interrupted so it resumes in the same worktree + same ACP session.
    resetStale = resetStaleRunningPackets(sprint, persist);
    if (preservedWorktrees) persist();
    const a2aFlush = await flushA2APending({ sprint, env, fetchImpl: deps.fetch ?? null, persist });
    try {
      storagePrune = pruneDoubaoAcpLocalStorage({ env, sprintRoot: dir ?? sprint._recordDir ?? sprintStoreDir(env) });
    } catch (err) {
      storagePrune = { ok: false, error: String(err?.message ?? err) };
    }
    let autoRetried = 0;
    if (!only && !flags.force) {
      for (const packet of sprint.packets) {
        if (!autoRetryableFailure(packet)) continue;
        const info = failureInfoOfPacket(packet);
        packet.autoRetryCount = Number(packet.autoRetryCount ?? 0) + 1;
        try {
          transitionPacketWorkflow(packet, "queued", { actor: "runner", reason: `auto-retry retryable ${info.kind} failure`, evidence: { failureKind: info.kind, autoRetryCount: packet.autoRetryCount } });
        } catch {
          packet.status = "queued";
          packet.workflowState = "queued";
        }
        packet.lastError = null;
        packet.failureKind = null;
        packet.failureRetryable = null;
        packet.finishedAt = null;
        autoRetried += 1;
      }
      if (autoRetried > 0) {
        refreshSprintStats(sprint);
        persist();
      }
    }
    const packets = sprint.packets.filter(shouldRunPacket);
    if (!packets.length) {
      return { ok: true, sprintId: sprint.sprintId, ran: 0, skipped: true, reason: "no runnable packets", resetStale, autoRetried, a2aFlush, storagePrune, stats: summarizeSprintPackets(sprint.packets) };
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
    // Worktree pool: a finished packet's checkout is parked in `<run>/pool/`
    // instead of being deleted, and the next queued packet takes it over with
    // `git worktree move` + `reset --hard` + `clean -fdx`. That turns a 30k-file
    // `git worktree add` (minutes on this repo) into a cheap reset and keeps a
    // run's peak disk at ~capacity checkouts instead of one per packet. The
    // pool lives outside `workbenches/`, so the existing orphan sweepers keep
    // treating the workbench directory as packet-owned.
    // An injected `removeWorktree` (tests or a caller-provided cleanup
    // strategy) owns every terminal checkout: pooling would move the
    // worktree out from under it, so stay out of its way.
    const worktreePoolEnabled = String(env.FACET_SPRINT_WORKTREE_POOL ?? "1") !== "0" && !deps.removeWorktree;
    const worktreePoolRoot = path.join(sprint.worktreeRoot, "pool");
    const worktreePoolStats = { enabled: worktreePoolEnabled, reused: 0, returned: 0 };
    const listWorktreePoolSlots = () => {
      if (!worktreePoolEnabled) return [];
      try {
        return fs.readdirSync(worktreePoolRoot)
          .filter((name) => name.startsWith("slot-"))
          .sort()
          .map((name) => path.join(worktreePoolRoot, name));
      } catch { return []; }
    };
    const returnWorktreeToPool = async (wt) => {
      if (!worktreePoolEnabled || !wt || !fs.existsSync(wt)) return false;
      try {
        if (listWorktreePoolSlots().length >= capacity) return false;
        fs.mkdirSync(worktreePoolRoot, { recursive: true });
        const slot = path.join(worktreePoolRoot, `slot-${Date.now().toString(36)}-${process.pid}-${worktreePoolStats.returned + 1}`);
        const moved = await gitAsync(sprint.repoRoot, ["worktree", "move", wt, slot], { timeout: 120000 });
        if (!moved.ok) return false;
        worktreePoolStats.returned += 1;
        return true;
      } catch { return false; }
    };
    // 39k 文件的工作树用同步 fs.rmSync 删会把整个事件循环按下去 5–9 分钟：
    // 2027-01-02 06:20–06:26Z 实测 takePooledWorktree 删 pkt-032 旧工作树时 loop 卡在
    // remove_all_impl，期间子进程退出收不到 SIGCHLD（chat 变 <defunct>）、其余 worker 全停摆、
    // 排队包几十个不派发。删除一律走线程池的异步 rm。
    const rmWorktreeDir = async (dir) => {
      try { await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 0 }); } catch { /* ignore */ }
    };
    const takePooledWorktree = async (packet, baseRef) => {
      if (!worktreePoolEnabled) return false;
      for (const slot of listWorktreePoolSlots()) {
        if (!isInsideWorktree(slot)) {
          await rmWorktreeDir(slot);
          continue;
        }
        if (fs.existsSync(packet.worktree)) await rmWorktreeDir(packet.worktree);
        const moved = await gitAsync(sprint.repoRoot, ["worktree", "move", slot, packet.worktree], { timeout: 120000 });
        if (!moved.ok) continue;
        // Hand the recycled checkout to its new packet at the requested base:
        // drop the previous packet's commits-on-tree and untracked files.
        const reset = await gitAsync(packet.worktree, ["reset", "--hard", baseRef], { timeout: 180000 });
        if (!reset.ok) continue;
        await gitAsync(packet.worktree, ["clean", "-fdx"], { timeout: 120000 });
        excludeRuntimeNoise(packet.worktree);
        seedBuiltinObjects(packet.worktree);
        worktreePoolStats.reused += 1;
        return true;
      }
      return false;
    };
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
        const leaseInfo = ensureWorktreeLease({ sprint, env, worktree: packet.worktree, packetId: packet.id, kind: "packet", branch: packet.branch, metadata: { mode: sprint.mode ?? null } });
        packet.worktreeLeaseId = leaseInfo.lease.leaseId;
        packet.leaseStoreDir = leaseInfo.dispatchDir;
        // Start from the latest integrated head when one exists: new packets
        // see earlier packets' changes and are far less likely to conflict.
        const integrationHead = tryGit(sprint.repoRoot, ["rev-parse", "--verify", `refs/heads/${integrationBranch}`]);
        const repoHead = tryGit(sprint.repoRoot, ["rev-parse", "--verify", "HEAD"]);
        let baseRef = integrationHead || repoHead || sprint.baseSha;
        // A resumed packet must get its own interrupted tree back before the
        // ACP session says "继续"; recreating from integration HEAD would wipe
        // the WIP the session is about to continue editing.
        let restore = null;
        if (packet.wipSnapshot?.sha || ["interrupted", "verify_failed", "failed"].includes(packet.status)) {
          restore = await resolvePacketRestoreRef({ sprint, packet });
          if (restore.source !== "base") baseRef = restore.ref;
        }
        // Record the commit this packet's worktree actually starts from.
        // changedFiles (and the document conditions derived from it) must be
        // relative to the tree the packet branched off — not to sprint.baseSha,
        // which is fixed at sprint creation and can be hundreds of commits
        // stale by the time a packet runs. Diffing against the stale base made
        // every packet appear to touch ~7000 files and falsely derived
        // `architecture_changed` (→ spurious architecture-impact doc gates).
        if (!restore) packet.baseSha = baseRef;
        try {
          const reused = await takePooledWorktree(packet, baseRef);
          if (!reused) await ensureWorktreeAsyncImpl({ repo: sprint.repoRoot, baseRef, worktree: packet.worktree, label: packet.id });
          if (restore && restore.source !== "base") {
            packet.recoveryLog = [...(Array.isArray(packet.recoveryLog) ? packet.recoveryLog : []), {
              at: Date.now(), scope: "packet", action: "restore-worktree-ref", source: restore.source, sha: restore.sha ?? restore.ref, worktree: packet.worktree,
            }].slice(-50);
            persist();
          }
        } catch (err) {
          releasePacketLease({ sprint, packet, env });
          throw err;
        }
      } finally {
        releaseWorktreeSlot();
      }
    };
    const facetScript = deps.facetScript || null;
    const batchVerifyCommand = flags["verify-command"] ?? sprint.integration?.verifyCommand ?? sprint.verifyCommand ?? null;
    if (batchVerifyCommand) sprint.integration = { ...(sprint.integration ?? {}), verifyCommand: batchVerifyCommand };
    const packetVerifyCommand = flags["packet-verify-command"] !== undefined
      ? String(flags["packet-verify-command"])
      : (governance?.verification?.perPacket === "full" ? batchVerifyCommand : (governance?.verification?.perPacket === "targeted" ? (sprint.packetVerifyCommand ?? null) : null));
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
        releasePacketLease({ sprint, packet, env, markTerminal: true });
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
          // Park the checkout for the next packet before falling back to a
          // destructive delete; a pooled slot is reset when it is handed out.
          if (await returnWorktreeToPool(wt)) {
            finishCleanupStats(packet, { ok: true });
            return;
          }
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
              try { releaseLease({ dispatchDir, worktree: full }); } catch { /* ignore */ }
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
    const autoIntegratePacket = (packet) => {
      integrationChain = integrationChain.then(async () => {
        try {
          if (!integrationWt) integrationWt = await prepareIntegrationWorktreeAsync({ sprint, integrationBranch, env });
          integrateTargetPackets({
            sprint,
            targets: [packet],
            persist,
            integrationWt,
            integrationBranch,
            verifyCommand: batchVerifyCommand,
            timeoutMs: integrationTimeoutMs,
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
        } catch (err) {
          packet.lastError = "auto-integrate failed: " + String(err?.message ?? err).slice(-800);
          try { transitionPacketWorkflow(packet, "verify_failed", { actor: "runtime", reason: "auto-integrate error", evidence: { reason: packet.lastError } }); } catch { packet.status = "verify_failed"; packet.workflowState = "verify_failed"; }
        }
        refreshSprintStats(sprint);
        persist();
      });
      return integrationChain;
    };
    const systemicThreshold = Math.max(1, Number(env.FACET_SPRINT_SYSTEMIC_FAILURE_THRESHOLD ?? 3) || 3);
    const systemicWindowMs = Math.max(1000, Number(env.FACET_SPRINT_SYSTEMIC_FAILURE_WINDOW_MS ?? 180000) || 180000);
    // harness 画像判的「该 harness 运行时不可用」（例：doubao 共享服务起不来）：
    // 熔断后不再 60s 就重启试探（实测一坏几小时，60s 一轮只是把一批包反复烧一遍），
    // 按 harness 级冷却停顿；supervisor 读 systemicPause.cooldownMs 决定多久后再起。
    const harnessUnavailableCooldownMs = Math.max(60000, Number(env.FACET_SPRINT_HARNESS_UNAVAILABLE_COOLDOWN_MS ?? 600000) || 600000);
    const systemicFailures = [];
    // A packet interrupted by a session timeout (or quota stall) should be picked
    // up by a free slot right away instead of idling until the whole run drains
    // and the workstream tick recovers it. Bounded by the same recovery budget
    // (`recoveryCount` vs maxAttempts) that workstream auto recovery uses, so a
    // packet that keeps timing out still stops after the policy limit.
    const interruptedRetryMax = (() => {
      const fromEnv = env.FACET_SPRINT_INTERRUPTED_RETRIES;
      if (fromEnv !== undefined && String(fromEnv).trim() !== "") return Math.max(0, Number(fromEnv) || 0);
      if (!sprint.workstreamId) return 1;
      try {
        const ws = readWorkstream(sprint.workstreamId, { dispatchDir: resolveSlotDispatchDir(env) });
        if (!ws) return 0;
        const policy = normalizeRecoveryPolicy(ws.recoveryPolicy);
        return policy.enabled ? Math.max(0, Number(policy.maxAttempts) || 0) : 0;
      } catch { return 0; }
    })();
    const requeueInterruptedInRun = (packet) => {
      if (interruptedRetryMax <= 0) return false;
      const used = Number(packet.recoveryCount ?? 0) || 0;
      if (used >= interruptedRetryMax) return false;
      const previousError = packet.lastError ? String(packet.lastError).slice(0, 300) : null;
      packet.recoveryCount = used + 1;
      packet.recoveryLog = [...(Array.isArray(packet.recoveryLog) ? packet.recoveryLog : []), {
        at: new Date().toISOString(),
        by: "runner",
        action: "requeue",
        retryKind: "resume",
        fromStatus: "interrupted",
        toStatus: "queued",
        note: "in-run retry after interruption",
        ...(previousError ? { previousError } : {}),
      }].slice(-20);
      try {
        transitionPacketWorkflow(packet, "queued", { actor: "runner", reason: "in-run retry after interruption", evidence: { previousStatus: "interrupted", previousError } });
      } catch { packet.status = "queued"; packet.workflowState = "queued"; }
      packet.status = "queued";
      packet.lastError = null;
      packet.finishedAt = null;
      packet.recoveredAt = Date.now();
      refreshSprintStats(sprint);
      persist();
      return true;
    };
    const useGlobalSlotPool = Boolean(sprint.workstreamId || sprint.globalSlotPool || env.TIDE_GLOBAL_SLOT_POOL === "1");
    const globalSlotLimit = Math.max(1, Math.floor(Number(env.TIDE_SLOT_TARGET || sprint.slotPoolLimit || resolveSlotTarget(env)) || resolveSlotTarget(env)));
    // `queue` 只是 run 启动时的一次性快照（`packets.slice()`）。中途被
    // systemic requeue 的包在 record 里回到 `queued`，但不会自己回到 queue：
    // 旧实现里 worker 直接 `continue` 取下一个，queue 一旦取空所有 worker 就
    // `return`，剩下几十个 queued/interrupted 包没人派发，整轮 run 只能等最后
    // 一个还活着的 session 跑满 60 分钟预算才结束（2027-01-02 实测：22 queued
    // + 10 interrupted 闲置 1 小时，只剩 pkt-034 一个 worker 在等）。
    // 这里在 queue 取空时回扫 record 里仍可跑的包，并给单个包加 in-run 重试
    // 上限，避免一个有问题的包把池子转成空转。
    const inRunRetryMax = Math.max(0, Number(env.FACET_SPRINT_IN_RUN_PACKET_RETRIES ?? 2) || 0);
    const inRunRetryCount = new Map();
    const benched = new Set();
    const inFlight = new Set();
    const nextPacket = () => {
      for (;;) {
        const queued = queue.shift();
        if (queued) {
          if (benched.has(queued.id)) continue;
          inFlight.add(queued.id);
          return queued;
        }
        const rescan = sprint.packets.filter((p) => (p.status === "queued" || p.status === "interrupted") && shouldRunPacket(p) && !inFlight.has(p.id) && !benched.has(p.id));
        if (!rescan.length) return null;
        for (const p of rescan) queue.push(p);
      }
    };
    // 把刚被 requeue 回 queued 的包放回队列；同一包 in-run 重试超过上限就搁置
    // （benched）留到下一轮 run，避免一个有问题的包把 18 个槽位转成空转。
    const scheduleInRunRetry = (packet) => {
      const tries = (inRunRetryCount.get(packet.id) || 0) + 1;
      inRunRetryCount.set(packet.id, tries);
      if (tries <= inRunRetryMax) { queue.push(packet); return true; }
      benched.add(packet.id);
      return false;
    };
    const worker = async () => {
      for (;;) {
        if (lowDisk || systemicPause) return;
        const packet = nextPacket();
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
            packet.lastError = String(err?.message ?? err);
            markFailureClassification(packet, packet.lastError);
            packet.finishedAt = Date.now();
            try { transitionPacketWorkflow(packet, "failed", { actor: "runtime", reason: "worktree setup failed", evidence: { reason: packet.lastError } }); } catch { packet.status = "failed"; packet.workflowState = "failed"; }
            releasePacketLease({ sprint, packet, env });
            refreshSprintStats(sprint);
            persist();
            results.push(summarizeDone(packet));
            break;
          }
        }
        if (!worktreeReady) { inFlight.delete(packet.id); continue; }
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
          done = await runOnePacket({ sprint, packet, harness, timeoutMs, config, deps, persist, facetScript, isCircuitOpen: () => Boolean(systemicPause), verifyCommand: packetVerifyCommand });
        } finally {
          if (globalSlotLease) globalSlotLease.release();
        }
        // 失败判定的 harness 优先：同一句 lastError，先看 harness 自己的画像
        // （lib/harness-failure-profiles.js）说什么；没命中才落通用 systemic。
        const doneVerdict = done.status === "queued" ? classifyHarnessFailure(done.lastError, { harness }) : null;
        if (doneVerdict && (doneVerdict.kind === "systemic" || doneVerdict.kind === "harness_unavailable")) {
          const harnessUnavailable = doneVerdict.kind === "harness_unavailable";
          const now = Date.now();
          systemicFailures.push(now);
          while (systemicFailures.length && systemicFailures[0] < now - systemicWindowMs) systemicFailures.shift();
          if (!systemicPause && systemicFailures.length >= systemicThreshold) {
            systemicPause = {
              reason: harnessUnavailable ? "harness_unavailable" : "systemic_acp_failure",
              count: systemicFailures.length,
              windowMs: systemicWindowMs,
              sample: String(done.lastError).slice(-300),
              at: now,
              // harness 运行时不可用（例：doubao 共享服务起不来）不是 60s 能缓过来的：
              // 熔断后按 harness 级冷却停顿，supervisor 读 cooldownMs 决定多久后再起。
              ...(harnessUnavailable
                ? { harness: doneVerdict.harness, ruleId: doneVerdict.ruleId, harnessReason: doneVerdict.reason, cooldownMs: harnessUnavailableCooldownMs }
                : {}),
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
          inFlight.delete(packet.id);
          if (systemicPause) return;
          // 系统性失败（session/new 起不来等）的包已由 requeueSystemic 在 record
          // 里回到 queued —— 必须放回 queue 才有下一次机会，否则就是本轮卡死的
          // 那个洞。同一包 in-run 重试超过上限就搁置（benched），防止空转。
          scheduleInRunRetry(packet);
          continue;
        }
        if (autoIntegrate && done.status === "awaiting_integration") {
          await autoIntegratePacket(done);
          results.push(summarizeDone(done, { integration: done.status }));
          inFlight.delete(packet.id);
          continue;
        }
        if (done.status === "interrupted" && requeueInterruptedInRun(done)) {
          results.push(summarizeDone(done));
          inFlight.delete(packet.id);
          queue.push(done);
          continue;
        }
        results.push(summarizeDone(done));
        inFlight.delete(packet.id);
        if (done.status === "queued") {
          // 其余回到 queued 的（transient requeue）同样要回队列重试（有上限）。
          scheduleInRunRetry(done);
        } else if (done.status === "interrupted") {
          // 中断但不再 in-run 重试的包：本轮不再回扫，留给下一轮 run。
          benched.add(packet.id);
        }
      }
    };
    sprint.status = "running";
    refreshSprintStats(sprint);
    persist();
    await Promise.all(Array.from({ length: Math.min(capacity, queue.length) }, () => worker()));
    if (autoIntegrate && integrationChain) await integrationChain;
    if (autoIntegrate) await waitCleanupIdle();
    // Keep worktrees for resumable packets, but release their run-scoped leases
    // when this runner exits. A crashed runner's active leases are swept on the
    // next start; live leases never leak past a normal run.
    for (const p of sprint.packets) {
      if (p.worktreeLeaseId && p.status !== "running") releasePacketLease({ sprint, packet: p, env });
    }
    refreshSprintStats(sprint);
    settleSprintStatus(sprint, { lowDisk, systemicPause });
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
      autoRetried,
      autoIntegrate,
      autoLand: false,
      autoLandRequested,
      ...(autoLandRequested ? { autoLandNote: "auto-land is disabled; use `facet sprint ci` then `facet sprint release --approve --by <name>` and `facet sprint land`" } : {}),
      release: summarizeReleaseState(sprint, governance),
      lowDisk,
      systemicPause,
      a2aFlush,
      storagePrune,
      cleanup: { ...cleanupStats },
      worktreePool: { ...worktreePoolStats },
      freeDiskMb: diskFreeMb(sprint.repoRoot),
      stats: sprint.stats,
      integration: sprint.integration ?? null,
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
    release: summarizeReleaseState(record, governanceOfSprint(record, process.env)),
    packets: packetRows(record.packets),
  };
}

function runRecover({ flags, deps = {} }) {
  const sprint = loadRecordOrThrow(flags);
  const env = deps.env ?? process.env;
  const dir = flags.dir ? path.resolve(flags.dir) : null;
  const persist = () => saveSprintRecord(sprint, { dir: dir ?? null });
  if (!sprint.worktreeRoot) sprint.worktreeRoot = path.join(dir ?? sprintStoreDir(env), sprint.sprintId);
  const governance = governanceOfSprint(sprint, env);
  const method = sprint.modeSnapshot?.method ?? sprint.modePlugin?.method ?? null;
  const stages = isSerialStageExecution(method) ? method.stages : null;
  const reset = Boolean(flags.reset);
  const recovered = [];
  for (const packet of sprint.packets) {
    if (packet.status === "running") continue;
    if (!["failed", "no_changes", "interrupted", "blocked", "verify_failed"].includes(packet.status)) continue;
    // A packet blocked by preflight never entered the model stage; once source
    // documents are fixed it can be requeued directly without a worktree commit.
    if (packet.status === "blocked" && (packet.preflight?.ok === false || String(packet.lastError ?? "").startsWith("preflight failed:"))) {
      const fromStatus = packet.status;
      try {
        transitionPacketWorkflow(packet, "queued", { actor: "recover", reason: "preflight blocked packet requeued after source documents updated", evidence: { preflight: packet.preflight ?? null, reason: "preflight" } });
      } catch {
        packet.status = "queued";
        packet.workflowState = "queued";
      }
      // Preflight-blocked packets never did model work, so drop their clean
      // worktree and let the next run recreate it from current repo HEAD to pick
      // up the fixed source documents.
      if (packet.worktree && isInsideWorktree(packet.worktree)) removePacketWorktree({ sprint, packet });
      packet.worktreeCleanupPending = false;
      packet.worktreeRemovedAt = Date.now();
      packet.worktreeLeaseId = null;
      packet.sessionId = null;
      packet.lastError = null;
      packet.finishedAt = null;
      packet.recoveryLog = [...(Array.isArray(packet.recoveryLog) ? packet.recoveryLog : []), {
        at: Date.now(), scope: "packet", action: "requeue-preflight-blocked", fromStatus,
      }].slice(-50);
      recovered.push({ id: packet.id, status: "queued", recoveryScope: "packet", fromStatus, preflight: true });
      continue;
    }
    // Stage-level recovery: preserve passed stages, their commits, the same
    // worktree and the same session; resume only from the failed stage. Full
    // packet reset happens only with explicit `--reset`.
    if (stages && governance?.recovery?.granularity !== "packet" && governance?.recovery?.reusePassedStages !== false) {
      const stageIdx = stageIndexForPacket(packet, method);
      const incomplete = stageIdx < stages.length;
      if (incomplete && !reset) {
        const prior = Array.isArray(packet.stageResults) ? packet.stageResults : [];
        const reusedStages = stages.slice(0, stageIdx).filter((_, i) => prior[i]?.status === "passed").map((s) => (typeof s === "string" ? s : s.id));
        const stageId = typeof stages[stageIdx] === "string" ? stages[stageIdx] : stages[stageIdx].id;
        const fromStatus = packet.status;
        try { transitionPacketWorkflow(packet, "queued", { actor: "recover", reason: "resume from failed stage preserving passed stages", evidence: { stage: stageId, stageIndex: stageIdx, reusedStages, commitSha: packet.commitSha ?? null } }); } catch { packet.status = "queued"; packet.workflowState = "queued"; }
        packet.stageIndex = stageIdx;
        packet.lastError = null;
        packet.finishedAt = null;
        packet.recoveryLog = [...(Array.isArray(packet.recoveryLog) ? packet.recoveryLog : []), {
          at: Date.now(), scope: "stage", action: "resume-failed-stage", fromStatus, stage: stageId, stageIndex: stageIdx, reusedStages, commitSha: packet.commitSha ?? null,
        }].slice(-50);
        recovered.push({ id: packet.id, status: "queued", recoveryScope: "stage", fromStatus, stage: stageId, stageIndex: stageIdx, reusedStages });
        continue;
      }
      if (incomplete && reset) {
        const fromStatus = packet.status;
        if (packet.worktree) removePacketWorktree({ sprint, packet });
        packet.worktreeCleanupPending = false;
        packet.worktreeRemovedAt = Date.now();
        const retryNo = Number(packet.manualRetries ?? 0) + 1;
        packet.manualRetries = retryNo;
        if (packet.branch) packet.branch = `${packet.branch}-reset${retryNo}`;
        packet.stageResults = [];
        packet.stageStateLog = [];
        packet.stageIndex = 0;
        packet.commitSha = null;
        packet.changedFiles = null;
        packet.sessionId = null;
        packet.resultMarker = null;
        packet.worktreeLeaseId = null;
        packet.lastError = null;
        packet.finishedAt = null;
        try { transitionPacketWorkflow(packet, "queued", { actor: "recover", reason: "full packet reset requested", evidence: { reset: true, fromStatus } }); } catch { packet.status = "queued"; packet.workflowState = "queued"; }
        packet.recoveryLog = [...(Array.isArray(packet.recoveryLog) ? packet.recoveryLog : []), {
          at: Date.now(), scope: "packet", action: "reset-packet", fromStatus, previousStageIndex: stageIdx,
        }].slice(-50);
        recovered.push({ id: packet.id, status: "queued", recoveryScope: "packet", fromStatus, reset: true });
        continue;
      }
    }
    if (!packet.worktree || !isInsideWorktree(packet.worktree)) continue;
    const commit = commitPacketWorktree({ sprint, packet });
    if (!commit.ok) {
      packet.lastError = "recover commit failed: " + commit.error;
      markFailureClassification(packet, packet.lastError);
      try { transitionPacketWorkflow(packet, "failed", { actor: "recover", reason: "recover commit failed", evidence: { reason: packet.lastError } }); } catch { packet.status = "failed"; packet.workflowState = "failed"; }
      continue;
    }
    if (!commit.changed) {
      if (packet.resultMarker === "BLOCKED") {
        try { transitionPacketWorkflow(packet, "blocked", { actor: "recover", reason: "packet reported BLOCKED", evidence: { markerAdvisory: "BLOCKED" } }); } catch { packet.status = "blocked"; packet.workflowState = "blocked"; }
        if (String(packet.lastError ?? "").startsWith("commit failed")) packet.lastError = null;
      }
      continue;
    }
    packet.commitSha = commit.commitSha;
    packet.changedFiles = commit.changedFiles;
    if (packet.resultMarker === "BLOCKED") {
      try { transitionPacketWorkflow(packet, "blocked", { actor: "recover", reason: "packet reported BLOCKED", evidence: { commitSha: commit.commitSha ?? null } }); } catch { packet.status = "blocked"; packet.workflowState = "blocked"; }
    } else {
      try { transitionPacketWorkflow(packet, "awaiting_integration", { actor: "recover", reason: "uncommitted packet changes committed during recover", evidence: { commitSha: commit.commitSha ?? null, changedFiles: commit.changedFiles.length } }); } catch { packet.status = "awaiting_integration"; packet.workflowState = "awaiting_integration"; }
      packet.lastError = null;
      packet.failureKind = null;
      packet.failureRetryable = null;
    }
    recovered.push({ id: packet.id, status: packet.status, commitSha: packet.commitSha, changedFiles: packet.changedFiles.length });
  }
  refreshSprintStats(sprint);
  const open = sprint.packets.filter((p) => ["queued", "running", "interrupted", "failed", "blocked", "no_changes", "awaiting_integration"].includes(p.status));
  sprint.status = open.some((p) => p.status === "awaiting_integration") ? "awaiting_integration" : (open.length ? "planned" : "integrated");
  persist();
  return { ok: true, sprintId: sprint.sprintId, recovered, recoveryGranularity: governance?.recovery?.granularity ?? "stage", stats: sprint.stats };
}

function prepareIntegrationWorktree({ sprint, integrationBranch, env = process.env }) {
  const integrationWt = path.join(sprint.worktreeRoot, "workbenches", "integration");
  const dispatchDir = dispatchDirOf(sprint, env);
  const lease = acquireLease({ dispatchDir, repoRoot: sprint.repoRoot, worktree: integrationWt, branch: integrationBranch, runId: runIdOf(sprint), workstreamId: sprint.workstreamId ?? null, kind: "integration", packetId: null, ownerPid: process.pid, env });
  try {
    const existingBranchSha = tryGit(sprint.repoRoot, ["rev-parse", "--verify", `refs/heads/${integrationBranch}`]);
    if (!isInsideWorktree(integrationWt)) {
      ensureWorktree({ repo: sprint.repoRoot, baseRef: existingBranchSha || sprint.baseSha, worktree: integrationWt, label: "integration" });
    }
    const current = tryGit(integrationWt, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (!current || current === "HEAD") {
      const co = tryGitWithError(integrationWt, ["checkout", "-q", "-B", integrationBranch]);
      if (!co.ok) throw Object.assign(new Error("cannot checkout integration branch: " + co.stderr), { code: "SPRINT_INTEGRATE_FAILED" });
    }
    sprint.integrationLease = { leaseId: lease.leaseId, worktree: integrationWt, storeDir: dispatchDir };
    return integrationWt;
  } catch (err) {
    releaseLease({ dispatchDir, leaseId: lease.leaseId, worktree: integrationWt });
    throw err;
  }
}

async function prepareIntegrationWorktreeAsync({ sprint, integrationBranch, env = process.env }) {
  const integrationWt = path.join(sprint.worktreeRoot, "workbenches", "integration");
  const dispatchDir = dispatchDirOf(sprint, env);
  const lease = acquireLease({ dispatchDir, repoRoot: sprint.repoRoot, worktree: integrationWt, branch: integrationBranch, runId: runIdOf(sprint), workstreamId: sprint.workstreamId ?? null, kind: "integration", packetId: null, ownerPid: process.pid, env });
  try {
    const existingBranchSha = await tryGitAsync(sprint.repoRoot, ["rev-parse", "--verify", `refs/heads/${integrationBranch}`]);
    if (!(await isInsideWorktreeAsync(integrationWt))) {
      await ensureWorktreeAsync({ repo: sprint.repoRoot, baseRef: existingBranchSha || sprint.baseSha, worktree: integrationWt, label: "integration" });
    }
    const current = await tryGitAsync(integrationWt, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (!current || current === "HEAD") {
      const co = await gitAsync(integrationWt, ["checkout", "-q", "-B", integrationBranch], { timeout: 60000 });
      if (!co.ok) throw Object.assign(new Error("cannot checkout integration branch: " + (co.stderr || co.stdout || co.error || "timeout")), { code: "SPRINT_INTEGRATE_FAILED" });
    }
    sprint.integrationLease = { leaseId: lease.leaseId, worktree: integrationWt, storeDir: dispatchDir };
    return integrationWt;
  } catch (err) {
    releaseLease({ dispatchDir, leaseId: lease.leaseId, worktree: integrationWt });
    throw err;
  }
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

// 「这个包有没有引入空白污染」只看它自己的提交。合并范围的 `git diff --check`
// 在 --no-ff 合并之后会把包分支自带的、别人早就提交进仓库的内容一起算进来
// （真实案例：包分支相对集成头带着 6309 个 verification/iterations 证据 html，
// 包因此为它没写过的尾随空格被判 verify_failed，5 个包反复被误杀）。
// 有 commitSha 且是普通提交时用 `git show --check` 精确判这一个提交；
// 没有提交信息或提交本身是合并提交时，才退回合并范围检查。
export function packetWhitespaceFailure(cwd, { commitSha = null, preMerge = null, branch = null } = {}) {
  const parents = commitSha ? tryGit(cwd, ["rev-list", "--parents", "-n", "1", commitSha]) : null;
  const plainCommit = Boolean(parents && parents.split(/\s+/).filter(Boolean).length === 2);
  let result;
  if (plainCommit) {
    result = tryGitWithError(cwd, ["show", "--check", "--format=", commitSha]);
  } else {
    const base = preMerge ? tryGit(cwd, ["merge-base", preMerge, branch || "HEAD"]) : null;
    const range = base && branch ? `${base}..${branch}` : (preMerge ? `${preMerge}..HEAD` : null);
    if (!range) return null;
    result = tryGitWithError(cwd, ["diff", "--check", range]);
  }
  if (result.ok) return null;
  return "git diff --check failed: " + String(result.stderr || result.stdout).slice(-500);
}

function integrateTargetPackets({ sprint, targets, persist, integrationWt, integrationBranch, verifyCommand }) {
  const results = [];
  const method = sprint.modeSnapshot?.method ?? sprint.modePlugin?.method ?? null;
  const setPacketState = (packet, to, reason, evidence = null) => {
    try { transitionPacketWorkflow(packet, to, { actor: "integrator", reason, evidence }); } catch {
      packet.status = to;
      packet.workflowState = to;
    }
  };
  for (const packet of targets) {
    const preMerge = tryGit(integrationWt, ["rev-parse", "HEAD"]);
    const already = gitIsAncestor(integrationWt, packet.branch, "HEAD");
    if (already) {
      setPacketState(packet, "integrated", "packet branch already merged in integration", { commitSha: packet.commitSha ?? null });
      packet.lastError = null;
      packet.integratedAt = packet.integratedAt || Date.now();
      packet.worktreeCleanupPending = true;
      applyIntegrationGateResults({ method, packet, passed: true, detail: "already merged; batch CI and explicit release pending" });
      results.push({ id: packet.id, status: packet.status, note: "already merged" });
      persist();
      continue;
    }
    let merge = tryGitWithError(integrationWt, ["merge", "--no-ff", "--no-edit", packet.branch]);
    if (!merge.ok && merge.timedOut) {
      // A killed git merge (machine under memory pressure) is not git's verdict
      // on the branch: abort and give the merge a second, longer chance before
      // demoting this packet to merge_conflict (which discards its worktree and
      // restarts the packet on a fresh branch).
      tryGit(integrationWt, ["merge", "--abort"]);
      merge = tryGitWithError(integrationWt, ["merge", "--no-ff", "--no-edit", packet.branch], { timeout: 300000 });
    }
    if (!merge.ok) {
      tryGit(integrationWt, ["merge", "--abort"]);
      packet.lastError = String(merge.stderr || merge.stdout || (merge.timedOut ? "merge timed out" : "merge failed")).slice(-800);
      setPacketState(packet, "merge_conflict", "merge into integration branch conflicted", { reason: packet.lastError });
      applyIntegrationGateResults({ method, packet, passed: false, detail: "merge conflict: " + packet.lastError.slice(0, 300) });
      results.push({ id: packet.id, status: packet.status, error: packet.lastError });
      persist();
      continue;
    }
    let failure = packetWhitespaceFailure(integrationWt, { commitSha: packet.commitSha ?? null, preMerge, branch: packet.branch });
    // Full batch verification is intentionally NOT run per packet here. It runs
    // once via `facet sprint ci` on the exact integration commit, and its
    // evidence is required before release/landing.
    if (failure) {
      if (preMerge) tryGit(integrationWt, ["reset", "--hard", preMerge]);
      packet.lastError = failure;
      setPacketState(packet, "verify_failed", "integration whitespace check failed", { reason: failure });
      applyIntegrationGateResults({ method, packet, passed: false, detail: failure.slice(0, 500) });
      results.push({ id: packet.id, status: packet.status, error: failure });
      persist();
      continue;
    }
    const integratedHead = tryGit(integrationWt, ["rev-parse", "HEAD"]);
    packet.lastError = null;
    packet.integratedAt = Date.now();
    packet.worktreeCleanupPending = true;
    packet.integrationHeadSha = integratedHead || null;
    setPacketState(packet, "integrated", "merged into integration batch; batch CI pending", { commitSha: packet.commitSha ?? null, integrationSha: integratedHead ?? null });
    applyIntegrationGateResults({ method, packet, passed: true, detail: "merged into integration batch; diff --check passed; batch CI and explicit release pending" });
    results.push({ id: packet.id, status: packet.status, head: integratedHead });
    persist();
  }
  const head = tryGit(integrationWt, ["rev-parse", "HEAD"]);
  sprint.integration = {
    ...(sprint.integration ?? {}),
    branch: integrationBranch,
    worktree: integrationWt,
    verifyCommand: verifyCommand ?? sprint.integration?.verifyCommand ?? null,
    head,
    headSha: head,
    mergeSha: head,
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

async function landIntegrationUnlocked({ sprint, persist, remote = "gitee", push = true, verifyCommand = null, timeoutMs = 600000, governance = null, env = process.env }) {
  if (!sprint.worktreeRoot) throw Object.assign(new Error("sprint has no worktreeRoot"), { code: "SPRINT_LAND_FAILED" });
  // Hard release gate: no CI evidence bound to the exact integration commit and
  // no recorded approval means main must not move. Per-packet landing is never
  // allowed; stop before touching any worktree or remote.
  const gov = governance || governanceOfSprint(sprint, env);
  const gate = evaluateReleaseGate(sprint, gov);
  if (!gate.ok) {
    sprint.releaseGate = gate;
    throw Object.assign(new Error(`release gate required (${gate.code}): ${gate.errors.map((e) => e.message).join("; ")}`), {
      code: "RELEASE_GATE_REQUIRED",
      details: { gate },
    });
  }
  const releaseSha = integrationHeadSha(sprint) || sprint.integration?.head || null;
  const integrationBranch = sprint.integration?.branch || sprintIntegrationBranch(sprint.sprintId);
  const integrationWt = path.join(sprint.worktreeRoot, "workbenches", "integration");
  const dispatchDir = dispatchDirOf(sprint, env);
  if (!push) {
    const wt = await prepareIntegrationWorktreeAsync({ sprint, integrationBranch, env });
    if (verifyCommand) {
      const v = await runProcessAsync("/bin/sh", ["-c", verifyCommand], { cwd: wt, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 });
      if (!v.ok) {
        throw Object.assign(new Error(`land verify failed (exit ${v.status}): ` + String((v.stderr || "") + "\n" + (v.stdout || "")).trim().slice(-600)), { code: "SPRINT_LAND_VERIFY_FAILED" });
      }
    }
    const head = await tryGitAsync(wt, ["rev-parse", "HEAD"]);
    sprint.integration = { ...(sprint.integration ?? {}), branch: integrationBranch, worktree: integrationWt, head, headSha: head, updatedAt: Date.now() };
    persist();
    return { ok: true, pushed: false, head };
  }

  // Land on a dedicated worktree rooted at the LATEST remote main. The live
  // integration worktree may be merged concurrently by the sprint runner, and
  // other agents also push main while a sprint runs. So:
  //  - fetch with an explicit refspec (never rely on ambiguous `gitee/main`);
  //  - merge the integration branch into a fresh remote-main checkout;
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
    try { releaseLease({ dispatchDir, worktree: landingWt }); } catch { /* ignore */ }
  };
  let lastError = null;
  const maxAttempts = 4;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const remoteMainSha = await fetchRemoteMain({ sprint, remote });
    await dropLanding();
    const landingLease = acquireLease({ dispatchDir, repoRoot: sprint.repoRoot, worktree: landingWt, branch: "main", runId: runIdOf(sprint), workstreamId: sprint.workstreamId ?? null, kind: "landing", packetId: null, ownerPid: process.pid, env });
    sprint.landingLease = { leaseId: landingLease.leaseId, worktree: landingWt, storeDir: dispatchDir };
    try {
      await ensureWorktreeAsync({ repo: sprint.repoRoot, baseRef: remoteMainSha, worktree: landingWt, label: "landing" });
      const currentTip = await tryGitAsync(sprint.repoRoot, ["rev-parse", "--verify", `refs/heads/${integrationBranch}`]);
      if (currentTip && !(await gitIsAncestorAsync(landingWt, currentTip, "HEAD"))) {
        const merge = await gitAsync(landingWt, ["merge", "--no-ff", "--no-edit", currentTip], { timeout: 180000 });
        if (!merge.ok) {
          await gitAsync(landingWt, ["merge", "--abort"], { timeout: 30000 });
          throw Object.assign(new Error(`land merge ${remote}/main conflict: ` + String(merge.stderr || merge.stdout || merge.error || "timeout").trim().slice(-500)), { code: "SPRINT_LAND_CONFLICT" });
        }
      }
      if (verifyCommand) {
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
      const integrationHead = (await tryGitAsync(sprint.repoRoot, ["rev-parse", "--verify", `refs/heads/${integrationBranch}`])) || sprint.integration?.head || releaseSha || null;
      const releaseRecord = {
        releaseId: gate.approval?.id ?? `rel-${landedAt}`,
        approvedBy: gate.approval?.approvedBy ?? null,
        approvedAt: gate.approval?.approvedAt ?? null,
        ciRunId: gate.ciRun?.id ?? null,
        ciProvider: gate.ciRun?.provider ?? null,
        ciRunUrl: gate.ciRun?.runUrl ?? null,
        ciWorkflow: gate.ciRun?.workflow ?? null,
        ciSha: gate.ciRun?.sha ?? null,
        integrationShaAtRelease: releaseSha,
        landedSha: head,
        landedAt,
        landedRemote: remote,
      };
      sprint.releases = (Array.isArray(sprint.releases) ? sprint.releases : []).map((r) =>
        gate.approval && r.id === gate.approval.id ? { ...r, ...releaseRecord, id: r.id } : r);
      sprint.lastRelease = releaseRecord;
      sprint.integration = {
        ...(sprint.integration ?? {}),
        branch: integrationBranch,
        worktree: integrationWt,
        head: integrationHead,
        headSha: integrationHead,
        landedSha: head,
        landedAt,
        landedRemote: remote,
        updatedAt: landedAt,
        lastLandError: null,
      };
      for (const p of sprint.packets) {
        if (p.status === "integrated" || p.workflowState === "integrated" || p.workflowState === "ci_passed" || p.workflowState === "awaiting_release") {
          p.landedAt = p.landedAt ?? landedAt;
          p.landedSha = p.landedSha ?? head;
          try {
            transitionPacketWorkflow(p, "landed", { actor: "release", reason: "release approved and landed to main", evidence: { releaseId: releaseRecord.releaseId, landedSha: head, ciRunId: releaseRecord.ciRunId, ciSha: releaseRecord.ciSha } });
          } catch { p.workflowState = "landed"; }
        }
      }
      await dropLanding();
      persist();
      let prunedBranches = [];
      try { prunedBranches = pruneMergedSprintBranches({ sprint, mainRev: head }); } catch { /* best-effort */ }
      return { ok: true, pushed: true, remote, head, landedSha: head, release: releaseRecord, prunedBranches };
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
  if (!priorCommit) priorCommit = packetDiffBase(wt, sprint, packet) || null;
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
  const reopenBase = packetDiffBase(wt, sprint, packet);
  packet.commitSha = priorCommit === reopenBase ? null : priorCommit;
  packet.changedFiles = (tryGit(wt, ["diff", "--name-only", `${reopenBase}..HEAD`]) || "").split(/\r?\n/).filter(Boolean);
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

// Packets that may be retired with an audited note. `queued` is included on
// purpose: a packet that never started can still become obsolete, e.g. another
// lane delivers and archives the same change before this sprint reaches it. The
// guard below refuses that shortcut while the change is still open in
// openspec/changes, so a queued packet can only be closed when its own change
// directory is already gone (archived/delivered elsewhere).
const CLOSEABLE_PACKET_STATUSES = new Set(["queued", "failed", "verify_failed", "interrupted", "blocked", "no_changes", "merge_conflict", "needs_attention"]);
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
    if (packet.status === "queued") {
      const stillOpen = openChangeDirForPacket(sprint, packet);
      if (stillOpen) {
        skipped.push({ id: packetId, reason: "CHANGE_STILL_OPEN", status: packet.status, details: { changeId: packet.changeId ?? null, changeDir: stillOpen } });
        continue;
      }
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
    settleSprintStatus(sprint);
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
  const env = deps.env ?? process.env;
  const dir = flags.dir ? path.resolve(flags.dir) : null;
  const persist = () => saveSprintRecord(sprint, { dir: dir ?? null });
  if (!sprint.worktreeRoot) sprint.worktreeRoot = path.join(dir ?? sprintStoreDir(env), sprint.sprintId);
  const integrationBranch = flags.branch ? String(flags.branch) : sprintIntegrationBranch(sprint.sprintId);
  const integrationWt = prepareIntegrationWorktree({ sprint, integrationBranch, env });
  const only = flags.only ? new Set(String(flags.only).split(",").map((s) => s.trim()).filter(Boolean)) : null;
  const verifyCommand = flags["verify-command"] ?? sprint.integration?.verifyCommand ?? null;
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
  const results = integrateTargetPackets({ sprint, targets, persist, integrationWt, integrationBranch, verifyCommand, timeoutMs });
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
    results,
    stats: summarizeSprintPackets(sprint.packets),
  };
}

/** Delete local sprint branches (`sprint/<sprintId>/*`) that are already merged into main. */
function pruneMergedSprintBranches({ sprint, mainRev = null, remote = "gitee" } = {}) {
  const repoRoot = sprint?.repoRoot;
  const sprintId = sprint?.sprintId;
  if (!repoRoot || !sprintId) return [];
  let rev = mainRev || null;
  if (!rev) {
    const candidates = [
      remote ? `refs/remotes/${remote}/main` : null,
      "refs/remotes/gitee/main",
      "refs/remotes/origin/main",
      "refs/heads/main",
    ].filter(Boolean);
    for (const cand of candidates) {
      const r = spawnSync("git", ["-C", repoRoot, "rev-parse", "--verify", "--quiet", cand], { encoding: "utf8", timeout: 30000 });
      if (r.status === 0) { rev = cand; break; }
    }
  }
  if (!rev) return [];
  const listed = spawnSync(
    "git",
    ["-C", repoRoot, "for-each-ref", "--merged", rev, "--format=%(refname:short)", `refs/heads/sprint/${sprintId}/`],
    { encoding: "utf8", timeout: 120000, maxBuffer: 8 * 1024 * 1024 }
  );
  if (listed.status !== 0) return [];
  const keep = `sprint/${sprintId}/integration`;
  const names = String(listed.stdout || "").split("\n").map((s) => s.trim()).filter(Boolean).filter((n) => n !== keep);
  const pruned = [];
  for (const name of names) {
    const del = spawnSync("git", ["-C", repoRoot, "branch", "-D", name], { encoding: "utf8", timeout: 60000 });
    if (del.status === 0) pruned.push(name);
  }
  return pruned;
}

function cleanupSprintRecord(sprint, { dir = null, env = process.env, pruneBranches = false } = {}) {
  const persist = () => saveSprintRecord(sprint, { dir: dir ?? (sprint._recordDir ?? null) });
  if (!sprint.worktreeRoot) sprint.worktreeRoot = path.join(dir ?? sprintStoreDir(env), sprint.sprintId);
  const method = sprint.modeSnapshot?.method ?? sprint.modePlugin?.method ?? null;
  const activeUnfinished = sprint.status === "running" && sprintHasUnfinishedPackets(sprint);
  // Only fully-landed packet checkouts are safe to reclaim. Everything that
  // can still hold WIP/evidence for a retry (interrupted/verify_failed/
  // blocked/merge_conflict/failed/needs_attention) is kept until an explicit
  // human cleanup after the work is truly finished.
  const removableStatuses = new Set(["integrated", "no_changes"]);
  let removed = 0;
  for (const packet of sprint.packets) {
    if (isStagedIncompletePacket(packet, method)) continue;
    if (removableStatuses.has(packet.status)) {
      if (removePacketWorktree({ sprint, packet })) removed += 1;
    }
  }
  const keep = new Map();
  for (const packet of sprint.packets) {
    if (!packet.worktree) continue;
    if (isStagedIncompletePacket(packet, method)) { keep.set(path.resolve(packet.worktree), packet); continue; }
    if (removableStatuses.has(packet.status)) continue;
    keep.set(path.resolve(packet.worktree), packet);
  }
  const wbRoot = path.join(sprint.worktreeRoot, "workbenches");
  const cleanupDispatchDir = sprint.integrationLease?.storeDir || sprint.dispatchDir || resolveSlotDispatchDir(env);
  // A live, unfinished sprint still owns its parked pool / unknown checkouts
  // and leases; never sweep them out from under the runner.
  if (!activeUnfinished && fs.existsSync(wbRoot)) {
    for (const name of fs.readdirSync(wbRoot)) {
      const full = path.join(wbRoot, name);
      if (keep.has(path.resolve(full))) continue;
      try {
        if (fs.existsSync(full)) {
          const r = spawnSync("git", ["-C", sprint.repoRoot, "worktree", "remove", "--force", full], { encoding: "utf8", timeout: 120000 });
          if (r.status !== 0 && fs.existsSync(full)) fs.rmSync(full, { recursive: true, force: true });
        }
        removed += 1;
      } catch { /* ignore */ }
      try { releaseLease({ dispatchDir: cleanupDispatchDir, worktree: full }); } catch { /* ignore */ }
    }
  }
  if (!activeUnfinished) {
    try { releaseLease({ dispatchDir: cleanupDispatchDir, worktree: path.join(wbRoot, "integration") }); } catch { /* ignore */ }
    try { releaseLease({ dispatchDir: cleanupDispatchDir, worktree: path.join(wbRoot, "landing") }); } catch { /* ignore */ }
  }
  // Recycled checkouts parked outside workbenches/ belong to this run too:
  // drop them with the rest of the run's worktrees (unless the run is live).
  const poolRoot = path.join(sprint.worktreeRoot, "pool");
  if (!activeUnfinished && fs.existsSync(poolRoot)) {
    for (const name of fs.readdirSync(poolRoot)) {
      const full = path.join(poolRoot, name);
      try {
        if (fs.existsSync(full)) {
          const r = spawnSync("git", ["-C", sprint.repoRoot, "worktree", "remove", "--force", full], { encoding: "utf8", timeout: 120000 });
          if (r.status !== 0 && fs.existsSync(full)) fs.rmSync(full, { recursive: true, force: true });
        }
        removed += 1;
      } catch { /* ignore */ }
      try { releaseLease({ dispatchDir: cleanupDispatchDir, worktree: full }); } catch { /* ignore */ }
    }
  }
  if (!activeUnfinished) tryGit(sprint.repoRoot, ["worktree", "prune"], { timeout: 30000 });
  const prunedBranches = pruneBranches ? pruneMergedSprintBranches({ sprint }) : [];
  persist();
  return { sprintId: sprint.sprintId, removed, prunedBranches };
}

function sprintRunnerLockAlive(record, { dir = null, env = process.env } = {}) {
  try {
    const root = record?.worktreeRoot || path.join(dir ?? sprintStoreDir(env), String(record?.sprintId ?? ""));
    const raw = JSON.parse(fs.readFileSync(path.join(root, "runner.lock"), "utf8"));
    return pidAlive(Number(raw?.pid));
  } catch { return false; }
}

function sprintHasUnfinishedPackets(record) {
  return (record?.packets ?? []).some((p) => ["queued", "running", "awaiting_integration"].includes(p.status));
}

// "Live" means: a sprint record still marked running/paused/interrupted,
// unfinished packets, resumable checkouts still on disk, or a live runner lock.
// A stale `status: "running"` left behind by a crashed runner used to be
// treated as garbage and had its whole worktree set swept — the exact bug that
// destroyed WIP during the 2027-01-02 upgrade. A crashed sprint is resumable,
// not reclaimable; cleanup of abandoned runs must be an explicit human action.
function sprintHasLiveWork(record, { dir = null, env = process.env } = {}) {
  if (!record) return false;
  if (["running", "paused", "interrupted"].includes(record.status)) return true;
  if (sprintHasUnfinishedPackets(record)) return true;
  if ((record.packets ?? []).some((p) => p?.worktree && RESUMABLE_WORKTREE_STATUSES.has(p.status) && fs.existsSync(p.worktree))) return true;
  return sprintRunnerLockAlive(record, { dir, env });
}

function runCleanup({ flags }) {
  const dir = flags.dir ? path.resolve(flags.dir) : null;
  const pruneBranches = Boolean(flags["prune-branches"]);
  if (flags["all-sprints"]) {
    const records = listSprintRecords({ dir });
    const sprints = [];
    let removed = 0;
    let skipped = 0;
    let prunedBranches = 0;
    for (const record of records) {
      if (sprintHasLiveWork(record, { dir })) {
        skipped += 1;
        sprints.push({ sprintId: record.sprintId, skipped: "active" });
        continue;
      }
      const res = cleanupSprintRecord(record, { dir, pruneBranches });
      removed += res.removed;
      prunedBranches += res.prunedBranches.length;
      sprints.push({ sprintId: record.sprintId, removed: res.removed, ...(pruneBranches ? { prunedBranches: res.prunedBranches.length } : {}) });
    }
    return { ok: true, allSprints: true, sprints, skipped, removed, ...(pruneBranches ? { prunedBranches } : {}), freeDiskMb: diskFreeMb(dir ?? sprintStoreDir(process.env)) };
  }
  const sprint = loadRecordOrThrow(flags);
  const res = cleanupSprintRecord(sprint, { dir, pruneBranches });
  return { ok: true, sprintId: sprint.sprintId, removed: res.removed, ...(pruneBranches ? { prunedBranches: res.prunedBranches.length, prunedBranchNames: res.prunedBranches } : {}), freeDiskMb: diskFreeMb(sprint.repoRoot) };
}

async function runLand({ flags, deps = {} }) {
  const sprint = loadRecordOrThrow(flags);
  const dir = flags.dir ? path.resolve(flags.dir) : null;
  const persist = () => saveSprintRecord(sprint, { dir: dir ?? (sprint._recordDir ?? null) });
  if (!sprint.worktreeRoot) sprint.worktreeRoot = path.join(dir ?? sprintStoreDir(process.env), sprint.sprintId);
  const remote = String(flags.remote ?? flags["land-remote"] ?? "gitee");
  const push = !flags["no-push"];
  const env = deps.env ?? process.env;
  const governance = governanceOfSprint(sprint, env);
  const timeoutMs = intFlag(flags["timeout-ms"], "timeout-ms", { min: 1000, max: 3600000, fallback: 600000 });
  try {
    const res = await landIntegration({ sprint, persist, remote, push, verifyCommand: flags["verify-command"] ?? null, timeoutMs, governance, env });
    return { ...res, sprintId: sprint.sprintId };
  } catch (err) {
    sprint.integration = { ...(sprint.integration ?? {}), lastLandError: String(err?.message ?? err).slice(-700), lastLandAttemptAt: Date.now() };
    if (sprint.status === "integrated" && hasUnlandedIntegratedPackets(sprint)) sprint.status = "partially_integrated";
    persist();
    throw err;
  }
}

async function ensureIntegrationWorktreeForCi({ sprint, env }) {
  const integrationBranch = sprint.integration?.branch || sprintIntegrationBranch(sprint.sprintId);
  let worktree = integrationWorktreeDir(sprint);
  if (!worktree || !fs.existsSync(worktree) || !tryGit(worktree, ["rev-parse", "--is-inside-work-tree"])) {
    worktree = await prepareIntegrationWorktreeAsync({ sprint, integrationBranch, env });
  }
  const head = tryGit(worktree, ["rev-parse", "HEAD"]);
  if (!head) throw Object.assign(new Error("cannot resolve integration worktree HEAD"), { code: "CI_SHA_MISSING" });
  const recorded = integrationHeadSha(sprint);
  if (recorded && recorded !== head) {
    throw Object.assign(new Error(`integration worktree HEAD ${head.slice(0, 12)} does not match recorded integration head ${recorded.slice(0, 12)}; re-run integrate before CI`), {
      code: "CI_HEAD_MISMATCH",
      details: { worktreeHead: head, recordedHead: recorded },
    });
  }
  sprint.integration = {
    ...(sprint.integration ?? {}),
    head,
    headSha: head,
    mergeSha: sprint.integration?.mergeSha || head,
    worktree,
    branch: integrationBranch,
    updatedAt: Date.now(),
  };
  return { worktree, head };
}

async function runCi({ flags, deps = {} }) {
  const env = deps.env ?? process.env;
  const sprint = loadRecordOrThrow(flags);
  const dir = flags.dir ? path.resolve(flags.dir) : null;
  const persist = () => saveSprintRecord(sprint, { dir: dir ?? (sprint._recordDir ?? null), env });
  if (!sprint.worktreeRoot) sprint.worktreeRoot = path.join(dir ?? sprintStoreDir(env), sprint.sprintId);
  let integrationInfo;
  try {
    integrationInfo = await ensureIntegrationWorktreeForCi({ sprint, env });
  } catch (err) {
    throw err;
  }
  const governance = governanceOfSprint(sprint, env);
  if (governance?.release?.mode === "none" && !flags.provider) {
    throw Object.assign(new Error("this workflow has release.mode=none; batch CI/release is not applicable"), { code: "RELEASE_NOT_ALLOWED" });
  }
  const configuredProvider = governance?.verification?.ciProvider ?? "local";
  const provider = String(flags.provider ?? configuredProvider).trim() || configuredProvider;
  const timeoutMs = intFlag(flags["timeout-ms"], "timeout-ms", { min: 1000, max: 7200000, fallback: 3600000 });
  const verifyCommand = flags["verify-command"] ?? sprint.integration?.verifyCommand ?? sprint.verifyCommand ?? null;
  const modeExec = sprint.modeSnapshot?.execution ?? sprint.modePlugin?.execution ?? {};
  const centralVerify = resolveCentralVerify({ modeExecution: modeExec, flags, sprintIntegration: sprint.integration });
  const effectiveVerifyCommand = verifyCommand ?? centralVerify?.command ?? null;
  if (effectiveVerifyCommand) sprint.integration = { ...(sprint.integration ?? {}), verifyCommand: effectiveVerifyCommand };
  let outcome;
  if (provider === "github-actions" && centralVerify && !flags.workflow) {
    // Fast-sprint and other centralVerify modes run one GitHub Actions preview
    // gate for the whole batch (public snapshot -> preview branch -> workflow).
    // Evidence is recorded as a tide-ci-run/1 receipt bound to the exact
    // integration SHA, so the explicit release gate can verify it.
    const sha = integrationHeadSha(sprint);
    const batchId = `${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${String(sha || "head").slice(0, 7)}`;
    const packetIds = (sprint.packets ?? []).filter((p) => p.status === "integrated" && !p.landedAt && !p.landedSha).map((p) => p.id);
    const verifyRunner = deps.runCentralVerify ?? runCentralVerify;
    const verification = await verifyRunner({
      sprintId: sprint.sprintId,
      batchId,
      packetIds,
      worktree: integrationInfo.worktree,
      verifiedCommit: sha,
      command: centralVerify.command,
      timeoutMs: centralVerify.timeoutMs ?? timeoutMs,
      env,
    });
    const verifier = verification?.verifier ?? null;
    const ok = Boolean(verification?.ok);
    const outputText = [verification?.outputTail, verification?.error, verifier ? JSON.stringify(verifier) : ""].filter(Boolean).join("\n");
    const entry = appendCiRun(sprint, {
      provider: "github-actions",
      sha,
      integrationSha: sha,
      workflow: flags.workflow ?? "ci.yml",
      command: centralVerify.command,
      runId: verifier?.runId ?? null,
      runUrl: verifier?.runUrl ?? null,
      status: ok ? "passed" : "failed",
      conclusion: verifier?.conclusion ?? verification?.status ?? null,
      exitCode: verification?.exitCode ?? null,
      startedAt: verification?.startedAt ?? null,
      finishedAt: verification?.finishedAt ?? null,
      logTail: outputText.slice(-4000),
      error: ok ? null : { code: verification?.timedOut ? "CI_TIMEOUT" : "CI_FAILED", message: String(verifier?.error?.message ?? verification?.error ?? `central verification ${verification?.status ?? "failed"}`).slice(-500) },
    });
    const existingVerifications = Array.isArray(sprint.integration?.verifications) ? sprint.integration.verifications : [];
    sprint.integration = { ...(sprint.integration ?? {}), verifications: [...existingVerifications, { ...verification, batchId: verification?.batchId ?? batchId, verifiedCommit: verification?.verifiedCommit ?? sha }].slice(-50) };
    outcome = { ok, run: entry, error: entry.error, verification };
  } else if (provider === "github-actions") {
    const runner = deps.runGithubActionsCi ?? runGithubActionsCi;
    const pollMs = Math.max(100, Number(env.TIDE_CI_POLL_MS ?? 5000) || 5000);
    outcome = await runner(sprint, {
      workflow: flags.workflow ?? null,
      ref: flags.ref ?? null,
      remote: flags.remote ?? sprint.integration?.ciRemote ?? sprint.integration?.landRemote ?? "origin",
      repoDir: integrationInfo.worktree,
      timeoutMs,
      pollMs,
      wait: flags.observe !== true,
      env,
    });
  } else if (provider === "local") {
    const runner = deps.runLocalCi ?? runLocalCi;
    outcome = await runner(sprint, { command: effectiveVerifyCommand, cwd: integrationInfo.worktree, timeoutMs, env });
  } else {
    throw Object.assign(new Error(`unsupported CI provider: ${provider} (use github-actions or local)`), { code: "CI_PROVIDER_UNSUPPORTED", details: { provider } });
  }
  persist();
  const gate = evaluateReleaseGate(sprint, governance);
  return {
    ok: Boolean(outcome?.ok),
    sprintId: sprint.sprintId,
    provider,
    workflow: outcome?.run?.workflow ?? flags.workflow ?? null,
    sha: integrationHeadSha(sprint),
    ciRun: outcome?.run ?? null,
    error: outcome?.error ?? null,
    releaseGate: gate,
    nextAction: !outcome?.ok
      ? null
      : (gate.ok ? "ready for release: facet sprint release --id <sprintId> --approve --by <name> (or land with --land)"
        : `facet sprint release --id ${sprint.sprintId} --approve --by <name>`),
  };
}

async function runRelease({ flags, deps = {} }) {
  const env = deps.env ?? process.env;
  const sprint = loadRecordOrThrow(flags);
  const dir = flags.dir ? path.resolve(flags.dir) : null;
  const persist = () => saveSprintRecord(sprint, { dir: dir ?? (sprint._recordDir ?? null) });
  if (!sprint.worktreeRoot) sprint.worktreeRoot = path.join(dir ?? sprintStoreDir(env), sprint.sprintId);
  const governance = governanceOfSprint(sprint, env);
  const before = evaluateReleaseGate(sprint, governance);
  if (!flags.approve) {
    return {
      ok: true,
      sprintId: sprint.sprintId,
      released: false,
      checkedOnly: true,
      gate: before,
      releaseState: summarizeReleaseState(sprint, governance),
    };
  }
  const by = String(flags.by ?? "").trim();
  if (!by) throw Object.assign(new Error("facet sprint release --approve requires --by <approver>"), { code: "RELEASE_APPROVER_REQUIRED" });
  // Apart from the approval itself, all release prerequisites must already be
  // satisfied before an approval can be recorded. This enforces `ci` -> `release`.
  const blockingBeforeApproval = before.errors.filter((e) => e.code !== "RELEASE_APPROVAL_REQUIRED");
  if (blockingBeforeApproval.length) {
    throw Object.assign(new Error(`release gate blocked (${blockingBeforeApproval[0].code}): ${blockingBeforeApproval.map((e) => e.message).join("; ")}`), {
      code: "RELEASE_GATE_REQUIRED",
      details: { gate: before },
    });
  }
  const approvalRes = recordReleaseApproval(sprint, {
    by,
    note: flags.note ?? "",
    ciRun: before.ciRun,
    sha: integrationHeadSha(sprint),
  });
  if (!approvalRes.ok) throw Object.assign(new Error(approvalRes.error.message), { code: approvalRes.error.code });
  sprint.releaseApprovalLog = [...(Array.isArray(sprint.releaseApprovalLog) ? sprint.releaseApprovalLog : []), {
    at: Date.now(), releaseId: approvalRes.approval.id, approvedBy: by, note: approvalRes.approval.note ?? null, sha: approvalRes.approval.sha, ciRunId: approvalRes.approval.ciRunId ?? null,
  }].slice(-50);
  persist();
  const afterApproval = evaluateReleaseGate(sprint, governance);
  if (!afterApproval.ok) {
    throw Object.assign(new Error(`release gate incomplete after approval (${afterApproval.code}): ${afterApproval.errors.map((e) => e.message).join("; ")}`), {
      code: "RELEASE_GATE_REQUIRED",
      details: { gate: afterApproval },
    });
  }
  let landResult = null;
  if (flags.land) {
    const timeoutMs = intFlag(flags["timeout-ms"], "timeout-ms", { min: 1000, max: 3600000, fallback: 600000 });
    landResult = await landIntegration({
      sprint,
      persist,
      remote: String(flags.remote ?? flags["land-remote"] ?? "gitee"),
      push: true,
      verifyCommand: flags["verify-command"] ?? null,
      timeoutMs,
      governance,
      env,
    });
  }
  persist();
  return {
    ok: true,
    sprintId: sprint.sprintId,
    released: Boolean(landResult),
    approval: approvalRes.approval,
    gate: evaluateReleaseGate(sprint, governance),
    ...(landResult ? { landed: landResult } : { nextAction: `facet sprint land --id ${sprint.sprintId} --remote ${String(flags.remote ?? flags["land-remote"] ?? "gitee")}` }),
  };
}

function runWorktreeSweep({ flags, deps = {} }) {
  const env = deps.env ?? process.env;
  const dispatchDir = resolveSlotDispatchDir(env);
  const report = sweepOrphanLeases({ dispatchDir, removeWorktrees: !flags["keep-worktrees"] });
  return { ok: true, sprintId: null, command: "worktree sweep", dispatchDir, ...report, summary: leaseSweepSummary(dispatchDir) };
}

function runWorktreeGc({ flags, deps = {} }) {
  const env = deps.env ?? process.env;
  const protect = String(flags.protect ?? "").split(path.delimiter).map((s) => s.trim()).filter(Boolean);
  const olderThanDays = flags["older-than-days"] !== undefined ? Number(flags["older-than-days"]) : 7;
  if (!Number.isFinite(olderThanDays) || olderThanDays < 0) {
    throw Object.assign(new Error("--older-than-days must be a non-negative number"), { code: "USAGE" });
  }
  const report = gcMergedWorktrees({
    root: flags.root ? path.resolve(String(flags.root)) : null,
    env,
    olderThanDays,
    apply: Boolean(flags.apply),
    includeDirty: Boolean(flags["include-dirty"]),
    protect,
    backupDir: flags["backup-dir"] ? path.resolve(String(flags["backup-dir"])) : null,
  });
  return { ...report, command: "worktree gc" };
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
  const effectiveFlags = { ...flags, id, "auto-integrate": autoIntegrate, ...(modeExec.harness && flags.harness === undefined ? { harness: modeExec.harness } : {}), ...(modeExec.timeoutMs != null && flags["timeout-ms"] === undefined ? { "timeout-ms": String(modeExec.timeoutMs) } : {}) };
  const result = await runRun({ flags: effectiveFlags, deps });
  // Keep the runner lock while integrating/verifying/finalizing: the
  // supervisor's run GC (`cleanup --all-sprints`) treats a held lock as live
  // work and will not delete this run's worktrees out from under us.
  let releasePostLock = null;
  {
    const lockRecord = readSprintRecord(id, { dir, env });
    if (lockRecord) {
      try {
        releasePostLock = acquireRunnerLock({ sprintId: id, worktreeRoot: lockRecord.worktreeRoot || path.join(dir ?? sprintStoreDir(env), id) });
      } catch { releasePostLock = null; }
    }
  }
  // If a previous runner died after committing packets but before integrating
  // them, finish integration now. Landing main is never automatic: it requires
  // `facet sprint ci` evidence plus an explicit `facet sprint release` approval.
  let postIntegrate = null;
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
    const integrateOut = await runIntegrate({ flags: { ...flags, id, "auto-integrate": autoIntegrate, "verify-command": flags["verify-command"] ?? latest?.integration?.verifyCommand ?? undefined }, deps });
    postIntegrate = { integrated: integrateOut.integrated, results: integrateOut.results };
  }
  // Unified verification: once a batch has integrated packets on an exact
  // integration head SHA and no CI receipt exists for that SHA yet, run the
  // local batch verify automatically. Landing remains separate and always
  // requires an explicit release approval + allowed-provider CI receipt.
  let autoBatchVerify = null;
  if (autoIntegrate && !flags["no-auto-verify"]) {
    const afterIntegrate = readSprintRecord(id, { dir, env });
    const head = integrationHeadSha(afterIntegrate ?? {});
    const integrated = (afterIntegrate?.packets ?? []).filter((p) => p.status === "integrated").length;
    const governance = afterIntegrate ? governanceOfSprint(afterIntegrate, env) : null;
    const modeExec = afterIntegrate?.modeSnapshot?.execution ?? afterIntegrate?.modePlugin?.execution ?? {};
    const hasReceiptForHead = (afterIntegrate?.ciRuns ?? []).some((run) => run && run.sha === head && ["passed", "failed", "failed_setup", "error", "canceled", "cancelled"].includes(String(run.status)));
    const hasVerifyCommand = Boolean(flags["verify-command"] || afterIntegrate?.integration?.verifyCommand || afterIntegrate?.verifyCommand || resolveCentralVerify({ modeExecution: modeExec, flags: {}, sprintIntegration: afterIntegrate?.integration ?? null })?.command);
    if (head && integrated > 0 && governance?.release?.mode !== "none" && modeExec.autoBatchVerify !== false && hasVerifyCommand && (postIntegrate?.integrated > 0 || !hasReceiptForHead)) {
      try {
        const ciOut = await runCi({ flags: { ...flags, id, provider: "local", "verify-command": flags["verify-command"] ?? afterIntegrate?.integration?.verifyCommand ?? undefined }, deps });
        autoBatchVerify = { ok: Boolean(ciOut?.ok), provider: ciOut?.provider ?? "local", sha: ciOut?.sha ?? head, ciRun: ciOut?.ciRun ?? null, error: ciOut?.error ?? null };
      } catch (err) {
        autoBatchVerify = { ok: false, provider: "local", sha: head, error: { code: err?.code ?? "AUTO_VERIFY_FAILED", message: String(err?.message ?? err).slice(0, 500) } };
      }
    }
  }
  // Run lifecycle end: once no packet is left to resume, reclaim the run's
  // workbenches (packet worktrees, integration/landing checkouts, pool slots)
  // and prune merged sprint branches. Without this a finished 52-packet batch
  // leaves ~10-15GB of checkouts behind until someone notices the disk is full.
  let finalized = null;
  if (!flags["no-auto-cleanup"] && !flags["dry-run"]) {
    const cleanupRecord = readSprintRecord(id, { dir, env });
    if (cleanupRecord && !sprintHasUnfinishedPackets(cleanupRecord)) {
      try {
        const cleaned = cleanupSprintRecord(cleanupRecord, { dir, env, pruneBranches: true });
        finalized = { removed: cleaned.removed, prunedBranches: cleaned.prunedBranches.length };
      } catch (err) {
        finalized = { error: String(err?.message ?? err).slice(0, 300) };
      }
    }
  }
  if (releasePostLock) { try { releasePostLock(); } catch { /* ignore */ } }
  const finalRecord = readSprintRecord(id, { dir, env });
  const finalName = finalRecord ? resolveSprintName(finalRecord) : null;
  const finalGate = finalRecord ? evaluateReleaseGate(finalRecord, governanceOfSprint(finalRecord, env)) : null;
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
    autoBatchVerify,
    ...(finalized ? { finalized } : {}),
    releaseGate: finalGate,
    nextAction: finalGate && !finalGate.ok && finalGate.code === "RELEASE_CI_REQUIRED" || finalGate?.code === "RELEASE_CI_SHA_MISMATCH" || finalGate?.code === "RELEASE_CI_NOT_PASSED"
      ? "facet sprint ci --id " + id
      : (finalGate && !finalGate.ok && finalGate.code === "RELEASE_APPROVAL_REQUIRED" ? `facet sprint release --id ${id} --approve --by <name>` : null),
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
    if (positional[0] === "worktree") {
      const sub = String(positional[1] ?? "");
      if (sub === "sweep" && positional.length <= 2) {
        const result = runWorktreeSweep({ flags, deps });
        outputJson(result, log);
        return 0;
      }
      if (sub === "gc" && positional.length <= 2) {
        const result = runWorktreeGc({ flags, deps });
        outputJson(result, log);
        return result.ok === false ? 1 : 0;
      }
      throw Object.assign(new Error("usage: facet sprint worktree sweep [--json] | facet sprint worktree gc [--root dir] [--older-than-days 7] [--apply] [--include-dirty] [--protect path[:path]] [--backup-dir dir] [--json]"), { code: "USAGE" });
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
    else if (cmd === "ci") result = await runCi({ flags, deps });
    else if (cmd === "release") result = await runRelease({ flags, deps });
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
