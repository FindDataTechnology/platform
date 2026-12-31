// ── Child manager (add-a2a-agent-serving 4.4; add-agent-residency 3.x) ──────
//
// Reconciles the runner's children with the registry's served-agent list
// (poll-driven), bounds concurrency by queueing (never evicting a busy child),
// and drains on upgrade/undeploy. Residency (add-agent-residency, ADR-0010):
// idle children are NOT reaped on a timer — they stay resident until the host
// memory budget demotes the idle-most into the warm zone (process stopped,
// home/state on disk, next touch re-warms in seconds). Paused agents (the
// registry's metadata flag) sit in the warm zone by definition and answer
// callers with an explicit error.

import http from "node:http";
import { appendFileSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, existsSync } from "node:fs";
import { execFileSync, execSync } from "node:child_process";
import path from "node:path";
import { AgentChild } from "./child.js";
import { TenantFairQueue, tenantPolicyOf, tenantQueueTimeoutOf } from "./scheduler.js";

// Best-effort RSS of a pid in bytes (Linux /proc first — the runner's
// container home; macOS ps for local runs). null when unknown: the caller
// falls back to the fixed per-agent planning cost.
function sampleRssBytes(pid) {
  if (!pid || !Number.isFinite(pid)) return null;
  // win32: neither /proc nor a ps that accepts -o rss exists here — short-circuit
  // instead of feeding the poll loop a subprocess error every beat (windows-admin
  // drill 2026-11-06: each poll logged "ps is not a command here").
  if (process.platform === "win32") return null;
  try {
    const status = readFileSync(`/proc/${pid}/status`, "utf8");
    const m = /VmRSS:\s+(\d+)\s+kB/.exec(status);
    if (m) return Number(m[1]) * 1024;
  } catch { /* not linux, or the process is gone */ }
  try {
    const out = execSync(`ps -o rss= -p ${pid}`, { encoding: "utf8" });
    const kb = Number(String(out).trim());
    if (Number.isFinite(kb) && kb > 0) return kb * 1024;
  } catch { /* gone */ }
  return null;
}

// Cumulative CPU time a pid has consumed, in ms (Linux /proc). null when
// unknown. Fair billing needs the turn's actual compute, not wall time: an
// agent waiting on the model burns almost no CPU, and charging wall minutes
// for that is exactly the unfairness this meter exists to remove.
function sampleCpuMs(pid) {
  if (!pid || !Number.isFinite(pid) || process.platform === "win32") return null;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    // rest[0] is field 3 (state); utime/stime are fields 14/15.
    const utime = Number(rest[11]);
    const stime = Number(rest[12]);
    if (!Number.isFinite(utime) || !Number.isFinite(stime)) return null;
    const hz = 100; // Linux USER_HZ; both modern amd64 and arm64 use 100
    return ((utime + stime) * 1000) / hz;
  } catch { return null; }
}

// Liveness probe by signal 0: throws ESRCH for a dead pid, succeeds (or EPERM)
// for a live one. Entries whose pid is not a number yet (pre-start) are the
// floor's original domain and stay out of this check.
function pidAlive(pid) {
  if (!pid || !Number.isFinite(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM";
  }
}

// Flatten a dsh usage payload to a token count; null when absent (metering
// records the turn without tokens rather than guessing). Two shapes: OpenAI
// totals (total_tokens/totalTokens/tokens) first, then the dsh harness shape
// the pi-ai adapter emits on EVERY terminal event — separate camelCase
// input/output counts with no total field, which is why 700/700 live meter
// rows read tokens:null before this (live finding 2026-10-14; cache counts
// stay excluded — the sum is input+output, the spec's 合计口径).
function tokensOf(usage) {
  if (!usage || typeof usage !== "object") return null;
  const t = usage.total_tokens ?? usage.totalTokens ?? usage.tokens;
  if (Number.isFinite(Number(t))) return Number(t);
  const input = Number(usage.inputTokens ?? usage.input_tokens);
  const output = Number(usage.outputTokens ?? usage.output_tokens);
  if (Number.isFinite(input) && Number.isFinite(output)) return input + output;
  return null;
}
import { agentKeyFor, materializeAgentHome, materializePackHome, mcpEntry, connectorBindingEntries, packPodEligibility, podKeyFor, applyBillingKey, applyDeploymentSecrets, billingKeyFromHome, workspaceChildEnv, claimUnitFromDescriptor, SHARED_CLAIM_MODE, resolveChildIsolationPolicy } from "./compose.js";
import { deliverDeferredMcp } from "./mcp-deferred.js";
import { claimUnit, renewUnit, releaseUnit, CLAIM_HEARTBEAT_MS } from "./shared-workspace-claim.js";
import { DEFAULT_HEARTBEAT_TIMEOUT_MS, createExecutionLeaseTable } from "./execution-lease.mjs";
import { materializeAcpWorkspace, acpMcpServers, acpCredentialEnv, acpSecretsRefusal, inputRequestOwnerOf } from "./compose-acp.js";
import { openSessionAbility } from "./session-workspace.js";
import { PLATFORM_HOME_NAMESPACES, WS_NAMESPACE } from "./home-namespaces.js";
import { MemoryCapture, compactJsonText } from "./memory-capture.js";
import { MEMORY_DISCIPLINE, dshMemoryMount, acpMemoryMount, memoryNamespaceFor, podMemoryNamespace } from "@finddatatechnology/yongyi-client";
import { ACP_MEMORY_OVERLAY } from "./memory-discipline-acp.js";
import { buildMemoryPreface } from "./memory-preface.js";

// Cold-start respawn escalation (fix-agent-serving-stability 2.2): after the
// child's own initialize retries are exhausted, the manager retries the
// WHOLE spawn this many extra times — fresh dsh process each — with this
// backoff between attempts. The in-process window covers the adapter-
// registration race; this loop covers a boot that lost it anyway or came up
// broken. Error code -32004: below the child's -32000..-32003 turn codes
// and the facade's -32032/-32033; it means "this agent could not start",
// never "this turn failed".
const RESPAWN_ATTEMPTS = 3;
const RESPAWN_BACKOFF_MS = [2_000, 4_000, 8_000];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Which hosted shared-workspace disks to bill, and to whom (openspec:
// meter-hosted-workspace-disk). Pure — unit-tested without spawning children.
// A disk is billable only when: a member declares a shared workspace with an
// ABSOLUTE root (a relative/unknown root is not a hosted disk we can measure),
// and a deployer is attributable (the member's deployer_email, else the runner's
// feed owner). Unattributable disks are dropped — never billed to "someone".
// Deduped by root: N members of one disk yield one entry, not N.
export function hostedWorkspaceDisks(entries, feedOwner = "") {
  const byRoot = new Map(); // root -> deployer (first non-empty wins, then dedup)
  for (const entry of entries) {
    const ws = entry?.metadata?.workspace;
    const shared = ws?.shared;
    if (ws?.enabled !== true || !shared || typeof shared !== "object") continue;
    // The root NAMES the disk: whitespace around it is not part of the name.
    // Every other face of this declaration trims before deciding —
    // `agent-runner/compose.js` materializes `root.trim()`, `lib/agent-serving.js`
    // composes the trimmed root, `normalizeFleetWorkspace` stores a trimmed root.
    // Reading the raw string here split one disk three ways: `" /srv/ws"` is not
    // absolute ⇒ the hosted disk compose DID mount went unbilled, while
    // `"/srv/ws "` is absolute but a different dedup key ⇒ billed twice.
    const root = typeof shared.root === "string" ? shared.root.trim() : "";
    if (!root || !path.isAbsolute(root)) continue;
    if (byRoot.has(root) && byRoot.get(root)) continue; // already have a deployer
    const deployer = String(entry?.metadata?.deployer_email || feedOwner || "").toLowerCase();
    byRoot.set(root, deployer);
  }
  return [...byRoot.entries()]
    .filter(([, deployer]) => deployer)
    .map(([root, deployer]) => ({ root, deployer }));
}

import { scrubbedChildEnv } from "./child.js";
import { DshHarnessAdapter } from "./harness/dsh.js";
import { createHarnessRegistry, DEFAULT_HARNESS, harnessRoute } from "./harness/registry.js";
import { createNotifier } from "./notify.js";
import { createMatters } from "./matters.js";
import { createConnectorActions } from "./connector-actions.js";
import { maskSecretRef, resolveAgentPort } from "../lib/agent-serving.js";
import { resolveSubagents } from "../lib/runtime-profiles.js";
import { subagentTurnPacket, splitUsage, runnerEntryIdentity } from "../lib/subagent-metering.js";
import { createAgentApp } from "./a2a.js";
import {
  FLEET_BRIDGE_SERVERS,
  fleetBridgeMcpRows,
  fleetBridgeAcpRows,
  recordAcpBridgeSkip,
  effectiveFleetAllowedTools,
  fleetBridgeTrimmedServers,
  recordBridgeTrim,
} from "./fleet-bridge-rows.js";
import { decide as acpDecide, policyContext as acpPolicyContext } from "./acp-permission-policy.js";
import { orphanHomes } from "./orphan-homes.js";

// Never print a credential, but do make two of them distinguishable in a log:
// a fixed prefix plus the length is enough to tell "same key" from "different
// key" without leaking either.
const maskKeyPrefix = (v) => (typeof v === "string" && v ? `${v.slice(0, 6)}…(${v.length})` : "none");

// Per-session reap window (add-caller-preferences): minimal copy of the
// facade's parseReapWindow (fd-wanxing wanxing-facade a2a.js) — one
// definition, two repos, keep the two in lockstep (the slugFor discipline).
// Accepts a context id ("wx:…") or a session name ("srv-wx-…"); returns
// minutes or null (null = the runner's platform default). The `x` suffix
// cannot occur inside the hex digest, so an unencoded hash never matches.
export function parseReapWindow(value) {
  const body = String(value ?? "").replace(/^wx:/, "").replace(/^srv-wx-/, "");
  const m = body.match(/^(\d{1,6})x(?:-|$)/);
  return m ? Number(m[1]) : null;
}

// The bare sessionKeyFor tail of an on-disk session name — pod homes prefix
// wire ids with `<agentKey>--` (child.js wireSessionId), solo names are their
// own tail. Returns null when the name is not an external-context session.
// Splits on the LAST `--`: agent keys are single-dash alphabets, so the tail
// is always the unprefixed session id.
function externalContextTail(name) {
  const idx = name.lastIndexOf("--");
  const tail = idx >= 0 ? name.slice(idx + 2) : name;
  return tail.startsWith("srv-wx-") ? tail : null;
}

export class ChildManager {
  #slotWaiters = new Set(); // capacity-queue interval timers, cleared on shutdown
  #slotLeases = new Map(); // childKey → tenant-fair slot lease (released via #dropChild)
  #sessionAbilities = new Map(); // `${childKey}\0${sessionId}` → 会话能力树（execution-plane-decoupling P1）
  #podLaneWaiters = new Set(); // pod in-flight-lane interval timers, cleared on shutdown
  #listeners = new Map(); // agentKey → http server (per-agent port, upstream #1734)
  #listenerWarnAt = new Map(); // agentKey → last bind-failure warn ts (log throttle, retries unthrottled)
  #quotaAlerted = new Set(); // workspace over-quota episodes already reported
  #harnessRejects = new Map(); // agentKey → rejected harness name (fail-fast-unsupported-harness)
  // Per-deployment memory tokens (add-fleet-memory-v1): the runner token is
  // capture-only, so the agent-side MCP mount uses a deployment-scoped token
  // minted by the service at first spawn and cached here.
  #memoryTokens = new Map();
  // Billing-failure parking (add-billing-failure-parking D2): process-local,
  // automatic, self-healing — deliberately NOT the registry-marked deployer
  // pause (pausedKeys). agentKey → {reason, detail, since}.
  #parked = new Map();
  // The compose-time pin record per role (D3): agentKey → {keyValue, baseUrl,
  // providerType} — the exact key the child bills on, captured where
  // applyBillingKey pins it (or the runner-level fallback). Lifetime equals
  // the pin's: refreshed and park-clearing on every spawn.
  #billingPins = new Map();
  #probeInFlight = new Set(); // `${baseUrl}|${keyValue}` → a probe is running (per-key guard)
  #probeLastAt = new Map(); // `${baseUrl}|${keyValue}` → ts of the last probe (60 s floor)
  #keyMismatchWarned = new Set(); // key → the home/record divergence was already said once

  constructor({ config, registryClient, clientFactory, log = console, now = () => Date.now(), notifyFetchImpl, probeFetchImpl, events = null, harnessRegistry = null, mandateVerdictClient = null, executionLeaseTable = null, tenantQuotaLedger = null }) {
    // Fleet memory (add-fleet-memory-v1 D6): null unless enabled+configured —
    // every memory touch below is inert by construction when this is null.
    // close-acp-memory-loop D1: capture and mount are TWO capabilities. Before
    // this change `this.memory` gated both, so AGENT_RUNNER_MEMORY_ENABLED not
    // being "1" meant the agent not only went uncaptured but also had no
    // fd-memory tools at all — a deployment could not have one without the
    // other. Mount now needs only url+token; capture additionally needs ENABLED.
    this.memoryMount = Boolean(config.memoryUrl && config.memoryToken);
    this.memory = config.memoryEnabled && this.memoryMount
      ? new MemoryCapture({ url: config.memoryUrl, token: config.memoryToken, log, spoolPath: config.memorySpoolPath ?? null })
      : null;

    this.config = config;
    // Env the runner decisions read (injectable so a test never depends on the
    // ambient process). Same source the child env is built from at spawn.
    this.env = config.env ?? process.env;
    this.registryClient = registryClient;
    this.clientFactory = clientFactory;
    // 对外披露裁决客户端（add-principal-disclosure-gate 1.6）。为 null 时对外
    // 车道一律拒绝发出（失败关闭）；内部车道不查它。
    this.mandateVerdictClient = mandateVerdictClient;
    // Harness registry (add-harness-adapter D5): descriptor-declared harness →
    // adapter. Built from the runner's ACP allowlist; dsh is always present.
    this.harnessRegistry = harnessRegistry ?? createHarnessRegistry({
      acpCommands: config.acpCommands ?? {},
      acpEnv: config.acpEnv ?? {},
      log,
    });
    this.log = log;
    this.now = now;
    // Explicit execution leases (us-wxr-lease-semantics): one event-sourced
    // table per runner. Turns that do not carry `leaseId` keep the pre-lease
    // path untouched; a leased turn is deduped by lease_id+attempt and settles
    // into this table, and `reclaimExecutionLeases()` reclaims stale holds.
    // Durability (us-wxr-lease-durability): `config.executionLeaseLogPath`
    // appends every lease event to disk so a restarted runner rebuilds the same
    // table from that file; `config.executionLeaseReclaimMs` arms a background
    // reclaim loop (stale serving leases expire without an external trigger).
    this.executionLeases = executionLeaseTable ?? createExecutionLeaseTable({
      runnerId: config.fleetRunnerId ?? "runner-1",
      heartbeatTimeoutMs: config.executionLeaseHeartbeatMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS,
      eventLogPath: config.executionLeaseLogPath ?? null,
      now: () => this.now(),
    });
    this.executionLeaseReclaimTimer = null;
    const executionLeaseReclaimMs = Number(config.executionLeaseReclaimMs);
    if (Number.isFinite(executionLeaseReclaimMs) && executionLeaseReclaimMs > 0) {
      this.executionLeaseReclaimTimer = setInterval(() => {
        try { this.reclaimExecutionLeases(); } catch { /* never breaks serving */ }
      }, executionLeaseReclaimMs);
      this.executionLeaseReclaimTimer.unref?.();
    }
    // Fleet observability sink (add-fleet-event-backbone 3.1): optional
    // {kind, agent, payload} callback; null = fully inert.
    this.events = events;
    this.everSpawned = new Set(); // agentKey → ever had a child (woken reason: first-touch vs warm)
    // Notification egress (add-agent-notifications D3/D5): one forwarder for
    // every child — the relay credential and the per-agent rate bound live
    // here, never in a child's environment.
    this.notifier = createNotifier({ config, log, fetchImpl: notifyFetchImpl, now });
    // Matters plane (add-matter-threads D3): the facade receptions' escalation
    // executor — per-agent OPEN bucket, facet internal route, len-only audit.
    this.matters = createMatters({ config, log, now });
    // Connector mediation egress (add-served-agent-connector-access D2): the
    // facade receptions' connector_call forwarder. The platform — not this
    // runner — decides who each call runs as; this only carries the turn's
    // visitor scope and the platform's answer.
    this.connectorActions = createConnectorActions({ config, log });
    // Billing-gate probe transport (add-billing-failure-parking D1): injected
    // in tests; production uses global fetch.
    this.probeFetchImpl = probeFetchImpl ?? null;
    this.children = new Map(); // childKey → AgentChild (agentKey solo, podKey pod — add-dsh-pod-adapter)
    // Active turn sessions (add-matter-visitor-scope D2): childKey → the
    // sessionId of the turn currently running on that child. The single-writer
    // discipline (one turn per child at a time) makes this race-free; the
    // facade-tools closures read it to scope matter opens/reads to the
    // calling conversation. Cleared in the turn's finally.
    this.activeSessions = new Map();
    this.entries = new Map(); // agentKey → registry entry (card source)
    this.versions = new Map(); // childKey → identity of the composition running there
    this.pending = new Map(); // agentKey → promise chain while a slot is awaited
    this.waiting = 0; // legacy counter (capacity queue waiters live in tenantQueue)
    // Tenant-fair admission (us-wxr-tenant-fairness): capacity slots + per-
    // tenant quotas and weighted queueing over the deployment declarations.
    // With a shared PostgreSQL ledger (us-wxr-tenant-quota-shared) the tenant
    // quota and waiting line are arbitrated across runner replicas instead of
    // per process; `tenantQueueTimeoutMs` (or a per-entry
    // `tenant_queue_timeout_ms`) bounds how long a queued request may wait.
    this.tenantQueue = new TenantFairQueue({
      capacity: config.maxChildren ?? Infinity,
      log,
      ledger: tenantQuotaLedger ?? config.tenantQuotaLedger ?? null,
      queueTimeoutMs: config.tenantQueueTimeoutMs ?? null,
      runnerId: config.fleetRunnerId ?? "runner-1",
      now: () => this.now(),
      onEvent: (ev) => this.#fleetEmit(ev.kind, ev.entry ?? "tenant", ev.payload),
    });
    this.pausedKeys = new Set(); // registry-marked paused (agent-residency D5)
    this.delegationInFlight = new Map(); // agentKey → live depth≥1 turns (a2a delegation D4)
    // Pod routing (add-dsh-pod-adapter): agentKey → { childKey, pod }, rebuilt
    // every reconcile; `groups` (childKey → group) lives per-reconcile.
    this.groups = new Map();
    // PackIds whose spawned runtime failed the pod capabilities probe — sticky
    // until the pack's composition identity changes (reconcile clears on drain),
    // so one old runtime never loops a pack through pod spawn failures.
    this.podCapRefused = new Set();
    // Residency metering (add-residency-resource-billing): every minute,
    // attribute each resident child's RSS to its member agents. The bill reads
    // hourly aggregates; this emitter is the replaceable collection half — at
    // large scale it moves to host/cgroup attribution and this loop goes away.
    if (this.config.residencyMetering !== false) {
      this.residencyTimer = setInterval(() => { try { this.#emitResidencySample(); } catch { /* never breaks serving */ } }, 60_000);
      this.residencyTimer.unref?.();
      // Storage is a daily fact, not a per-turn one: measure once a day (and
      // once after boot, delayed so a rollout never storms the disk). The daily
      // pass also reclaims orphan homes: undeploy never frees disk, so stale
      // homes accumulate until this.
      const dailyStorage = () => {
        try { this.#emitStorageSample(); } catch { /* never breaks serving */ }
        this.#reclaimOrphanHomes().catch(() => { /* reclaim is best-effort */ });
      };
      this.storageTimer = setInterval(dailyStorage, 86_400_000);
      this.storageTimer.unref?.();
      const storageBoot = setTimeout(() => { try { this.#emitStorageSample(); } catch { /* ignore */ } }, 300_000);
      storageBoot.unref?.();
    }
  }

  // Delegation-originated (depth ≥ 1) concurrency bound per agent. A tier
  // declaration (`runtime_profile` on the descriptor) sets the cap to its
  // `subagents.max` and fails fast when exhausted (serving-subagent-lane: never
  // queue); an undeclared agent keeps the legacy config bound, which queues.
  async #acquireDelegationSlot(key, entry) {
    const tier = resolveSubagents(entry?.metadata?.runtime_profile);
    const max = tier ? tier.max : this.config.delegationMax;
    const failFast = tier != null;
    for (;;) {
      const live = this.delegationInFlight.get(key) ?? 0;
      if (live < max) {
        this.delegationInFlight.set(key, live + 1);
        return () => {
          const n = this.delegationInFlight.get(key) ?? 1;
          this.delegationInFlight.set(key, Math.max(0, n - 1));
        };
      }
      if (failFast) {
        throw Object.assign(new Error(`subagent slot bound (${max}) reached`), { code: -32011 });
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  isPaused(entry) {
    return this.pausedKeys.has(agentKeyFor(entry));
  }

  // ── Billing-failure parking (add-billing-failure-parking) ──────────────────

  // Shape test (classify-out-of-band-billing-rejection 1.1): does this error
  // look like a billing-gate rejection raised OUTSIDE the streamed failure
  // frame? The frame path already carries -32003; this catches the model
  // client's own APIError ("403 status code (no body)" etc.) which surfaces
  // before any frame, and which the classifier's -32003 gate could never see.
  // Pure: no I/O, no clock.
  static isBillingRejectionShape(e) {  // (also exported at module scope for tests)
    if (!e || typeof e !== "object") return false;
    const status = Number(e.status ?? e.statusCode ?? e.response?.status);
    if (status === 401 || status === 403) return true;
    return /^40[13]\b.*status code/i.test(String(e.message ?? ""));
  }


  // Public seams: the scheduler/rollover skip checks (3.1) and health read
  // through these; the park itself is written only by the classifier below.
  isParked(key) {
    return this.config.billingParkEnabled !== false && this.#parked.has(key);
  }

  parkedInfo(key) {
    return this.#parked.get(key) ?? null;
  }

  // Wait for a free in-flight lane on the route's pod (see turn). A child
  // that is absent or draining passes — acquire handles both — and the wait
  // uses interval timers registered for shutdown clearing, exactly like the
  // capacity slot waiters (a stopped manager must not leave queued turns
  // hanging on a timer nobody clears).
  async #awaitPodLane(route) {
    const laneMax = this.config.podMaxInflight ?? 1;
    for (;;) {
      const child = this.children.get(route.childKey);
      const inflight = child && !child.draining ? child.activeTurns : 0;
      if (inflight < laneMax) return;
      await new Promise((resolve) => {
        const timer = setInterval(() => {
          const c = this.children.get(route.childKey);
          const n = c && !c.draining ? c.activeTurns : 0;
          if (n < laneMax) {
            clearInterval(timer);
            this.#podLaneWaiters.delete(timer);
            resolve();
          }
        }, 250);
        this.#podLaneWaiters.add(timer);
      });
    }
  }

  health() {
    const agents = [];
    for (const [key, entry] of this.entries) {
      const route = this.groups.get(key);
      const child = route ? this.children.get(route.childKey) : undefined;
      agents.push({
        key,
        path: entry?.path ?? null,
        port: resolveAgentPort(entry, { base: this.config.portBase ?? 8791, span: this.config.portSpan ?? 32 }),
        // Five states (spec: agent-runner health): paused > draining >
        // starting > serving (a turn in flight) > resident (warm and idle);
        // no live process = warm (never touched, or demoted by budget/pause).
        // A pod member's process state comes from the shared pod; its
        // serving/resident split is the MEMBER's own turn activity.
        state: this.pausedKeys.has(key)
          ? "paused"
          : child
            ? child.draining
              ? "draining"
              : child.ready
                ? child.agentActiveTurns(key) > 0 ? "serving" : "resident"
                : "starting"
            : "warm",
        version: entry?.metadata?.packVersion ?? null,
        // 会话沙箱接管标记：这个 agent 的轮次跑在自己的沙箱里，不在本进程的 child 上。
        ...(this.#sessionPlaneApplies(entry) ? { plane: "session-sandbox" } : {}),
        // Billing-park annotation (add-billing-failure-parking D4): rides
        // ALONGSIDE the lifecycle state — the five-state vocabulary above is
        // untouched; consumers read `parked` to explain silence, not to
        // re-classify the runtime.
        ...(this.isParked(key) ? { parked: (({ reason, since }) => ({ reason, since }))(this.#parked.get(key)) } : {}),
      });
    }
    return {
      ok: true,
      agents,
      children: this.children.size,
      queued: this.tenantQueue.waiting,
      budget: this.#footprintMb(),
      budgetMb: this.config.budgetMb,
    };
  }

  // Read-only view of the tenant-fair admission state (per-tenant active
  // slots, quota, weight and structured queue reasons) for operators/tests.
  tenantFairnessSnapshot() {
    return this.tenantQueue.snapshot();
  }

  // ── L1 会话沙箱接管（execution-plane-decoupling 5.3）────────────────────────
  // 部署属性决定「哪些 harness 的轮次不落本地 child」：config.sessionPlane = {bridge, harnesses}。
  // 接管的是**执行**——composition、凭证、披露闸、计量、事件仍留在本进程，语义不变；
  // 换掉的只是「一轮在哪跑」（本机多会话 child → 这个 sessionId 自己的沙箱）。
  // 没有配置或不在名单里 → null，调用方回落到原路径（byte-identical）。
  #sessionPlaneApplies(entry) {
    const sp = this.config.sessionPlane;
    if (!sp?.bridge) return false;
    const harness = (typeof entry?.metadata?.harness === "string" && entry.metadata.harness) || DEFAULT_HARNESS;
    if (Array.isArray(sp.harnesses) && sp.harnesses.length > 0 && !sp.harnesses.includes(harness)) return false;
    if (typeof sp.takeover === "function" && sp.takeover(entry) === false) return false;
    return true;
  }

  // 运维读面：会话面接管了什么（哪些 agent、多少个会话、warm 命中/冷建计数）。
  sessionPlaneSnapshot() {
    const sp = this.config.sessionPlane;
    if (!sp?.bridge) return { enabled: false };
    const harnesses = [];
    for (const entry of this.entries.values()) if (this.#sessionPlaneApplies(entry)) harnesses.push(agentKeyFor(entry));
    return { enabled: true, harnesses: sp.harnesses ?? null, entries: harnesses, bridge: sp.bridge.snapshot?.() ?? null };
  }

  #sessionPlaneUnit(entry, sessionId) {
    if (!this.#sessionPlaneApplies(entry)) return null;
    const sp = this.config.sessionPlane;
    return {
      key: agentKeyFor(entry),
      remote: true,
      ready: true,
      draining: false,
      pid: null, // 沙箱在他机：CPU/RSS 采样按未知报 null（不伪造成 0）
      activeTurns: 0,
      budgetKilled: false,
      budgetLabel: `${Math.max(1, Math.ceil((this.config.turnTimeoutMs ?? 180_000) / 60_000))}m`,
      turn: (sid, text, opts = {}) => sp.bridge.turn(entry, sid, text, opts),
      request: async (method, payload = {}) => {
        if (method === "session/cancel") return sp.bridge.cancel(entry, payload?.sessionId ?? sessionId, payload);
        throw Object.assign(new Error(`会话沙箱单元不支持方法 ${method}`), { code: "UNSUPPORTED_REMOTE_METHOD" });
      },
      stop: () => Promise.resolve(sp.bridge.release(entry, sessionId, "manager-stop")).catch(() => {}),
    };
  }

  // One HTTP listener per hosted agent (the registry proxy maps /agent/{path}
  // onto the registered origin — see a2a.js). Started on first reconcile that
  // wants the agent; stopped (drained) when the entry leaves.
  #ensureListener(key, entry) {
    if (this.#listeners.has(key)) return;
    // Port derives from the REGISTRY path — the same input the deploy side
    // hashes — with a valid descriptor port_override (collision avoidance)
    // winning. One shared definition (lib/agent-serving resolveAgentPort) so
    // the registered URL and this bind can never disagree.
    const port = resolveAgentPort(entry, { base: this.config.portBase ?? 8791, span: this.config.portSpan ?? 32 });
    const server = http.createServer(
      createAgentApp({
        entry,
        // Resolve the LIVE entry per request: this listener survives in-place
        // upgrades, so a captured object would keep serving the stale
        // descriptor to composition (upgrades/rebinds must reach the child).
        getEntry: () => this.entries.get(key) ?? entry,
        manager: this,
        config: this.config,
        log: this.log,
      }),
    );
    // Bind-failure isolation (fix-runner-port-collision): a port another
    // listener already holds (deploy-side occupancy listing degraded → hash
    // collision) must take down ONE agent's reachability, never the runner
    // process and never the other agents' listeners (production 2026-10-25:
    // an unhandled 'error' event crash-looped the serving runner, all 16
    // agents down). Release the entry so later reconcile cycles retry the
    // bind naturally; the named warning carries the remediation used live
    // (registry entry metadata.port_override) and is rate-limited per key —
    // the retry itself is NOT throttled, so a freed port recovers on the
    // next cycle without a restart. Port drift is deliberately rejected: a
    // listener moving off its registered port would mis-route requests to
    // another agent — unreachable-but-honest beats wrong-routing.
    server.on("error", (err) => {
      this.#listeners.delete(key);
      const throttled = Date.now() - (this.#listenerWarnAt.get(key) ?? 0) < 5 * 60_000;
      if (!throttled) {
        this.#listenerWarnAt.set(key, Date.now());
        const hint = err.code === "EADDRINUSE"
          ? `port ${port} already in use — set metadata.port_override on the registry entry (in-service redeploy) or free the occupant`
          : `listen error (${err.code ?? err.message ?? err})`;
        this.log.warn(`[agent-runner] listener for ${key} NOT serving on :${port} — ${hint}; other agents unaffected, retrying next reconcile`);
      }
    });
    // config.host: 0.0.0.0 on cloud (historical default), 127.0.0.1 on the
    // desktop fleet plugin — agent A2A ports must not face the LAN there.
    server.listen(port, this.config.host || "0.0.0.0");
    this.#listeners.set(key, server);
    this.log.log(`[agent-runner] serving ${key} on :${port} (registry path ${entry.path})`);
  }

  #stopListener(key) {
    const server = this.#listeners.get(key);
    if (!server) return;
    this.#listeners.delete(key);
    server.close();
    this.log.log(`[agent-runner] stopped listener for ${key}`);
  }

  // One poll: list served agents → reconcile. Cheap when nothing changed
  // (child spawns only happen on first touch or after reap — see acquire).
  async reconcile() {
    const served = await this.registryClient.listServedAgents();
    const wanted = new Map(served.map((e) => [agentKeyFor(e), e]));
    const groups = this.#groupEntries(wanted);

    // Undeployed / disabled: drain + forget (spec: undeploy stops serving).
    // Entries can exist without a child (card-only service never messaged),
    // so cleanup iterates every known key, not just spawned children. A pod's
    // childKey survives while its group exists — a member leaving is a group
    // identity change, handled by the identity pass below.
    for (const key of new Set([...this.children.keys(), ...this.entries.keys(), ...this.#listeners.keys()])) {
      if (wanted.has(key) || groups.has(key)) continue;
      const child = this.#dropChild(key);
      this.entries.delete(key);
      this.versions.delete(key);
      // Billing-park state is role-scoped (add-billing-failure-parking): a
      // role that left has no turns to gate; a re-deploy re-materializes and
      // re-derives both the pin and (if the key is still rejected) the park.
      this.#parked.delete(key);
      this.#billingPins.delete(key);
      this.#stopListener(key);
      if (child) {
        this.log.log(`[agent-runner] ${key} left the registry; draining`);
        // Undeploy = a cell leaving existence: it MUST drop its shared-workspace
        // claim or a dead cell would hold the unit forever (openspec D5).
        this.#releaseSharedClaim(child);
        child.drainAndStop(this.config.drainMs).catch((e) => this.log.warn(`[agent-runner] drain failed for ${key}: ${e.message}`));
      } else {
        this.log.log(`[agent-runner] ${key} left the registry`);
      }
    }

    // Known entries refresh card views; pause/resume (agent-residency D5)
    // stays per entry — the registry flag is the single source of truth, and
    // the A2A adapter answers explicit -32010s. In pod mode pausing a member
    // does NOT drain the pod (its siblings keep serving): pause is a serving
    // refusal, not a resource reclamation — the warm zone owns reclamation at
    // pod granularity.
    for (const [key, entry] of wanted) {
      this.entries.set(key, entry);
      this.#ensureListener(key, entry);
      if (entry.metadata?.paused === true) {
        this.pausedKeys.add(key);
        const soloChild = this.children.get(key);
        if (!this.groups.get(key)?.pod && soloChild && !soloChild.draining) {
          this.log.log(`[agent-runner] ${key} paused; demoting to warm zone`);
          this.#dropChild(key, soloChild);
          this.#releaseSharedClaim(soloChild);
          soloChild.stop().catch(() => {});
        }
      } else {
        this.pausedKeys.delete(key);
      }
    }

    // Identity pass per child group: any member's descriptor change drains
    // the WHOLE child (solo: the role's own; pod: the pack's — upgrade
    // granularity is the co-hosting key, the accepted pod trade) so the next
    // touch spawns the new composition.
    for (const [childKey, group] of groups) {
      const identity = JSON.stringify(
        [...group.members.entries()]
          .map(([k, e]) => [k, this.#identityOf(e)])
          .sort(([a], [b]) => String(a).localeCompare(String(b))),
      );
      const existing = this.children.get(childKey);
      const previous = this.versions.get(childKey);
      const changed = previous !== undefined && previous !== identity;
      if (existing && changed) {
        this.log.log(`[agent-runner] ${childKey} descriptor changed; draining old runtime for in-place upgrade`);
        this.versions.set(childKey, identity);
        this.#dropChild(childKey, existing);
        this.#releaseSharedClaim(existing); // old runtime dies; new one re-claims (D5)
        existing.drainAndStop(this.config.drainMs).catch((e) => this.log.warn(`[agent-runner] upgrade drain failed for ${childKey}: ${e.message}`));
        // A rebuilt composition gets a fresh pod-capabilities probe (the
        // refusal marked the RUNTIME generation, not the pack forever).
        if (group.pod) this.podCapRefused.delete(group.packId);
      } else if (!existing) {
        this.versions.set(childKey, identity);
      }
      // Re-materialization clears the billing park (add-billing-failure-
      // parking D3): the next spawn re-pins from the NEW descriptor, and a
      // key that is still rejected parks again after one turn. Only an
      // identity change clears — a same-identity re-warm keeps the park.
      if (changed) {
        for (const memberKey of group.members.keys()) {
          this.#parked.delete(memberKey);
          this.#billingPins.delete(memberKey);
        }
      }
    }

    // Model reconciliation (session-boundary hot swap — agent-service-config,
    // add-model-session-boundary): model left the composition identity above,
    // so a model-only change neither drains nor restarts anything. Per member
    // with a live child, the descriptor's resolved model is compared with the
    // runtime's parked face; a drift lands on the adapter in place — new
    // sessions compose the new model at their lazy creation, sessions already
    // in flight keep the old one to the end. Idempotent per cycle: once the
    // face matches the descriptor the pass is a no-op, so a raced or partial
    // read converges on the next poll instead of thrashing.
    for (const [childKey, group] of groups) {
      const child = this.children.get(childKey);
      if (!child || child.draining) continue;
      const adapter = child.adapter;
      for (const [memberKey, entry] of group.members) {
        const desired = this.#resolvedModelOf(entry);
        const current = this.#runtimeModelOf(child, memberKey);
        if (!current || current.model === desired) continue;
        if (typeof adapter?.updateMemberModel === "function") {
          try {
            adapter.updateMemberModel(memberKey, { provider: this.config.provider, model: desired });
            this.log.log(`[agent-runner] ${memberKey} model hot-swapped to ${desired} (session boundary — in-flight turns keep the old model)`);
          } catch (e) {
            // A refused update must never take the poll cycle down — the next
            // reconcile retries the same comparison (fail-open, idempotent).
            this.log.warn(`[agent-runner] model hot-swap failed for ${memberKey}: ${e.message}`);
          }
        } else {
          // Harnesses without the parked-face surface (the model is baked at
          // spawn) keep the upgrade-grade channel for model changes — a
          // silent staleness would be worse than the drain. The next touch
          // re-spawns on the new model, the pre-hot-swap semantics verbatim.
          this.log.log(`[agent-runner] ${childKey} model changed (${current.model} → ${desired}); draining — harness '${adapter?.name ?? "?"}' has no session-boundary surface`);
          this.#dropChild(childKey, child);
          this.#releaseSharedClaim(child); // model-change respawn re-claims (D5)
          child.drainAndStop(this.config.drainMs).catch((e) => this.log.warn(`[agent-runner] upgrade drain failed for ${childKey}: ${e.message}`));
          // A re-materialization clears the billing park, same as an identity
          // change (the next spawn re-pins from the new descriptor).
          for (const parkedKey of group.members.keys()) {
            this.#parked.delete(parkedKey);
            this.#billingPins.delete(parkedKey);
          }
          break; // the whole child is going away — no per-member work left
        }
      }
    }
    return served.length;
  }

  // The composition-identity fields of one entry: everything that drains a
  // child when it changes (the solo-era list, verbatim — pods merge their
  // members' identities in reconcile).
  #identityOf(entry) {
    const m = entry?.metadata ?? {};
    return {
      v: m.packVersion,
      persona: m.persona,
      skills: m.skills,
      mcp: m.mcpServers,
      // Tool allowlists (add-mcp-tool-scoping): a redeploy that narrows or
      // widens a reference's tools must drain the old child so the next
      // spawn composes the new filter — the filter is materialized into the
      // home, so an unchanged identity would keep serving the old allowlist.
      mcpTools: m.mcpTools ?? null,
      name: entry.name,
      // The effective turn budget materializes at spawn (the child's
      // timeout); a redeploy that changes it drains the old child so the
      // new bound takes effect on the next touch.
      budget: m.effective_budget_minutes,
      // Deployment-secret refs (add-deployment-secrets): a rebind mints a
      // fresh reference, and the pinned values live in the home — the
      // descriptor change must drain the old child so the next spawn
      // re-fetches and re-pins.
      secretRefs: m.secret_refs,
      // The billing key ref follows the same discipline (add-billing-failure-
      // parking D3): a rebind must re-materialize so the next spawn re-pins
      // the deployer's new key — and the re-materialization clears any
      // billing park on the role.
      billingKeyRef: m.billing_key_ref ?? null,
      // The notification binding (add-agent-notifications D2) is captured by
      // the spawn's notify handler; a rebind must drain the old child or it
      // would keep notifying the previous channel.
      notify: m.notify_channel,
      // The data workspace (facet-mcp-foundation-v1 3.1) is captured by the
      // spawn's env (AGENT_DATA_DIR / AGENT_DATA_QUOTA_MB); a declaration
      // change must drain so the next spawn materializes and exports it.
      // Draining never touches the home — data/ persists verbatim.
      workspace: m.workspace,
      // `model` is deliberately ABSENT (add-model-session-boundary): a
      // model change no longer drains — it hot-swaps at the session boundary
      // via the reconcile model pass below. Only when the hosting adapter
      // has no parked-face surface does that pass fall back to this drain.
    };
  }

  // The model a (re)spawn composes for one entry (ADR-0019): the descriptor's
  // effective model wins, the runner's deployment default fills in. The same
  // resolution the solo spawn spec and the pod member faces use, so the
  // reconcile comparison and the materialization can never disagree.
  #resolvedModelOf(entry) {
    const m = entry?.metadata?.effective_model;
    return typeof m === "string" && m ? m : this.config.model;
  }

  // The model the runtime would compose for a NEW session of one member —
  // the parked face for adapters that expose one (dsh), else the spawn-baked
  // model (upgrade-grade harnesses; the drain fallback's comparison point).
  #runtimeModelOf(child, agentKey) {
    const a = child.adapter;
    if (typeof a?.memberModelOf === "function") return a.memberModelOf(agentKey);
    const model = a?.spawnSpec?.model;
    return typeof model === "string" && model ? { provider: a.spawnSpec.provider ?? null, model } : null;
  }

  // Group wanted entries by hosting child (add-dsh-pod-adapter). Solo mode
  // (and every ineligible case) is one group per entry under its agentKey;
  // pod mode groups same-pack serving agents (≥2 members, eligibility
  // checked) under one podKey. Fail-open by construction: nothing here can
  // refuse a deployment — ineligible packs simply keep dedicated children.
  #groupEntries(wanted) {
    const groups = new Map(); // childKey → { pod, packId, members: Map<agentKey, entry> }
    this.groups = new Map(); // agentKey → { childKey, pod }
    const byPack = new Map(); // packId → [[agentKey, entry]]
    for (const [key, entry] of wanted) {
      const packId = entry?.metadata?.packId ?? null;
      if (this.config.podMode && packId && !this.podCapRefused.has(packId)) {
        const arr = byPack.get(packId) ?? [];
        arr.push([key, entry]);
        byPack.set(packId, arr);
      } else {
        groups.set(key, { pod: false, packId: null, members: new Map([[key, entry]]) });
      }
    }
    for (const [packId, arr] of byPack) {
      if (arr.length < 2) {
        // A lone member gains nothing from a pod — keep it on the
        // battle-tested solo path (a pack growing its second serving agent
        // migrates via the identity drain, like any composition change).
        for (const [key, entry] of arr) groups.set(key, { pod: false, packId: null, members: new Map([[key, entry]]) });
        continue;
      }
      const verdict = packPodEligibility(arr.map(([, e]) => e));
      if (!verdict.ok) {
        this.log.log(`[agent-runner] pod-ineligible pack ${packId}: ${verdict.reason} — members serve solo`);
        for (const [key, entry] of arr) groups.set(key, { pod: false, packId: null, members: new Map([[key, entry]]) });
        continue;
      }
      groups.set(podKeyFor(packId), { pod: true, packId, members: new Map(arr) });
    }
    for (const [childKey, group] of groups) {
      for (const key of group.members.keys()) this.groups.set(key, { childKey, pod: group.pod });
    }
    return groups;
  }

  // Acquire the child for a key, materializing + spawning on demand (a warm
  // re-warm after budget/pause demotion, or a first touch). At capacity:
  // first demote an IDLE child to the warm zone (least-recently-active — the
  // next message re-warms it); if every child is busy, the request QUEUES —
  // it never fails and never demotes a busy child (spec: "without evicting
  // a busy child"). Pod mode routes the entry to its pack's pod (the group
  // map from the last reconcile); a capabilities-refused pack spawns solo.
  async acquire(entry) {
    const key = agentKeyFor(entry);
    const route = this.groups.get(key) ?? { childKey: key, pod: false };
    // Harness preflight (fail-fast-unsupported-harness): before ANY network
    // I/O (skill fetch, secret fetch, MCP compose), check that this runner
    // actually hosts the requested harness. An unsupported harness is a
    // PERMANENT error, never a cold-start retry.
    const requestedHarness = typeof entry.metadata?.harness === "string" && entry.metadata.harness ? entry.metadata.harness : DEFAULT_HARNESS;
    // Route the descriptor's NAME once (task 14.3): `flotilla:<profile>` keeps
    // its suffix and is judged hostable through the profile-aware door. The old
    // `names().includes()` check called every profile-qualified flotilla
    // declaration "unsupported" even though the layer hosts it.
    const harnessPick = harnessRoute(this.harnessRegistry, requestedHarness);
    const harnessName = harnessPick.harnessName;
    if (this.#harnessRejects.has(key) && this.#harnessRejects.get(key) === harnessName) {
      throw Object.assign(
        new Error(`runner does not host harness '${harnessName}' (cached rejection)`),
        { code: "UNSUPPORTED_HARNESS", harness: harnessName, runnerId: this.config.runnerId ?? null },
      );
    }
    if (!harnessPick.hosted) {
      this.#harnessRejects.set(key, harnessName);
      throw Object.assign(
        new Error(`runner does not host harness '${harnessName}' (available: ${this.harnessRegistry.names().join(", ")})`),
        { code: "UNSUPPORTED_HARNESS", harness: harnessName, runnerId: this.config.runnerId ?? null },
      );
    }
    // Tenant-fair admission (us-wxr-tenant-fairness): the deployment
    // declaration's tenant quota is enforced at the slot door. An invalid
    // declaration is refused with a structured reason (never a silent
    // unlimited pass); an over-quota or over-capacity request queues until a
    // slot frees and is dispatched by weighted round-robin across tenants.
    const policy = tenantPolicyOf(entry);
    if (policy.declared && !policy.valid) {
      const reason = policy.error ?? "invalid tenant_quota declaration";
      this.#fleetEmit("tenant_quota_invalid", entry, {
        tenant: policy.tenant,
        quota: policy.raw ?? null,
        reason,
        code: "TENANT_QUOTA_INVALID",
      });
      throw Object.assign(new Error(`tenant quota declaration invalid for tenant '${policy.tenant}': ${reason}`), {
        code: "TENANT_QUOTA_INVALID",
        tenant: policy.tenant,
        quota: policy.raw ?? null,
      });
    }
    if (policy.declared) this.tenantQueue.declare(policy.tenant, { maxConcurrent: policy.maxConcurrent, weight: policy.weight });
    for (;;) {
      const live = this.children.get(route.childKey);
      if (live && !live.draining) return live;
      // tenantQueue.submit() decides synchronously: admitted (under quota and
      // capacity) or queued. If it queued behind global capacity, an idle
      // resident is demoted to make room (never a busy child, and never for a
      // request parked behind its own tenant quota); the release drains the
      // queue in weighted order.
      const pendingLease = this.tenantQueue.submit({
        tenant: policy.tenant,
        entry,
        meta: {
          agent: entry?.path ?? key,
          agentKey: key,
          childKey: route.childKey,
          quota: policy.declared ? policy.maxConcurrent : null,
          weight: policy.weight,
        },
        timeoutMs: tenantQueueTimeoutOf(entry, this.config.tenantQueueTimeoutMs ?? null),
      });
      // Never leave an unhandled rejection behind (shutdown closes waiters).
      pendingLease.catch(() => {});
      this.#pumpTenantQueue();
      const lease = await pendingLease;
      // Re-check after waiting: a concurrent request may have spawned this
      // route while we were queued — reuse it and hand the reservation back.
      const racedLive = this.children.get(route.childKey);
      if (racedLive && !racedLive.draining) {
        lease.release();
        return racedLive;
      }
      let leaseBound = false;
      try {
        // Respawn escalation (fix-agent-serving-stability 2.2): a failed
        // cold start is retried WHOLE — a fresh spawn (fresh dsh process)
        // per attempt with backoff between. The child's in-process
        // initialize retries only cover the adapter-registration race; a
        // race lost at the end of that window, or a runtime that failed to
        // boot cleanly, deserves a fresh process before the caller ever
        // sees an error. Exhausted: a structured cold-start error (code
        // -32004) distinct from turn errors; the NEXT message attempts a
        // fresh spawn — the runner never wedges until restart.
        const attempts = this.config.respawnAttempts ?? RESPAWN_ATTEMPTS;
        const backoff = this.config.respawnBackoffMs ?? RESPAWN_BACKOFF_MS;
        let child = null;
        let lastErr = null;
        for (let attempt = 0; attempt <= attempts; attempt++) {
          if (attempt > 0) await sleep(backoff[Math.min(attempt - 1, backoff.length - 1)]);
          const raced = this.children.get(route.childKey);
          if (raced && !raced.draining && raced !== child) { child = raced; lastErr = null; break; }
          try {
            child = await this.#spawnRouted(route, entry);
            lastErr = null;
            break;
          } catch (e) {
            // "Unsupported harness" is PERMANENT (see the preflight above): a
            // fresh process cannot change which lane this runner hosts, so it
            // must not burn the respawn budget. This is how a flotilla target
            // whose turn bridge is not wired (task 15.4) refuses once.
            if (e?.code === "UNSUPPORTED_HARNESS") throw e;
            lastErr = e;
            this.log.warn(`[agent-runner] cold-start attempt ${attempt + 1}/${RESPAWN_ATTEMPTS + 1} for ${route.childKey} failed: ${e?.message || e}`);
          }
        }
        if (!child) {
          throw Object.assign(
            new Error(`cold start failed after ${RESPAWN_ATTEMPTS + 1} attempts (${lastErr?.message || lastErr})`),
            { code: -32004, cause: lastErr },
          );
        }
        if (!child.draining) {
          // Bind the slot lease to the live child; every stop/drain/demote
          // path goes through #dropChild and returns it to the queue. If a
          // concurrent acquire already bound this route's slot — or the child
          // vanished while starting — return our reservation instead.
          if (this.children.get(route.childKey) !== child) {
            lease.release();
          } else if (this.#slotLeases.has(route.childKey)) {
            lease.release();
          } else {
            this.#slotLeases.set(route.childKey, lease);
            leaseBound = true;
          }
          // woken is per MEMBER (fleet attribution), not per child: a pod's
          // spawn wakes every member it hosts.
          if (route.pod) {
            for (const [memberKey, memberEntry] of this.#groupMembersOf(route) ?? []) {
              this.#fleetEmit("woken", memberEntry, { reason: this.everSpawned.has(memberKey) ? "warm" : "first-touch" });
              this.everSpawned.add(memberKey);
            }
          } else {
            this.#fleetEmit("woken", entry, { reason: this.everSpawned.has(key) ? "warm" : "first-touch" });
            this.everSpawned.add(key);
          }
          return child;
        }
        lease.release();
        continue; // lost a race with a concurrent upgrade drain
      } catch (e) {
        if (!leaseBound) lease.release();
        throw e;
      }
    }
  }

  // Remove a child from the live map and hand its tenant slot back to the
  // queue. `expected` guards the identity-checked deletes at the spawn sites
  // (a late exit of an old child must never unmap a replacement). Every
  // manager path that stops or demotes a child goes through here.
  #dropChild(childKey, expected = null) {
    const current = this.children.get(childKey);
    if (current === undefined) return null;
    if (expected !== null && current !== expected) return null;
    this.children.delete(childKey);
    // 会话能力树归 child 所有：child 退场时把它名下所有会话目录一起回收。会话目录
    // 是平台产物，随槽位销毁不丢任何用户数据（用户数据在 dataDir 卷上）。
    const prefix = `${childKey}\u0000`;
    for (const [sidKey, opened] of this.#sessionAbilities) {
      if (!sidKey.startsWith(prefix)) continue;
      this.#sessionAbilities.delete(sidKey);
      try { opened?.dispose?.(); } catch { /* 回收失败不许打断退场 */ }
    }
    const lease = this.#slotLeases.get(childKey);
    if (lease) {
      this.#slotLeases.delete(childKey);
      lease.release();
    }
    return current;
  }

  // After a turn settles the child is idle again: if requests are queued on a
  // full capacity whose tenant still has quota room, demote idle residents so
  // the queue can admit them (the old polling condition, now event-driven and
  // tenant-fair). A tenant parked behind its own quota evicts nobody.
  #pumpTenantQueue() {
    while (this.tenantQueue.capacityBlockedWaiting > 0) {
      if (!this.#evictIdleChild()) break;
    }
  }

  // The member set a route points at (pods): recovered from the live entry
  // map so a spawn between reconciles still composes the pack's CURRENT
  // members — entries.set happens every poll, so this is at most one poll
  // interval stale, exactly like every other spawn input.
  #groupMembersOf(route) {
    if (!route?.pod) return null;
    const members = new Map();
    for (const [key, { childKey }] of this.groups) {
      if (childKey === route.childKey) {
        const entry = this.entries.get(key);
        if (entry) members.set(key, entry);
      }
    }
    return members.size ? members : null;
  }

  // Dispatch one spawn through the route: solo children as ever; pods with a
  // sticky capabilities refusal (this.podCapRefused) fall back to the
  // member's dedicated child — fail-open, the deployment is never refused.
  async #spawnRouted(route, entry) {
    if (!route.pod || this.podCapRefused.has(route.packId)) {
      return this.#spawnChild(agentKeyFor(entry), entry);
    }
    try {
      return await this.#spawnPod(route);
    } catch (e) {
      if (e?.code === "POD_CAPABILITIES_MISSING") {
        this.podCapRefused.add(route.packId);
        this.log.warn(`[agent-runner] pack ${route.packId} falls back to solo children: its runtime lacks the live methods pod serving requires (${e?.message || e})`);
        return this.#spawnChild(agentKeyFor(entry), entry);
      }
      throw e;
    }
  }

  // Best candidate for a capacity demotion: idle, not draining, least
  // recently active. Returns true when one was demoted to the warm zone.
  #evictIdleChild() {
    let victim = null;
    for (const [key, child] of this.children) {
      if (child.draining || child.activeTurns > 0) continue;
      if (!victim || child.lastActivityAt < victim.child.lastActivityAt) victim = { key, child };
    }
    if (!victim) return false;
    this.#dropChild(victim.key, victim.child);
    this.#fleetEmit("reaped", victim.key, { reason: "capacity" });
    this.log.log(`[agent-runner] capacity: demoting idle ${victim.key} to warm zone (next message re-warms it)`);
    this.#releaseSharedClaim(victim.child);
    victim.child.stop().catch(() => {});
    return true;
  }

  // ── Warm-zone budget (add-agent-residency D1) ─────────────────────────────
  // Footprint in MB: sampled RSS per child when a pid is exposed, else the
  // fixed per-agent planning cost. The floor keeps budgeting honest even
  // before a spawn reports its RSS. A child that exited on its own (crash,
  // idle reaper — nothing hooks the process exit) leaves its entry behind;
  // its floor would ghost-count forever (measured live 2026-10-11: three dead
  // entries × 96MB while the pod's real dsh footprint lived elsewhere), so
  // the accounting point re-verifies liveness and prunes the ghosts it finds.
  #footprintMb(extraChildren = 0) {
    let bytes = 0;
    for (const [key, child] of this.children) {
      const rss = sampleRssBytes(child.pid);
      if (rss == null && Number.isFinite(child?.pid) && !pidAlive(child.pid)) {
        this.#dropChild(key, child);
        this.log.warn(`[agent-runner] ${key} child pid ${child.pid} is gone — pruned ghost entry from the warm-zone budget`);
        continue;
      }
      // A pod counts its floor ONCE (add-dsh-pod-adapter): idle sessions are
      // ≈0 marginal (M2), so per-member flooring would ghost-count N× the
      // process floor the host never pays.
      bytes += Math.max(rss ?? 0, (child.costFloorMb ?? this.config.agentCostMb) * 1024 * 1024);
    }
    return (bytes + extraChildren * this.config.agentCostMb * 1024 * 1024) / (1024 * 1024);
  }

  // Demote idle residents until the footprint fits the budget. Cooldown
  // hysteresis (design D1): a child spawned within demoteCooldownMs is not a
  // candidate unless the budget is HARD-exceeded (× hardBudgetFactor) — no
  // promote/demote thrash at a boundary-hovering load.
  enforceBudget() {
    const limit = this.config.budgetMb * 1024 * 1024;
    for (;;) {
      const footprint = this.#footprintMb() * 1024 * 1024;
      if (footprint <= limit) return;
      const hard = footprint > limit * this.config.hardBudgetFactor;
      let victim = null;
      for (const [key, child] of this.children) {
        if (child.draining || child.activeTurns > 0) continue;
        if (!hard && this.now() - child.spawnedAt < this.config.demoteCooldownMs) continue;
        if (!victim || child.lastActivityAt < victim.child.lastActivityAt) victim = { key, child };
      }
      if (!victim) return; // nothing demotable; over budget until a turn ends
      this.#dropChild(victim.key, victim.child);
      this.#fleetEmit("reaped", victim.key, { reason: "budget" });
      this.log.log(
        `[agent-runner] budget: demoting idle ${victim.key} to warm zone (footprint ${Math.round(footprint / 1024 / 1024)}MB > ${this.config.budgetMb}MB${hard ? ", hard" : ""})`,
      );
      this.#releaseSharedClaim(victim.child);
      victim.child.stop().catch(() => {});
    }
  }

  // ── External-context reap (add-wanxing-serving-api D10; per-caller window:
  // add-caller-preferences) ───────────────────────────────────────────────────
  // Facade-derived `wx:` contexts are single-interaction by contract: their
  // sessions (storage name srv-wx-*) reap after the idle TTL, freeing the
  // private home's session storage. Walks homeRoot directly — the homes of
  // warm (demoted) and undeployed agents persist, and their stale external
  // sessions should not outlive the agent's own residency. Rhythm day-
  // sessions (srv-day-*) and internal contexts are name-spaced away and never
  // touched. A session with a turn in flight on a live child is skipped;
  // both the flat and the workspace-nested dsh storage layouts are scanned.
  //
  // The TTL is PER SESSION (add-caller-preferences): a caller's reap-window
  // preference rides encoded in the context id — the facade derives
  // `wx:<minutes>x-<hash>`, the session lands as `srv-wx-<minutes>x-<hash>`,
  // and parseReapWindow (minimal copy of the facade's, keep the two in
  // lockstep — the slugFor discipline) resolves it here. No segment (legacy
  // ids, caller-supplied contexts) → the runner's platform default.
  reapExternalContexts() {
    const defaultTtlMs = this.config.externalContextTtlSecs * 1000;
    let reaped = 0;
    let agentKeys;
    try {
      agentKeys = readdirSync(this.config.homeRoot);
    } catch {
      return 0;
    }
    for (const agentKey of agentKeys) {
      // Platform namespaces are not agent homes (see home-namespaces.js).
      if (agentKey === WS_NAMESPACE || PLATFORM_HOME_NAMESPACES.includes(agentKey)) continue;
      for (const dir of ["sessions", "projects", ".sessions"]) {
        const dirPath = path.join(this.config.homeRoot, agentKey, dir);
        if (!existsSync(dirPath)) continue;
        let entries;
        try {
          entries = readdirSync(dirPath, { withFileTypes: true });
        } catch {
          continue;
        }
        // Two dsh storage generations (live finding 2026-10-07): older homes
        // keep sessions FLAT (`sessions/srv-wx-…`); current dsh nests them
        // under a workspace-group dir (`sessions/--data-…--/srv-wx-…`). Scan
        // both — a one-level walk left every nested wx session unreaped
        // (accumulated evidence on cheap-1: three stale wx dirs from probes).
        const candidates = [];
        for (const ent of entries) {
          const tail = externalContextTail(ent.name);
          if (tail) {
            candidates.push({ name: ent.name, sessionPath: path.join(dirPath, ent.name), tail });
            continue;
          }
          if (!ent.isDirectory()) continue;
          let inner;
          try {
            inner = readdirSync(path.join(dirPath, ent.name), { withFileTypes: true });
          } catch {
            continue;
          }
          for (const child of inner) {
            const innerTail = externalContextTail(child.name);
            if (innerTail) {
              candidates.push({ name: child.name, sessionPath: path.join(dirPath, ent.name, child.name), tail: innerTail });
            }
          }
        }
        for (const { name, sessionPath, tail } of candidates) {
          if (this.#sessionActive(agentKey, name)) continue;
          const minutes = parseReapWindow(tail);
          const ttlMs = minutes == null ? defaultTtlMs : minutes * 60_000;
          if (Date.now() - this.#lastTouched(sessionPath) < ttlMs) continue;
          try {
            rmSync(sessionPath, { recursive: true, force: true });
            reaped += 1;
          } catch (e) {
            this.log.warn(`[agent-runner] external-context reap failed (${agentKey}/${name}): ${e.message}`);
          }
        }
      }
    }
    if (reaped > 0) this.log.log(`[agent-runner] external-context reap: removed ${reaped} idle wx session(s)`);
    return reaped;
  }

  // A live child's collector for this session means a turn is running on it.
  #sessionActive(agentKey, sessionName) {
    return this.children.get(agentKey)?.isActive(sessionName) === true;
  }

  // Latest mtime within one level of the session dir — dsh writes transcripts
  // as turns happen, so the newest file is the honest idle timestamp.
  #lastTouched(sessionPath) {
    let latest = 0;
    try {
      latest = statSync(sessionPath).mtimeMs;
      for (const ent of readdirSync(sessionPath)) {
        try {
          const m = statSync(path.join(sessionPath, ent)).mtimeMs;
          if (m > latest) latest = m;
        } catch { /* raced away */ }
      }
    } catch { /* raced away */ }
    return latest;
  }

  // ── Data-workspace quota guard (facet-mcp-foundation-v1 3.1) ───────────────
  // A light `du -sk` estimate per enabled, quota-declared workspace. Over the
  // bound it logs and lands ONE meter line + fleet event per over-limit
  // episode — never deletes, never blocks a turn: the workspace is durable
  // customer data and this guardrail only speaks.
  checkWorkspaceQuotas() {
    for (const [key, entry] of this.entries) {
      const ws = entry?.metadata?.workspace;
      const quotaMb = Number(ws?.quotaMb);
      if (ws?.enabled !== true || !Number.isInteger(quotaMb) || quotaMb <= 0) continue;
      // Shared workspaces live at a common root (multiple members on one dir),
      // so a per-key `<home>/<key>/data` path would measure the wrong thing.
      // Same trim contract as `hostedWorkspaceDisks` and `compose.js`: the root
      // names the disk, and a padded string is not a path `du` can open — it
      // failed, the guard `continue`d, and an over-quota shared disk stayed
      // silent forever. Blank ⇒ no disk (compose falls back to `<home>/data`).
      const sharedRoot = typeof ws?.shared?.root === "string" ? ws.shared.root.trim() : "";
      const dataDir = sharedRoot
        ? sharedRoot
        : path.join(this.config.homeRoot, key, "data");
      let usageMb = null;
      try {
        const out = execFileSync("du", ["-sk", dataDir], { encoding: "utf8" });
        usageMb = Math.ceil(Number(String(out).split(/\s+/)[0]) / 1024);
      } catch {
        continue; // no workspace dir yet (or du unavailable) — nothing to guard
      }
      if (!(usageMb > quotaMb)) {
        this.#quotaAlerted.delete(key); // back under — the next breach alerts anew
        continue;
      }
      if (this.#quotaAlerted.has(key)) continue; // episode already reported
      this.#quotaAlerted.add(key);
      this.#meterLine(key, "workspace_quota", { ok: true, usageMb, quotaMb });
      this.#fleetEmit("workspace_quota_exceeded", entry, { usage_mb: usageMb, quota_mb: quotaMb });
      this.log.warn(`[agent-runner] ${key} data workspace over quota: ~${usageMb}MB > ${quotaMb}MB (guardrail only — nothing deleted)`);
    }
  }

  // ── Metered turns (add-agent-residency D3/D6) ─────────────────────────────
  // ONE queueing discipline for every turn source: messages (A2A), self-turns
  // (rhythm), and digests (day rollover) all acquire through here, and every
  // completed/failed turn lands one jsonl meter line (the ③ settlement input).
  /**
   * Turn entrypoint. With `leaseId` (+ optional `attempt`, default 1) the turn
   * is an explicit execution-lease delivery: the same lease_id+attempt is
   * executed at most once and a repeat returns the recorded terminal result;
   * the lease heartbeats while the turn runs and settles completed/failed/
   * cancelled. Without `leaseId` behavior is byte-identical to before.
   */
  async turn(entry, sessionId, text, opts = {}) {
    const { leaseId = null, attempt = null, ...turnOpts } = opts ?? {};
    if (!leaseId) return this.#runTurn(entry, sessionId, text, turnOpts);
    return this.#deliverLeasedTurn(entry, sessionId, text, turnOpts, { leaseId, attempt });
  }

  async #deliverLeasedTurn(entry, sessionId, text, turnOpts, { leaseId, attempt }) {
    const id = String(leaseId);
    const n = Number(attempt ?? 1);
    const table = this.executionLeases;
    const runnerId = this.config.fleetRunnerId ?? "runner-1";
    const heartbeatMs = Math.max(10, Math.floor((table.heartbeatTimeoutMs || DEFAULT_HEARTBEAT_TIMEOUT_MS) / 3));
    let beat = null;
    const outcome = await table.deliver({
      leaseId: id,
      attempt: n,
      runnerId,
      at: this.now(),
      run: async () => {
        beat = setInterval(() => {
          try {
            table.heartbeat({ leaseId: id, attempt: n, at: this.now() });
          } catch { /* lease lost; settle reports the terminal outcome */ }
        }, heartbeatMs);
        beat.unref?.();
        try {
          return await this.#runTurn(entry, sessionId, text, turnOpts);
        } finally {
          if (beat) {
            clearInterval(beat);
            beat = null;
          }
        }
      },
    });
    if (outcome.duplicate) {
      if (outcome.state === "completed" || outcome.state === "cancelled") return outcome.result;
      throw Object.assign(new Error(outcome.error || `lease delivery ${outcome.code ?? outcome.state}`), {
        code: outcome.code ?? "lease_terminal",
        lease: outcome,
      });
    }
    if (outcome.state === "failed" || !outcome.ok) {
      throw Object.assign(new Error(outcome.error || `lease delivery ${outcome.code ?? outcome.state}`), {
        code: outcome.code ?? "lease_failed",
        lease: outcome,
      });
    }
    return outcome.result;
  }

  /**
   * Operator face of the execution lease table: reclaim serving leases whose
   * heartbeat stopped past the timeout on THIS runner (transfer to expired and
   * attempt+1; other leases on the runner stay untouched).
   */
  reclaimExecutionLeases(opts = {}) {
    const scope = opts.runnerId ?? this.config.fleetRunnerId ?? "runner-1";
    return this.executionLeases.reclaim({ ...opts, runnerId: scope });
  }

  async #runTurn(
    entry,
    sessionId,
    text,
    {
      kind = "message",
      onDelta,
      onAsk,
      delegationDepth = 0,
      // Parent identity of a DISPATCHED turn (subagent-metering-runner-hook
      // 2.1): supplied by whoever dispatched this turn, so attribution resolves
      // even when the child runtime carries no upstream descriptor. A turn
      // given no parent and not flagged as delegation gets no packet at all.
      parentSessionId = null,
      parentTurnId = null,
      visitorScope = null,
      // Outbound disclosure gate inputs (add-principal-disclosure-gate 1.6).
      // Declared on the agent ENTRY in every current deployment, so these
      // default to "absent" and the gate resolves from `entry` below; a caller
      // that ever needs to override the lane does it per turn here.
      mandateDomain = null,
      declaredSources = [],
      channelRevocable = false,
    } = {},
  ) {
    const key = agentKeyFor(entry);
    if (this.pausedKeys.has(key)) {
      throw Object.assign(new Error("agent paused"), { code: -32010 });
    }
    // Billing-failure park (add-billing-failure-parking 1.2): pause wins
    // precedence when both hold. A parked role fails fast BEFORE any
    // acquire/probe/LLM work — no child cold-start, no doomed request, and a
    // message a deployer can act on (recharge vs re-key) instead of dsh's
    // lossy "403 status code (no body)". Code -32012: the next free runner
    // code (-32011 is the a2a delegation depth bound).
    if (this.isParked(key)) {
      const park = this.#parked.get(key);
      throw Object.assign(
        new Error(`agent parked: ${park.reason} (${park.detail}) since ${new Date(park.since).toISOString()}`),
        { code: -32012 },
      );
    }
    const release = delegationDepth >= 1 ? await this.#acquireDelegationSlot(key, entry) : null;
    // Pod in-flight discipline (add-dsh-pod-adapter D7): turn CLOSE is
    // serialized process-wide on this dsh line (probe-concurrent-turn-close —
    // two sessions each with their own agent context still starve), so a
    // pod's turns share a bounded lane count. Queue under the same
    // bounded-queue law as capacity: never fail, never preempt.
    const route = this.groups.get(key);
    if (route?.pod) await this.#awaitPodLane(route);
    const startedAt = this.now();
    // Subagent child-turn hooks (subagent-metering-runner-hook 1.1/1.2). The
    // dispatch link is stamped by the PLATFORM at spawn (the caller passes the
    // parent keys; never asked of the model or the child session). A turn with
    // no parent keys is not a child turn and emits no packet. The in-flight
    // entry is memory-only — the runner keeps no history ledger.
    const dispatchLink = parentSessionId || parentTurnId ? { parentSessionId, parentTurnId } : null;
    const subagent = dispatchLink
      ? { childSessionId: sessionId, childTurnId: `${key}:${startedAt}`, dispatchLink, startedAt }
      : null;
    // Ledger identity of this turn's serving agent (subagent-metering-runner-hook
    // 4.1): the descriptor pair (catalog agent id + pack id), NEVER the runner
    // mount-path slug. Every turn event carries it so the platform's parent-row
    // owner writes what the cell path writes.
    const identity = runnerEntryIdentity(entry);
    const turnIdentity = {
      ...(identity.agentId ? { agent_id: identity.agentId } : {}),
      ...(identity.packId ? { pack_id: identity.packId } : {}),
    };
    // A dispatched turn's fleet event is a CHILD turn: mark it so the platform's
    // parent-row owner skips `pack_usage_events` for it (the spend lands ONCE,
    // on its own subagent row — tasks 2.2 / 4.2).
    const subagentMark = subagent
      ? {
          subagent: true,
          parent_session_id: dispatchLink.parentSessionId ?? null,
          parent_turn_id: dispatchLink.parentTurnId ?? null,
        }
      : {};
    // Session attribution (add-mission-runner-attribution D1): the session
    // name rides both turn events so the observer can attribute turns to
    // their origin (mission dispatches arrive as srv-mission-<id>).
    this.#fleetEmit("turn_started", entry, { turn_kind: kind, session: sessionId });
    // L0 observation (fix-memory-capture-p0 D3): the inbound text IS the
    // turn's intent record — observed before any child work, truncated at the
    // runner seam. Everything below is fail-open by construction.
    this.#memoryEventObserve(entry, sessionId, "user-prompt-submit", {
      summary: String(text ?? "").slice(0, this.config.memoryIntentMax),
    });
    const onMemoryEvent = this.#memoryOnEvent(entry, sessionId);
    try {
      // 会话沙箱接管（execution-plane-decoupling 5.3）：声明了接管的 harness，这一轮
      // 不落本地 child，交给这个 sessionId 自己的沙箱（supervisor 路由 + 沙箱内 runner）。
      // 没有接管配置 / 不在名单里 / 沙箱面自己拒绝时，行为与改造前逐字节一致。
      const child = this.#sessionPlaneUnit(entry, sessionId) ?? (await this.acquire(entry));
      // Session anchor (add-matter-visitor-scope D2): set before the turn's
      // first tool call can fire, cleared in the outer finally — the
      // single-writer discipline keeps one child to one live session.
      this.activeSessions.set(key, sessionId);
      // Visitor scope (add-matter-visitor-scope D1b): the facade-supplied
      // authenticated scope wins; the session derivation is the fallback
      // (A2A callers without a facade). Same lifecycle as the anchor.
      this.activeSessions.set(`${key}\u0000scope`, visitorScope ?? null);
      try {
        // Resource metering for fair billing: CPU delta and working-set memory
        // integrated over the turn. Both are best-effort (null when /proc is
        // unavailable); a null is reported as unknown, never as zero.
        const cpuStart = sampleCpuMs(child.pid);
        const rssStart = sampleRssBytes(child.pid);
        const out = await child.turn(sessionId, text, { onDelta, onAsk, agentKey: route?.pod ? key : undefined, onEvent: onMemoryEvent });
        const turnMs = this.now() - startedAt;
        const cpuEnd = sampleCpuMs(child.pid);
        const rssEnd = sampleRssBytes(child.pid);
        const cpuMs = Number.isFinite(cpuStart) && Number.isFinite(cpuEnd) ? Math.max(0, cpuEnd - cpuStart) : null;
        const rssBytes = rssStart ?? rssEnd;
        const memMbMs = rssBytes == null ? null : (rssBytes / 1048576) * turnMs;
        if (out && typeof out === "object") { out.cpuMs = cpuMs; out.memMbMs = memMbMs; }
        // Attribute this turn's CPU to the child's residency window, so the next
        // residency sample subtracts it instead of billing the deployer for
        // compute the caller already paid for.
        if (Number.isFinite(cpuMs) && route?.childKey) {
          if (!this.residencyCpu) this.residencyCpu = new Map();
          const st = this.residencyCpu.get(route.childKey) ?? { pid: child.pid, lastMs: null, turnMs: 0 };
          this.residencyCpu.set(route.childKey, { ...st, turnMs: (st.turnMs || 0) + cpuMs });
        }
        // A caller-stopped turn resolves (not rejects) with `cancelled: true`:
        // it ended the way the caller asked, so it is not a failure — but it is
        // not `ok` either. Both the meter and the fleet event say so, and the
        // answer path reads this flag to report `cancelled` instead of billing
        // a completed turn.
        this.#meterLine(key, kind, {
          ok: !out?.cancelled,
          ...(out?.cancelled ? { cancelled: true } : {}),
          tokens: tokensOf(out?.usage),
          durationMs: this.now() - startedAt,
          ...(out?.cpuMs != null ? { cpuMs: out.cpuMs } : {}),
          ...(out?.memMbMs != null ? { memMbMs: out.memMbMs } : {}),
          depth: delegationDepth || undefined,
          // Model attribution (record-model-on-turn-records): the actual
          // model used this turn. ACP: adapter-reported with modelFromDeclaration.
          // dsh: descriptor.effective_model (or config.model).
          model: attributedModel(out, this.#resolvedModelOf(entry)),
          ...(out?.model?.fromDeclaration !== undefined ? { modelFromDeclaration: out.model.fromDeclaration } : {}),
        });
        this.#fleetEmit("turn_ended", entry, {
          turn_kind: kind,
          session: sessionId,
          harness: (typeof entry.metadata?.harness === "string" && entry.metadata.harness) || DEFAULT_HARNESS,
          duration_ms: this.now() - startedAt,
          outcome: out?.cancelled ? "cancelled" : "ok",
          ...turnIdentity,
          ...subagentMark,
          ...(() => { const t = tokensOf(out?.usage); return t == null ? {} : { tokens: t }; })(),
          ...(out?.cpuMs != null ? { cpu_ms: out.cpuMs } : {}),
          ...(out?.memMbMs != null ? { mem_mb_ms: out.memMbMs } : {}),
          model: attributedModel(out, this.#resolvedModelOf(entry)),
          ...(out?.model?.fromDeclaration !== undefined ? { model_from_declaration: out.model.fromDeclaration } : {}),
        });
        this.#memoryObserve(entry, sessionId, kind, out?.cancelled ? "cancelled" : "ok", tokensOf(out?.usage), this.now() - startedAt);
        this.#emitSubagentTurn(entry, subagent, {
          usage: out?.usage,
          model: attributedModel(out, this.#resolvedModelOf(entry)),
          outcome: out?.cancelled ? "cancelled" : "ok",
        });
        // 对外披露闸 (add-principal-disclosure-gate 1.6)。只在**对外车道**上生效：
        // 调用方声明了 mandateDomain 才算「这句话要说给外部听」。舰队/自迭代回合
        // 没有这一项，行为与改造前逐字节一致。
        //
        // 失败关闭：取不到裁决（超时/异常/未配置）就不发，而不是放行。因此这里
        // 抛出而不是返回空文本——空文本会被上游当成「模型没说话」，而实际上是我
        // 们拦下了它，两者不能混为一谈。
        // The lane is declared on the agent entry in every current deployment;
        // the per-turn override exists for callers that route one entry down
        // both lanes. Reading `options` here (a name this method never took)
        // threw ReferenceError on EVERY completed turn — caught by
        // test-agent-serving-billing-park, which drives real turns.
        const gateDomain = mandateDomain ?? entry?.mandateDomain ?? null;
        if (gateDomain && typeof out?.text === "string" && out.text.trim()) {
          const verdict = await this.#mandateVerdict({
            domain: gateDomain,
            text: out.text,
            declaredSources,
            channelRevocable: channelRevocable === true,
          });
          if (!verdict?.ok) {
            throw Object.assign(
              new Error(`outbound withheld by disclosure gate: ${verdict?.reason ?? "no verdict"}`),
              { code: -32013, violations: verdict?.violations ?? [] },
            );
          }
        }
        return out;
      } catch (e) {
        // Budget kill (add-serving-budgets D3): the child's timeout marker
        // plus the timeout code — this turn (message/self/digest alike) is
        // recorded as a budget kill and the child is hard-stopped. A
        // concurrent turn settling via _child_exit (-32002) is never
        // mislabeled: only the marker+codes pair matches.
        const budgetKilled = e?.code === -32001 && child.budgetKilled === true;
        this.#meterLine(key, kind, {
          ok: false,
          error: String(e?.message || e),
          durationMs: this.now() - startedAt,
          budgetKill: budgetKilled || undefined,
        });
        // error_kind (classify-out-of-band-billing-rejection 3.x): the FORM
        // the runner can name at emit time. A confirmed billing rejection is
        // NOT here — that verdict belongs to the probe, which is
        // fire-and-forget and lands on the billing_parked event afterwards.
        // Absent rather than null when no form applies (same discipline as
        // session/tokens). The derivation is a pure export so every branch is
        // table-testable without driving a child through each failure shape.
        const errorKind = turnErrorKind(e, { budgetKilled });
        this.#fleetEmit("turn_ended", entry, {
          turn_kind: kind,
          session: sessionId,
          harness: (typeof entry.metadata?.harness === "string" && entry.metadata.harness) || DEFAULT_HARNESS,
          duration_ms: this.now() - startedAt,
          outcome: "error",
          ...turnIdentity,
          ...subagentMark,
          budget_killed: budgetKilled || undefined,
          ...(errorKind ? { error_kind: errorKind } : {}),
        });
        this.#memoryObserve(entry, sessionId, kind, "error", null, this.now() - startedAt);
        this.#emitSubagentTurn(entry, subagent, { usage: null, model: attributedModel(null, this.#resolvedModelOf(entry)), outcome: "error" });
        if (budgetKilled) {
          this.#fleetEmit("budget_killed", entry, { turn_kind: kind, duration_ms: this.now() - startedAt });
          this.#hardStopOnBudget(key, child);
        }
        // Billing-gate classification (add-billing-failure-parking 2.2): an
        // LLM-reported failure (-32003, message-agnostic — the dsh text is
        // lossy by the time it reaches here) fires ONE zero-spend probe of
        // the role's pinned key; a billing-gate rejection parks the role.
        // Fire-and-forget with the per-key guards below — it never blocks
        // the error path the caller already holds.
        if (this.config.billingParkEnabled !== false && (e?.code === -32003 || this.constructor.isBillingRejectionShape(e))) {
          void this.#classifyBillingFailure(key);
        }
        throw e;
      }
    } finally {
      this.activeSessions.delete(key);
      this.activeSessions.delete(`${key}\u0000scope`);
      release?.();
      // A settled turn leaves an idle child behind: let queued tenants take a
      // slot (demoting idle residents when capacity is full).
      this.#pumpTenantQueue();
    }
  }

  // Fleet memory helpers (add-fleet-memory-v1): the MCP mount row for both
  // harness composition paths and the turn-observation enqueue. The mount is
  // appended AFTER the descriptor's own MCP rows — fd-memory rides beside
  // registry servers under the same token-resolution discipline.
  async #memoryMountToken(entry) {
    const ns = memoryNamespaceFor(entry);
    if (!ns) return null;
    return this.#mintMemoryToken(ns, `runner:${this.config.fleetRunnerId ?? "runner"}`);
  }

  // Pod memory mount (add-memory-scopes-and-cluster-sharing): ONE pod token
  // per pack mounts the shared MCP patch; member observations keep landing in
  // their own agent scopes via #memoryEventObserve.
  async #podMemoryMountToken(packId, childKey) {
    const ns = podMemoryNamespace(packId);
    if (!ns) return null;
    return this.#mintMemoryToken(ns, `pod:${childKey ?? this.config.fleetRunnerId ?? "runner"}`);
  }

  async #mintMemoryToken(ns, label) {
    if (this.#memoryTokens.has(ns)) return this.#memoryTokens.get(ns);
    try {
      const res = await fetch(`${this.config.memoryUrl}/admin/mint`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.config.memoryToken}` },
        body: JSON.stringify({ namespace: ns, label }),
      });
      if (!res.ok) throw new Error(`mint HTTP ${res.status}`);
      const { token } = await res.json();
      this.#memoryTokens.set(ns, token);
      return token;
    } catch (e) {
      // Two-tier degrade. Mint is the isolated path (one token per pod
      // namespace) and needs an admin-capable credential; a runner that only
      // holds an identity token gets 403 here — verified 2026-12-30:
      // `/admin/mint` 403 with the claude-code identity token, which silently
      // turned the mount into "no memory" while the prompt still asked the
      // agent to use memory_query. Falling back to the runner's own token keeps
      // recall working (the token already reads/writes its namespace over MCP)
      // and says so in the log; deployments with admin credentials keep the
      // isolated path unchanged.
      this.log.warn(
        `[agent-runner] memory token mint failed for ${ns} (${e.message}) — falling back to the runner token; per-pod namespace isolation is degraded, recall is not`,
      );
      return this.config.memoryToken || null;
    }
  }

  // The discipline text travels with the mount (fix-memory-capture-p0 D5): a
  // composition that failed to mint a memory token spawns without the mount
  // row, and its persona must not instruct the agent to call tools that are
  // not there. Callers pass `memoryToken ? MEMORY_DISCIPLINE : null`.

  #memoryEventObserve(entry, sessionId, event, { toolName = null, summary = "" } = {}) {
    if (!this.memory) return;
    try {
      const ns = memoryNamespaceFor(entry);
      if (!ns) return;
      this.memory.observe({
        namespace: ns,
        sessionId,
        event,
        toolName,
        summary: String(summary ?? ""),
      });
    } catch { /* capture is never load-bearing for a turn */ }
  }

  // Adapter onEvent → hooks-shaped tool observations (D2/D3). Truncation uses
  // the runner's configured caps; fd-memory re-sanitizes on its side.
  #memoryOnEvent(entry, sessionId) {
    if (!this.memory) return undefined;
    return (ev) => {
      try {
        if (ev?.type === "tool_call") {
          this.#memoryEventObserve(entry, sessionId, "pre-tool-use", {
            toolName: ev.toolName ?? null,
            summary: compactJsonText(ev.args, this.config.memoryArgsMax),
          });
        } else if (ev?.type === "tool_result") {
          const head = String(ev.resultText ?? "").slice(0, this.config.memoryResultMax);
          this.#memoryEventObserve(entry, sessionId, "post-tool-use", {
            toolName: ev.toolName ?? null,
            summary: (ev.isError ? "error: " : "") + head,
          });
        }
      } catch { /* capture is never load-bearing for a turn */ }
    };
  }

  /**
   * 向 cell 取一次披露裁决（design D8）。runner 侧**不缓存**策略副本：缓存的
   * 过期窗口就是越权窗口，而越权窗口无法被测试覆盖。
   *
   * 未注入客户端时返回 `{ok:false, reason:"no_verdict_client"}`——失败关闭。
   * 对外车道的部署必须注入；未注入等于「不敢发」，这是安全的默认值。
   */
  async #mandateVerdict({ domain, text, declaredSources, channelRevocable }) {
    const client = this.mandateVerdictClient;
    if (typeof client !== "function") return { ok: false, reason: "no_verdict_client" };
    // 问哪个 cell：由 registry（= 该 cell 的 local feed）自报，不来自 env
    // （fix-disclosure-gate-reachability D2 修订）。拿不到就不带，网关回 400 失败关闭。
    const owner = this.registryClient?.feedOwner ?? null;
    try {
      const verdict = await client({ domain, text, declaredSources, channelRevocable, owner });
      if (!verdict || typeof verdict !== "object") return { ok: false, reason: "bad_verdict" };
      return verdict;
    } catch (e) {
      return { ok: false, reason: `verdict_error: ${e?.message || e}` };
    }
  }

  #memoryObserve(entry, sessionId, kind, outcome, tokens, durationMs) {
    if (!this.memory) return;
    try {
      const ns = memoryNamespaceFor(entry);
      if (!ns) return;
      this.memory.observe({
        namespace: ns,
        sessionId,
        summary: `${kind} turn ${outcome}${tokens != null ? ` tokens=${tokens}` : ""} (${Math.round(durationMs)}ms)`,
      });
    } catch { /* capture is never load-bearing for a turn */ }
  }

  // Over-budget hard stop (add-serving-budgets D3, ADR-0014 ④): the child is
  // dead to the manager — it re-spawns on the role's next touch (private
  // home, session storage, and written files survive on disk). The delete is
  // guarded so a concurrently replaced child is never evicted by a stale kill.
  #hardStopOnBudget(key, child) {
    this.#dropChild(key, child);
    this.log.warn(`[agent-runner] ${key} over turn budget (${child.budgetLabel}) — hard stop; next touch re-warms`);
    this.#releaseSharedClaim(child);
    child.stop().catch(() => {});
  }

  // ── Billing-failure parking core (add-billing-failure-parking) ─────────────
  // One zero-spend probe of the billing gate classifies a -32003 turn
  // failure: a gate rejection parks the role (skip seams + -32012 fast-fail
  // + slow re-probe), anything else keeps exactly today's behavior.

  // The role's provider route from the runner's routing store
  // (LLM_PROVIDERS_STORE; the env-generated volces route otherwise): the
  // probe must hit the exact gate the child's turns pass through. Lazy
  // imports keep store reads off the boot path; any failure degrades to
  // "unprobeable" (fail open — never park).
  async #resolveProviderRoute() {
    try {
      if (this.config.provider === "ciyuan" || this.config.provider === "volces") {
        const { effectiveCiyuanRoute } = await import("../dsh-profile.js");
        const route = await effectiveCiyuanRoute();
        return { baseUrl: route.baseURL, providerType: "openai-completions", fallbackKey: process.env.LLM_API_KEY?.trim() || null };
      }
      const llm = await import("../llm-providers.js");
      const record = llm.getProviderRecord(this.config.provider);
      if (!record) return null;
      return { baseUrl: record.baseUrl, providerType: record.type ?? null, fallbackKey: record.apiKey ?? null };
    } catch {
      return null;
    }
  }

  // Capture the pin record where applyBillingKey pins the key (D3) — or the
  // runner-level route key when no billing ref exists, the same fallback the
  // child runs on. Runs on EVERY spawn so the record tracks the pin. The
  // PARK itself clears only on re-materialization (reconcile's identity
  // pass) — a same-identity re-warm (budget demotion, a pod sibling's touch)
  // must keep a rejected key parked.
  //
  // `home` is the private home whose credentials file the child reads. It is
  // carried, not read here: the probe resolves the key lazily so that whatever
  // the file holds at failure time is what gets judged (a re-materialization
  // that pins a new key does not have to re-record it).
  async #recordBillingPin(key, pinnedValue, home = null) {
    if (this.config.billingParkEnabled === false) return;
    const route = await this.#resolveProviderRoute();
    const keyValue = pinnedValue ?? route?.fallbackKey ?? null;
    if (route?.baseUrl && keyValue) {
      this.#billingPins.set(key, { keyValue, baseUrl: route.baseUrl, providerType: route.providerType, home });
    } else {
      // Unprobeable (unknown route, no key): no record → no probe → no park;
      // the role keeps exactly its pre-change failure behavior — but it now
      // SAYS SO, because "no probe ran" and "the probe said fine" are otherwise
      // indistinguishable (classify-out-of-band-billing-rejection 5.x).
      this.#billingPins.delete(key);
      this.log.warn(
        `[agent-runner] ${key}: no billing pin recorded — probe disabled ` +
        `(route baseUrl ${route?.baseUrl ? "present" : "MISSING"}, key ${keyValue ? "present" : "MISSING"})`,
      );
    }
  }

  // Probe the pinned key against the gate's model-list endpoint — zero spend,
  // full billing gate (the lib/sub2api-admin.js probeKeyLiveness precedent:
  // the gateway's JSON carries `code` at the top level). Returns
  // {outcome:"rejected", reason, detail} | {outcome:"pass"} |
  // {outcome:"undecided"} — "undecided" (transport error, guard hit,
  // unprobeable provider) neither parks nor un-parks.
  async #probeBillingPin(key) {
    const pin = this.#billingPins.get(key);
    if (!pin) return { outcome: "undecided", why: "no billing pin recorded for this key (spawn never captured one)" };
    if (pin.providerType !== "openai-completions") return { outcome: "undecided", why: `providerType ${pin.providerType ?? "null"} is not probeable` };
    // The child bills with the key in its private home. Probing the record's
    // key instead only proves things about a credential the child may not be
    // using — that gap let a 403ing agent probe green for weeks (§8/§9).
    const homeKey = pin.home ? billingKeyFromHome(pin.home) : null;
    const keyValue = homeKey ?? pin.keyValue;
    if (homeKey && homeKey !== pin.keyValue && !this.#keyMismatchWarned.has(key)) {
      this.#keyMismatchWarned.add(key);
      this.log.warn(
        `[agent-runner] ${key}: the private home holds a different key than this spawn pinned ` +
        `(${maskKeyPrefix(homeKey)} vs ${maskKeyPrefix(pin.keyValue)}) — probing the home's, because that is what the child bills with`,
      );
    }
    const guard = `${pin.baseUrl}|${keyValue}`;
    if (this.#probeInFlight.has(guard)) return { outcome: "undecided", why: "another probe for this key is in flight" };
    if (this.now() - (this.#probeLastAt.get(guard) ?? 0) < 60_000) return { outcome: "undecided", why: "probe cooldown (60s)" };
    this.#probeInFlight.add(guard);
    try {
      this.#probeLastAt.set(guard, this.now());
      const res = await (this.probeFetchImpl ?? fetch)(`${pin.baseUrl.replace(/\/+$/, "")}/models`, {
        headers: { Authorization: `Bearer ${keyValue}`, Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) return { outcome: "pass" }; // 2xx: the gate accepted the key
      if (res.status === 401 || res.status === 403) {
        const doc = await res.json().catch(() => null);
        const code = doc?.code ?? null;
        if (code === "INVALID_API_KEY") return { outcome: "rejected", reason: "key-invalid", detail: "INVALID_API_KEY" };
        if (res.status === 403 && code === "INSUFFICIENT_BALANCE") return { outcome: "rejected", reason: "insufficient-balance", detail: "INSUFFICIENT_BALANCE" };
        // No active subscription for the key's group: billing-side and terminal
        // until a human fixes it, which is exactly what parking is for. It was
        // the code the live 403 actually carried (2026-11-10) — the vocabulary
        // matched neither it nor the child's key, so the probe could not have
        // parked even with the right credential.
        if (res.status === 403 && code === "SUBSCRIPTION_NOT_FOUND") return { outcome: "rejected", reason: "no-subscription", detail: "SUBSCRIPTION_NOT_FOUND" };
      }
      return { outcome: "undecided", why: `gate answered ${res.status} without a billing code` };
    } catch (e) {
      return { outcome: "undecided", why: `probe transport failed: ${String(e?.message || e).slice(0, 80)}` }; // a transport flake must not park
    } finally {
      this.#probeInFlight.delete(guard);
    }
  }

  // The -32003 trigger's other half: probe once, park on a rejection.
  async #classifyBillingFailure(key) {
    try {
      const verdict = await this.#probeBillingPin(key);
      if (verdict.outcome !== "rejected") {
        // SAY WHY (classify-out-of-band-billing-rejection 5.x). A probe that
        // passes and a probe that cannot run look identical from the outside:
        // both end as "no park". That silence cost a multi-hour hunt
        // (2026-11-10: turns 403ing for weeks while the probe kept passing on a
        // DIFFERENT, healthy key). The verdict reason is the whole diagnosis.
        this.log.warn(
          `[agent-runner] ${key}: failed a turn but NOT parked — probe verdict "${verdict.outcome}"` +
          (verdict.why ? ` (${verdict.why})` : ""),
        );
        return;
      }
      const park = { reason: verdict.reason, detail: verdict.detail, since: this.now() };
      this.#parked.set(key, park);
      this.#fleetEmit("billing_parked", key, { reason: park.reason, detail: park.detail, since: park.since });
      this.log.warn(`[agent-runner] ${key} parked — the billing gate rejected its key (${park.reason}); self-turns and digests are skipped, inbound turns fail with -32012 until the gate accepts the key again`);
    } catch { /* classification is never load-bearing for the failed turn */ }
  }

  // Slow-cadence re-probe of parked roles (index.js wires the timer): a pass
  // un-parks and the role resumes — no operator action on a recharge.
  async reprobeParked() {
    if (this.config.billingParkEnabled === false) return;
    for (const [key, park] of [...this.#parked]) {
      const verdict = await this.#probeBillingPin(key);
      if (verdict.outcome !== "pass") continue;
      this.#parked.delete(key);
      this.#fleetEmit("billing_unparked", key, { reason: park.reason });
      this.log.log(`[agent-runner] ${key} un-parked — its billing key passes the gate again (${park.reason} resolved)`);
    }
  }

  // Answer or cancel a pending in-flight ask (add-serving-ask-bridge): the
  // A2A side route and the declining path both land here. The ask's runtime
  // MUST already be live (its turn is in flight), so this never spawns — a
  // missing or draining child answers the receipt, never throws. First-wins
  // is the bridge's own table-emptiness semantics: `{accepted: false}` for an
  // unknown or already-resolved ask id, exactly what the caller should relay.
  async answerAsk(entry, askId, { answers, cancelled = false, reason } = {}) {
    const key = agentKeyFor(entry);
    const route = this.groups.get(key);
    const child = this.children.get(route ? route.childKey : key);
    if (!child || child.draining) return { accepted: false, reason: "no live runtime for this agent" };
    const payload = cancelled === true
      ? { askId, cancelled: true, ...(typeof reason === "string" && reason ? { reason } : {}) }
      : { askId, answers: Array.isArray(answers) ? answers : [] };
    try {
      return await child.request("userQuestions/answer", payload);
    } catch (e) {
      return { accepted: false, reason: "answer-failed", ...(e?.message ? { message: e.message } : {}) };
    }
  }

  // A rhythm self-turn (the scheduler calls this): the platform-injected turn
  // whose initiator is the agent itself. Rides the same acquire/queue face.
  async selfTurn(entry, prompt, sessionId) {
    return this.turn(entry, sessionId, prompt, { kind: "self" });
  }

  /**
   * Stop one session's turn (harden-agent-runtime-spine, a2a-task-handle).
   *
   * This is the RUNNER half of `tasks/cancel`; the facade owns the task ledger
   * and calls in over HTTP. "Cancel" means the execution actually stops, not a
   * flag at the door: the session's turn is aborted through the adapter's
   * native `session/cancel` when it reports that capability, and the caller
   * is told which of the four outcomes happened.
   *
   * Returns `{ ok, stopped }` where `stopped` distinguishes:
   *   "not-running" — nothing on this session right now (no-op, honest)
   *   "cancelled"   — the abort reached the runtime
   *   "unsupported" — the harness has no cancel lane; NOT reported as stopped
   *
   * The refusal is deliberate in the last case: a harness that cannot abort
   * must not be presented as one that did.
   */
  async cancelTurn(entry, sessionId) {
    const key = agentKeyFor(entry);
    const route = this.groups.get(key) ?? { childKey: key, pod: false };
    const child = this.children.get(route.childKey);
    if (!child) return { ok: true, stopped: "not-running" };
    // ONE id for both the probe and the cancel. The adapter keys its active
    // map by WIRE id (`<agentKey>--<sessionId>` under pod composition), so
    // probing with the bare session id answered `false` for every pod member —
    // the cancel then reported "not-running" and **actually stopped nothing**,
    // while the facade relayed it as a 200. Measured live 2026-11-20 against
    // `packs-99umqiqxf5tprugl6sifag-probe-agent`: `tasks/cancel` returned
    // `state: running`, the turn finished normally.
    // Candidate ids, in the order the adapter could have keyed them. The
    // adapter keys a pod member's collector by its WIRE id and a solo session
    // by the bare id, and which one applies is decided by the ADAPTER's own
    // membership map (`podMembers`), not by the manager's routing group — the
    // two can disagree after an in-place upgrade reshapes a pack. Probing both
    // shapes costs one Map lookup and removes the class of bug where the probe
    // says "nothing running" while a turn is very much running.
    const wireId = route.pod ? DshHarnessAdapter.wireSessionId(key, sessionId) : sessionId;
    const candidates = wireId === sessionId ? [sessionId] : [wireId, sessionId];
    const isActive = typeof child.isActive === "function"
      ? candidates.find((c) => child.isActive(c) === true) ?? null
      : null;
    if (typeof child.isActive === "function" && isActive === null) {
      return { ok: true, stopped: "not-running" };
    }
    const caps = (() => {
      try { return child.adapter?.capabilities?.() ?? {}; } catch { return {}; }
    })();
    if (caps.cancel !== true) return { ok: true, stopped: "unsupported" };
    try {
      // Tell the adapter a cancel was REQUESTED before the abort can settle the
      // turn. Only this layer knows intent; the adapter sees just an idle
      // runtime with no text, which is otherwise the empty-failure shape.
      child.adapter?.markCancelRequested?.(isActive ?? wireId);
      await child.request("session/cancel", { sessionId: isActive ?? wireId });
      return { ok: true, stopped: "cancelled" };
    } catch (e) {
      return { ok: false, stopped: "error", message: e?.message || String(e) };
    }
  }

  #meterLine(key, kind, info) {
    try {
      mkdirSync(path.dirname(this.config.meterFile), { recursive: true });
      appendFileSync(
        this.config.meterFile,
        `${JSON.stringify({ agent: key, kind, at: new Date(this.now()).toISOString(), ...info })}\n`,
      );
    } catch (e) {
      this.log.warn(`[agent-runner] meter write failed: ${e.message}`);
    }
  }

  // Residency metering (add-residency-resource-billing): one sample per resident
  // child per minute, attributed to its member agents. A shared pod's footprint
  // is split equally and marked `shared` — transparent approximation, never a
  // silent one. Unknown RSS is skipped (absent), never booked as zero.
  // CPU: the minute's CPU delta MINUS the turn CPU already billed to callers, so
  // idle compute lands on the deployer and turn compute is never double-counted.
  #emitResidencySample() {
    if (!this.events) return;
    const windowMs = 60_000;
    const byChild = new Map();
    for (const [agentKey, route] of this.groups) {
      const entry = this.entries.get(agentKey);
      if (!entry) continue;
      const arr = byChild.get(route.childKey) ?? [];
      arr.push(entry);
      byChild.set(route.childKey, arr);
    }
    if (!this.residencyCpu) this.residencyCpu = new Map();
    for (const [childKey, members] of byChild) {
      const child = this.children.get(childKey);
      if (!child) { this.residencyCpu.delete(childKey); continue; }
      const rss = sampleRssBytes(child.pid);
      // Memory guard (add-child-memory-guard): one runaway child must not OOM
      // the whole pod. An IDLE over-limit child is stopped now (warm re-warms on
      // next touch); an ACTIVE one is only flagged and marked draining — killing
      // a turn mid-flight would destroy a caller's result, not protect them.
      const limitMb = this.config.childMemLimitMb;
      if (limitMb > 0 && rss != null && rss / 1_048_576 > limitMb) {
        const rssMb = Math.round(rss / 1_048_576);
        for (const entry of members) this.#fleetEmit("child_mem_exceeded", entry, { rss_mb: rssMb, limit_mb: limitMb, active: child.activeTurns > 0 });
        if (child.activeTurns > 0) {
          child.draining = true;
          this.log.warn(`[agent-runner] ${childKey} RSS ${rssMb}MB > ${limitMb}MB — active turn; will stop when idle`);
        } else {
          this.#dropChild(childKey, child);
          this.residencyCpu.delete(childKey);
          for (const entry of members) this.#fleetEmit("reaped", entry, { reason: "mem-limit" });
          this.log.warn(`[agent-runner] ${childKey} RSS ${rssMb}MB > ${limitMb}MB — stopped (warm re-warms on next touch)`);
          this.#releaseSharedClaim(child);
          child.stop().catch(() => {});
          continue;
        }
      }
      const cur = sampleCpuMs(child.pid);
      const st = this.residencyCpu.get(childKey);
      let idleCpuMs = null;
      if (Number.isFinite(cur)) {
        // A re-warmed child has a new pid: its cumulative CPU is unrelated to the
        // previous process, so restart the window instead of booking a delta.
        const prev = st && st.pid === child.pid && Number.isFinite(st.lastMs) ? st.lastMs : cur;
        const delta = Math.max(0, cur - prev);
        idleCpuMs = Math.max(0, delta - (st && st.pid === child.pid ? st.turnMs : 0));
        this.residencyCpu.set(childKey, { pid: child.pid, lastMs: cur, turnMs: 0 });
      } else {
        this.residencyCpu.set(childKey, { pid: child.pid, lastMs: null, turnMs: 0 });
      }
      if (rss == null && idleCpuMs == null) continue;
      const memMbMs = rss == null ? null : ((rss / 1_048_576) * windowMs) / members.length;
      const cpuMs = idleCpuMs == null ? null : idleCpuMs / members.length;
      for (const entry of members) {
        this.#fleetEmit("resident_sample", entry, {
          ...(memMbMs != null ? { mem_mb_ms: memMbMs } : {}),
          ...(cpuMs != null ? { cpu_ms: cpuMs } : {}),
          window_ms: windowMs,
          ...(members.length > 1 ? { shared: true, members: members.length } : {}),
        });
      }
    }
  }

  // Storage metering (add-residency-resource-billing): one sample per agent per
  // day, measured from its materialized home. A pod's directory is shared by
  // its members and split equally. Measurement failure skips the day — never 0.
  // Public trigger for the daily storage sample pass (openspec:
  // meter-hosted-workspace-disk). The timer calls this on its cadence; tests and
  // ops can invoke it directly. Emits nothing without an events sink/homeRoot.
  sampleStorageNow() {
    this.#emitStorageSample();
  }

  // Ops-triggered storage pass (sh6-fleetops B / reclaim-orphaned-agent-homes 5.3).
  // The daily timer is 24h and boot only emits; a drill or an incident needs the
  // SAME pass on demand: emit the orphan sample, then (only when
  // orphanHomeRetainDays > 0) run the reclaim and report what was deleted. Never
  // deletes without an explicit >0 retain window — measure-only is the default.
  async storagePassNow() {
    const at = new Date().toISOString();
    this.#emitStorageSample();
    const days = Number(this.config.orphanHomeRetainDays) || 0;
    const reclaimed = days > 0 ? await this.#reclaimOrphanHomes() : [];
    // What the same pure predicate still sees after the pass — the warm/
    // served keep-set is visible here (a protected home never appears).
    const servedKeys = new Set([...this.groups.keys()]);
    for (const route of this.groups.values()) servedKeys.add(route.childKey);
    const remaining = orphanHomes({
      homeRoot: this.config.homeRoot,
      servedKeys: [...servedKeys],
      retained: [...this.entries.keys()],
    }).map((o) => ({ key: o.key, bytes: o.bytes, ageDays: Number(o.ageDays.toFixed(2)) }));
    return {
      at,
      retainDays: days,
      reclaimed,
      remaining,
      entries: [...this.entries.keys()],
      groups: [...this.groups.keys()],
    };
  }

  #emitStorageSample() {
    if (!this.events || !this.config.homeRoot) return;
    const byChild = new Map();
    for (const [agentKey, route] of this.groups) {
      const entry = this.entries.get(agentKey);
      if (!entry) continue;
      const arr = byChild.get(route.childKey) ?? [];
      arr.push({ entry, agentKey });
      byChild.set(route.childKey, arr);
    }
    for (const [childKey, members] of byChild) {
      // Solo/pod homes live at <homeRoot>/<childKey>; ACP workspaces at
      // <homeRoot>/ws/<agentKey>. Take whichever exists (largest wins).
      let bytes = null;
      for (const p of [path.join(this.config.homeRoot, childKey), ...members.map((m) => path.join(this.config.homeRoot, "ws", m.agentKey))]) {
        try {
          const kb = Number(String(execSync(`du -sk ${JSON.stringify(p)}`, { encoding: "utf8" })).trim().split(/\s+/)[0]);
          if (Number.isFinite(kb) && (bytes == null || kb * 1024 > bytes)) bytes = kb * 1024;
        } catch { /* missing dir or no du: try the next candidate */ }
      }
      if (bytes == null) continue;
      const share = Math.round(bytes / members.length);
      for (const { entry } of members) {
        this.#fleetEmit("storage_sample", entry, {
          bytes: share,
          ...(members.length > 1 ? { shared: true, members: members.length } : {}),
        });
      }
    }
    // Hosted shared-workspace disks are billed as their own storage roots
    // (openspec: meter-hosted-workspace-disk). The decision of WHICH disks to
    // bill (and to whom) is a pure function, unit-tested; this loop just
    // measures and emits.
    for (const { root, deployer } of hostedWorkspaceDisks(this.entries.values(), this.registryClient?.feedOwner)) {
      let bytes = null;
      try {
        const kb = Number(String(execSync(`du -sk ${JSON.stringify(root)}`, { encoding: "utf8" })).trim().split(/\s+/)[0]);
        if (Number.isFinite(kb)) bytes = kb * 1024;
      } catch { /* disk unreachable now: skip today's sample, never 0 */ }
      if (bytes == null) continue;
      const id = path.basename(root) || root;
      this.#fleetEmitRaw({ kind: "storage_sample", agent: `workspace:${id}`, payload: { bytes, deployer } });
    }

    // Orphan homes (reclaim-orphaned-agent-homes): undeployed agents keep
    // their materialized home on disk forever — storage_sample never sees it
    // because it only walks served groups. Report the invisible bytes; with
    // orphanHomeRetainDays > 0 the daily pass also deletes stale ones (below).
    // Retention whitelist: every key the runner still knows (registry blip
    // mid-scan would otherwise orphan a live home) plus warm-zone homes of
    // currently served agents (their entries are in groups already).
    const orphanServed = new Set([...this.groups.keys()]);
    for (const route of this.groups.values()) orphanServed.add(route.childKey);
    const retainedKeys = new Set(this.entries.keys());
    for (const o of orphanHomes({ homeRoot: this.config.homeRoot, servedKeys: [...orphanServed], retained: [...retainedKeys] }).sort((a, b) => b.bytes - a.bytes)) {
      this.log.log(`[agent-runner] orphan home: ${o.key} (${o.bytes} B, ${o.ageDays.toFixed(1)} d old)`);
      this.#fleetEmitRaw({ kind: "orphan_home", agent: `home:${o.key}`, payload: { key: o.key, bytes: o.bytes, age_days: Math.round(o.ageDays) } });
    }
  }

  // Reclaim orphan homes (reclaim-orphaned-agent-homes): default OFF
  // (orphanHomeRetainDays = 0 means measure-only). When enabled, a home must
  // be older than the retain window AND absent from a freshly re-listed
  // served set (double confirmation: a re-deploy between measure and delete
  // must not lose data). Deletion is logged + emitted as an audit event.
  async #reclaimOrphanHomes() {
    const days = Number(this.config.orphanHomeRetainDays) || 0;
    if (days <= 0 || !this.config.homeRoot || !this.registryClient) return [];
    const served = await this.registryClient.listServedAgents().catch(() => null);
    if (!served) return []; // registry unreachable: never delete on a guess
    const servedKeys = new Set(served.map(agentKeyFor));
    for (const route of this.groups.values()) servedKeys.add(route.childKey);
    const reclaimed = [];
    for (const o of orphanHomes({ homeRoot: this.config.homeRoot, servedKeys: [...servedKeys] })) {
      if (o.ageDays < days) continue; // inside the retain window: keep
      const key = o.key.startsWith("ws/") ? o.key.slice(3) : o.key;
      try {
        rmSync(path.join(this.config.homeRoot, o.key), { recursive: true, force: true });
        this.log.log(`[agent-runner] reclaimed orphan home ${o.key} (${o.bytes} B, ${o.ageDays.toFixed(1)} d old)`);
        this.#fleetEmitRaw({ kind: "orphan_home_reclaimed", agent: `home:${o.key}`, payload: { key, bytes: o.bytes, at: new Date().toISOString() } });
        reclaimed.push({ key: o.key, bytes: o.bytes, ageDays: Number(o.ageDays.toFixed(2)) });
      } catch (e) {
        this.log.warn(`[agent-runner] orphan home reclaim failed (${o.key}): ${e.message}`);
      }
    }
    return reclaimed;
  }

  // Emit a fleet event with an explicit agent key (not an entry). Used for
  // synthetic targets like `workspace:<id>` that have no registry entry.
  #fleetEmitRaw(ev) {
    if (!this.events) return;
    try {
      this.events(ev);
    } catch { /* observability must never break a turn */ }
  }

  // Fleet event emit (add-fleet-event-backbone): the reporter slugifies the
  // agent identity; a broken sink never breaks serving. Returns whether the
  // event reached the sink, so a metering packet that vanished is a warn-able
  // gap instead of a silent no-op (subagent-metering-runner-hook 2.3).
  #fleetEmit(kind, entryOrKey, payload = {}) {
    if (!this.events) return false;
    try {
      const entry = typeof entryOrKey === "string" ? this.entries.get(entryOrKey) : entryOrKey;
      this.events({ kind, agent: entry?.path ?? String(entryOrKey), payload });
      return true;
    } catch {
      return false; // observability must never break a turn
    }
  }

  // Per-child resource boundary wiring (story us-wxr-child-isolation): one
  // runner-level policy handed to every child; each child owns its own guard
  // and kill path, so a breach only ever terminates that child. Telemetry goes
  // through the fleet sink, including the default-path isolation=off marker.
  #childIsolationOptions(childKey, entriesOrKey, getChild = null) {
    const targets = Array.isArray(entriesOrKey) ? entriesOrKey.filter(Boolean) : entriesOrKey;
    return {
      isolation: resolveChildIsolationPolicy(this.config),
      onIsolationEvent: (ev) => {
        const kind = ev?.kind || "child_isolation";
        const payload = { child: childKey, ...(ev?.payload ?? {}) };
        if (Array.isArray(targets)) {
          for (const entry of targets) this.#fleetEmit(kind, entry, payload);
        } else if (targets) {
          this.#fleetEmit(kind, targets, payload);
        }
      },
      onIsolationTerminated: () => {
        const target = typeof getChild === "function" ? getChild() : null;
        if (target && this.children.get(childKey) === target) {
          this.children.delete(childKey);
          this.#releaseSharedClaim(target);
        }
      },
    };
  }

  // Child-turn metering (subagent-metering-runner-hook 1.1). A dispatched turn
  // (`subagent` non-null, i.e. it carried parent keys) emits a child-turn packet
  // to the same metering channel the dsh path uses: `splitUsage` reads the token
  // counts, `subagentTurnPacket` resolves attribution (upstream→dispatch→none)
  // and stamps prompt/completion/total plus the descriptor identity pair.
  // Memory-only: no ledger row is kept here. Never throws — metering must not
  // break the turn; a packet that reaches no sink is warned with the child
  // session named (a ledger gap is observable, never silently swallowed).
  #emitSubagentTurn(entry, subagent, { usage = null, model = null, outcome = "ok" } = {}) {
    if (!subagent) return;
    try {
      const { promptTokens, completionTokens } = splitUsage(usage);
      const identity = runnerEntryIdentity(entry);
      const packet = subagentTurnPacket({
        childSessionId: subagent.childSessionId,
        childTurnId: subagent.childTurnId ?? null,
        dispatchLink: subagent.dispatchLink ?? null,
        agentId: identity.agentId,
        packId: identity.packId,
        promptTokens,
        completionTokens,
        model,
        outcome,
      });
      if (!this.#fleetEmit("subagent_turn", entry, packet)) {
        this.log.warn(`[agent-runner] subagent turn ${subagent.childSessionId} not reported (no fleet event sink) — metering gap`);
      }
    } catch (e) {
      this.log.warn(`[agent-runner] subagent turn ${subagent.childSessionId} report failed: ${e?.message || e}`);
    }
  }

  async #spawnChild(key, entry) {
    // Harness selection (add-harness-adapter D5, hoisted by
    // add-harness-materializer D1): the descriptor's declared harness wins,
    // else the runner default. The registry resolves it to an adapter; an
    // unknown name throws UNSUPPORTED_HARNESS inside create() below (the
    // deploy gate normally refused earlier — the runner never assumes it
    // did) and the cold-start escalation retries it like any other spawn
    // failure. COMPOSITION is harness-aware: an ACP harness branches to its
    // own materializer and never builds a DSH_HOME; dsh keeps the exact
    // pre-existing pipeline below.
    const requestedHarness = typeof entry.metadata?.harness === "string" && entry.metadata.harness ? entry.metadata.harness : DEFAULT_HARNESS;
    // Same single routing point as the preflight (task 14.3). The profile
    // suffix survives resolveName; create() is what turns it into spec.profile.
    const route = harnessRoute(this.harnessRegistry, requestedHarness);
    const harnessName = route.harnessName;
    if (route.kind === "acp") {
      return this.#spawnAcpChild(key, entry, harnessName);
    }
    if (route.kind === "flotilla") {
      // Routing is wired (14.3), the TURN BRIDGE is not: FlotillaAcpxAdapter's
      // surface (createSession/sendPrompt) is not AgentChild's start/turn/stop,
      // and the shape-change layer must be written against the real acpx export
      // shape on a machine that has acpx installed (task 15.4 — do not invent
      // it). Refuse here, before any dsh home materialization, instead of
      // silently falling through to the dsh pipeline.
      throw Object.assign(
        new Error(`harness '${harnessName}' routes to the flotilla session layer, whose turn bridge is not wired yet (task 15.4) — refusing to spawn it on the dsh pipeline`),
        { code: "UNSUPPORTED_HARNESS", harness: harnessName },
      );
    }
    const { config } = this;
    const descriptor = entry.metadata;
    const skillContents = {};
    for (const p of descriptor.skills ?? []) {
      skillContents[p] = await this.registryClient.fetchSkillContent(p);
    }
    // Deployment secrets (add-deployment-secrets D4; reordered for
    // add-deployment-binding-grant 3.x): fetch EVERY declared secret by
    // reference BEFORE composing the MCP rows, because a connector binding row
    // is authenticated by one of those values. A fetch that cannot resolve still
    // fails composition loudly with the reference named — no partial set, no
    // fallback value.
    const secretRefs = descriptor.secret_refs ?? {};
    const secretValues = {};
    if (Object.keys(secretRefs).length > 0) {
      if (!config.packsBaseUrl) {
        throw new Error(`deployment secrets declared (${Object.keys(secretRefs).join(", ")}) but the pack gateway URL is not configured (AGENT_RUNNER_PACKS_URL)`);
      }
      for (const [name, ref] of Object.entries(secretRefs)) {
        try {
          secretValues[name] = await this.#fetchSecretValue(ref);
        } catch (e) {
          throw new Error(`deployment secret '${name}' (ref ${maskSecretRef(ref)}) could not be fetched — refusing to compose ${key}: ${e.message}`);
        }
      }
    }
    const mcpServers = this.#withFleetBridge(
      connectorBindingEntries(descriptor.connector_bindings, secretValues, {
        // A served agent's turns belong to its visitors, so its connector access is
        // mediated per turn rather than pinned to the deployer's token
        // (add-served-agent-connector-access D1/D2).
        facade: Boolean(descriptor.facade),
      }).concat(
        (descriptor.mcpServers ?? []).map((name) =>
          mcpEntry(name, { url: this.registryClient.mcpUrlFor(name), token: config.mcpToken }),
        ),
      ),
      // Owner rides on the bridge rows (4.4): this spawn composes for ONE agent,
      // so its deployer names the cell the fleet calls must reach.
      this.#fleetOwnerOf(descriptor),
      // Public face: skip the bridge entirely (see #withFleetBridge).
      // Role face (scope-fleet-bridge-by-role 2.1): declared mcpTools first,
      // else the role's default set; undefined keeps the legacy all-server rows.
      { publicFacing: descriptor.public_facing === true, allowedTools: effectiveFleetAllowedTools(descriptor) },
    );
    let memoryDiscipline = null;
    // Public face: never mount the owner's memory (fix-serving-public-facing D4).
    // The mount is the OWNER's store — for a customer-facing deployment that is
    // the platform owner's private memory (handoffs, run notes), not the
    // customer's. compose.js narrows `descriptor.mcpServers`, but this mount is
    // appended HERE by the runner and would otherwise sail past that filter.
    if (this.memoryMount && descriptor.public_facing !== true) {
      const memoryToken = await this.#memoryMountToken(entry);
      if (memoryToken) {
        mcpServers.push(dshMemoryMount(`${this.config.memoryUrl}/mcp`, memoryToken));
        memoryDiscipline = MEMORY_DISCIPLINE; // text travels with the mount (P0 D5)
      }
    }
    const spec = await materializeAgentHome({
      homeRoot: config.homeRoot,
      agentKey: key,
      entry,
      skillContents,
      mcpServers,
      mcpTools: descriptor.mcpTools ?? null,
      memoryDiscipline,
      seedHome: config.seedHome,
    });
    // Per-agent billing key (add-agent-platform-ops D2): fetch by reference
    // from the pack gateway (runner service credential) and pin it into the
    // private home's credential store — this child's turns bill the deployer.
    // A fetch failure keeps the runner-level key but is never silent.
    const keyRef = descriptor.billing_key_ref;
    let pinnedBillingKey = null;
    if (keyRef != null && config.packsBaseUrl) {
      try {
        pinnedBillingKey = await this.#fetchBillingKeyValue(keyRef);
        await applyBillingKey(spec.home, pinnedBillingKey);
        this.log.log(`[agent-runner] ${key} running on its own billing key (ref ${keyRef})`);
      } catch (e) {
        pinnedBillingKey = null;
        this.log.warn(`[agent-runner] billing key fetch failed for ${key} — falling back to the runner-level key: ${e.message}`);
      }
    }
    // Billing-gate pin record (add-billing-failure-parking D3): captured at
    // the pin point itself, runner-level fallback when nothing was pinned.
    // The home rides along: it is where the child's credential actually lives,
    // so the probe must judge that file, not this spawn's bookkeeping.
    await this.#recordBillingPin(key, pinnedBillingKey, spec.home);
    if (Object.keys(secretValues).length > 0) {
      applyDeploymentSecrets(spec.home, secretValues);
      this.log.log(`[agent-runner] ${key} pinned ${Object.keys(secretValues).length} deployment secret(s): ${Object.entries(secretRefs).map(([n, ref]) => `${n} ${maskSecretRef(ref, secretValues[n])}`).join(", ")}`);
    }
    // Effective turn budget (add-serving-budgets D3): the descriptor's
    // declared minutes take precedence; otherwise the runner's deployment
    // default. Over it the turn is hard-stopped (see turn()). The spawn
    // spec carries the resolved ms so the harness client's own request
    // timeout rides just past the budget instead of past the default.
    const budgetMinutes = Number(descriptor.effective_budget_minutes);
    const hasBudget = Number.isFinite(budgetMinutes) && budgetMinutes > 0;
    const turnBudgetMs = hasBudget ? budgetMinutes * 60_000 : config.turnTimeoutMs;
    const budgetLabel = hasBudget ? `${budgetMinutes}m` : `${Math.max(1, Math.ceil(config.turnTimeoutMs / 60_000))}m`;
    // Notification binding (add-agent-notifications D2/D3): captured at spawn;
    // a binding change is part of the identity hash, so a rebind re-spawns
    // instead of talking to the previous channel. The handler runs host-side
    // with the runner-held relay credential — the child never holds either.
    const notifyChannel = typeof descriptor.notify_channel === "string" && descriptor.notify_channel ? descriptor.notify_channel : null;
    // (harness selection lives at the top of #spawnChild — see the acp
    // dispatch note; the dsh pipeline below is its consumer.)
    const spawnSpec = {
      profile: config.dshProfile,
      patchPaths: spec.patchPaths,
      // Sandbox writable root (fix-agent-data-workspace-writes): dsh derives
      // the workspace-write boundary from the session cwd (initialize cwd,
      // else the spawn process cwd), so a declared data workspace becomes
      // the child's cwd — the data dir turns writable, nothing else widens
      // (home stays out: it holds credentials and the persona preset).
      // No declaration → config.cwd exactly as before.
      cwd: spec.dataDir ?? config.cwd,
      // The child sees the runner's environment minus every relay
      // credential (add-agent-notifications D2): the token's sole owner is
      // this process's configuration. A declared data workspace adds
      // AGENT_DATA_DIR (+ AGENT_DATA_QUOTA_MB) on top — no declaration,
      // no keys (facet-mcp-foundation-v1 3.1).
      env: workspaceChildEnv(spec, scrubbedChildEnv(process.env)),
      provider: config.provider,
      // Per-deployment model (ADR-0019): the descriptor's effective model
      // wins; absent falls back to the runner's deployment-level default.
      // The provider family stays the runner's — the model string resolves
      // through the routing store (LLM_PROVIDERS_STORE).
      model: typeof descriptor.effective_model === "string" && descriptor.effective_model
        ? descriptor.effective_model
        : config.model,
      presetId: spec.presetId,
      version: descriptor.packVersion ?? null,
    };
    let child = null;
    const onExit = () => {
      if (child) this.#dropChild(key, child);
    };
    const adapter = this.harnessRegistry.create(harnessName, {
      key,
      log: this.log,
      onNotify: (payload) => this.notifier.send({ agent: key, boundChannel: notifyChannel, ...payload }),
      // Matters (add-matter-threads D3): wired ONLY for facade descriptors —
      // the deployment identity rides the closure, and a successful open
      // piggybacks a notify on the bound channel (no binding → the notifier's
      // own decline, which is fine).
      ...(descriptor.facade
        ? {
            onMatter: async (payload) => {
              const out = await this.matters.handle({
                packId: descriptor.packId,
                agentId: descriptor.agentId,
                agent: key,
                agentPath: descriptor.agent_path ?? null,
                op: payload?.op,
                args: payload?.args,
                session: this.activeSessions.get(key) ?? null,
                scope: this.activeSessions.get(`${key}\u0000scope`) ?? null,
              });
              if (out?.ok && payload?.op === "open" && typeof out.id === "string") {
                this.notifier
                  .send({
                    agent: key,
                    boundChannel: notifyChannel,
                    event: "matter_opened",
                    text: `新事项 ${out.id}: ${String(payload?.args?.summary ?? "").slice(0, 120)}`,
                  })
                  .catch(() => {});
              }
              return out;
            },
          }
        : {}),
      // Connector mediation (add-served-agent-connector-access D2): facade-gated,
      // same closure contract as onMatter. The turn's visitor scope is read HERE,
      // at call time, so one child serving many visitors never crosses identities.
      // The platform decides what that scope means; an unregistered one is
      // refused there, never quietly downgraded to the deployer.
      ...(descriptor.facade
        ? {
            onConnectorCall: async (payload) =>
              this.connectorActions.handle({
                packId: descriptor.packId,
                agentId: descriptor.agentId,
                agent: key,
                agentPath: descriptor.agent_path ?? null,
                bindings: descriptor.connector_bindings ?? [],
                op: payload?.op,
                args: payload?.args,
                scope: this.activeSessions.get(`${key}\u0000scope`) ?? null,
              }),
          }
        : {}),
      onExit,
      turnTimeoutMs: turnBudgetMs,
      budgetLabel,
      spawnSpec,
      // The dsh factory needs the manager-owned client factory (which carries
      // the private home) — an ACP harness ignores it.
      dshFactory: (args) => new DshHarnessAdapter({
        ...args,
        clientFactory: this.clientFactory({ ...spec, turnBudgetMs }),
      }),
    });
    child = new AgentChild({ key, spawnSpec, turnTimeoutMs: turnBudgetMs, budgetLabel, log: this.log, adapter, ...this.#childIsolationOptions(key, entry, () => child) });
    this.children.set(key, child);
    this.log.log(`[agent-runner] cold-starting ${key} (v${child.version ?? "?"}, harness=${harnessName}, ${mcpServers.length} MCP, ${(descriptor.skills ?? []).length} skills)`);
    try {
      await child.start();
    } catch (e) {
      // A failed cold-start must not leave a half-built child in the map —
      // the next turn would reuse it and crash on its null client (live
      // finding 2026-10-11: an adapter-miss start left "reading 'prompt'"
      // for every later turn until restart). Identity-guarded so a
      // concurrently replaced child is never evicted.
      this.#dropChild(key, child);
      throw e;
    }
    // Deferred MCP mount (openspec: deferred-mcp-mount-after-ready 1.1): the
    // first-write set was decided at materialization; THIS is the post-ready
    // half — a deferredTier full write, delivery (in-place rebuild, or the
    // hot-swap branch the plan names), then a registry re-read. It runs before
    // the spawn returns and never fails it: the core set is already serving.
    if (spec.deferredMcp) {
      try {
        await this.#mountDeferredMcp(child, spec.deferredMcp);
      } catch (e) {
        // A failed deferred rebuild leaves a dead generation in the map; evict
        // it so the ladder's retry builds a fresh one (identity-guarded).
        this.#dropChild(key, child);
        throw e;
      }
    }
    // Residency hooks (add-agent-residency): the rollover's deferred day roll
    // rides a warm agent's re-warm. Fire-and-forget — never blocks serving.
    this.onSpawnHook?.(key, entry);
    // Shared workspace (openspec: shared-agent-workspace): acquire the claim on
    // the member's behalf and keep it warm. A claim we cannot acquire means the
    // unit is held by another member — record it on the child so gated writes
    // refuse rather than proceed, and the stop path releases only what we own.
    // The claim/refuse/off decision is `claimUnitFromDescriptor`'s (compose.js)
    // — the tenant rule is shared with the child env dispatch, and the lease
    // key is derived from the disk here.
    if (spec.sharedWorkspace) {
      await this.#acquireSharedClaim(key, child, spec.sharedWorkspace);
    }
    return child;
  }

  // Hold the shared-workspace claim for a member: acquire, then heartbeat on an
  // interval; the child carries the state so release is keyed to it. A failed
  // acquire is recorded (child.sharedClaim = {ok:false,...}) — the member's
  // gated writes must check it, never assume.
  //
  // The decision itself is NOT made here: `claimUnitFromDescriptor` (compose.js)
  // is the single rule, so the runner can never claim under one tenant while
  // the child is told another (or none); its unit is the disk's, not a label
  // typed into an older registry entry.
  async #acquireSharedClaim(key, child, shared) {
    // The descriptor can be an older registry entry / a hand-written one whose
    // `unit` was typed by a deployer; the cell turn path derives the lease key
    // from the disk root. Claiming the hand-written label would put two locks
    // on one directory (each writer thinking it holds the only one). Recompute
    // from the same root here — the only place that actually calls claimUnit —
    // while leaving the child env / sharedClaimPlan contract untouched.
    const plan = claimUnitFromDescriptor(shared, this.env);
    if (!plan || plan.mode === SHARED_CLAIM_MODE.OFF) {
      // No declaration, or claiming is disabled for this whole deployment
      // (private-home legacy path): nothing held, nothing to release.
      child.sharedClaim = null;
      return;
    }
    const holder = `runner@${this.config.fleetId || "runner"}:${key}`;
    const state = { tenant: plan.tenant, unit: plan.unit, holder, ok: false, timer: null };
    child.sharedClaim = state;
    if (plan.mode === SHARED_CLAIM_MODE.REFUSE) {
      // A declared shared root with NO tenant while a workspace service IS
      // configured. The lease cannot be acquired, and writing anyway would
      // bypass it (the turn path fails closed on the same gap). Enforcement
      // in-repo: `workspaceChildEnv` withholds the lease keys for this exact
      // plan, so the child's workspace MCP refuses for lack of a tenant. The
      // state also stays `ok:false` here, so no stop path releases a lease we
      // never held.
      this.log.warn(`[agent-runner] ${key} shared unit ${plan.unit} declared without a tenant — claim refused, no lease keys to the child`);
      return;
    }
    try {
      const out = await claimUnit({ tenant: plan.tenant, unit: plan.unit, holder });
      state.ok = out.ok === true;
      if (!state.ok) {
        this.log.warn(`[agent-runner] ${key} could not claim shared unit ${plan.unit} (${out.reason}) — gated writes refuse`);
        return;
      }
      state.timer = setInterval(() => {
        renewUnit({ tenant: plan.tenant, unit: plan.unit, holder }).then((r) => {
          if (!r.ok) this.log.warn(`[agent-runner] ${key} shared-claim renew failed for ${plan.unit}`);
        });
      }, CLAIM_HEARTBEAT_MS);
      state.timer.unref?.();
    } catch (e) {
      state.ok = false;
      this.log.warn(`[agent-runner] ${key} shared-claim acquire errored: ${e?.message || e}`);
    }
  }

  // Deferred MCP mount — runner path (openspec: deferred-mcp-mount-after-ready).
  // The plan was produced by materialization (`spec.deferredMcp`: full entry set
  // + core/deferred name split + delivery). This method supplies the LIVE child
  // seams the lifecycle needs:
  //   rebuild       — `child.restart()` (in-place process replacement; the
  //                   deferred full patch is on disk, the new process reads it)
  //   toolRegistry  — the child's own `debug/toolRegistry`, the ONLY roster
  //                   evidence: "written" ≠ "mounted" (live 2026-12-08).
  // A failed WRITE or roster shortfall never fails the spawn (the core set is
  // already serving; the absent servers are named). The ONE exception is a
  // failed rebuild: the old process is gone, so the child is dead and the
  // spawn must fail for the ladder to retry.
  async #mountDeferredMcp(child, plan) {
    const label = `deferred-mcp ${child.key}`;
    // The rebuild path replaces the process, which would kill an in-flight
    // turn. This mount runs inside the spawn, so "busy" here means a racing
    // caller already got the core generation: leave it serving, skip the
    // deferred half (the next spawn retries) rather than breaking a turn.
    if (plan.delivery === "restart" && child.activeTurns > 0) {
      this.log.warn(`[agent-runner] ${label}: a turn is already running on the core-only generation; deferred mount skipped (non-core stays absent until the next spawn)`);
      return { ok: false, delivery: null, roster: null, skipped: "child busy" };
    }
    let out;
    try {
      out = await deliverDeferredMcp({
        plan,
        rebuild: () => child.restart(),
        toolRegistry: (params) => child.request("debug/toolRegistry", params ?? {}),
        log: this.log,
        label,
        // Roster settle window: the child connects its MCP clients serially,
        // so "written" needs a bounded wait before it can read as "mounted".
        // Deployment-tunable (tests set 0); absent keeps the library default.
        ...(this.config.mcpDeferredSettleMs !== undefined ? { settleMs: this.config.mcpDeferredSettleMs } : {}),
        ...(this.config.mcpDeferredPollMs !== undefined ? { pollMs: this.config.mcpDeferredPollMs } : {}),
      });
    } catch (e) {
      this.log.error(
        `[agent-runner] ${label}: deferred mount failed; non-core MCP server(s) stay absent: ` +
        `${plan.deferredNames.join(", ")} — ${e?.message || e}`,
      );
      return { ok: false, phase: "write", delivery: null, roster: null, error: String(e?.message || e) };
    }
    if (!out.ok && out.phase === "rebuild") {
      // The live process was replaced and the replacement did not come up:
      // this child is dead, so fail the spawn (the ladder retries) instead of
      // handing a corpse to the first turn.
      throw Object.assign(new Error(`deferred rebuild failed for ${child.key}: ${out.error}`), { code: -32004, cause: out });
    }
    if (!out.ok && out.written) {
      this.log.warn(
        `[agent-runner] ${label}: the full patch is written and delivered, but the roster is not proven ` +
        `(${plan.deferredNames.length} deferred server(s)); absent ones are named above and stay unmounted`,
      );
    }
    return out;
  }

  // ── ACP composition (add-harness-materializer D1/D2/D4) ────────────────────
  // Pack content lands in the layout the ACP binary natively reads — a
  // private workspace, never a DSH_HOME. The credential honesty matrix lives
  // here: the deployment's billing key overrides the runner's standing
  // credential through spawnSpec.acpCredentialEnv (attribution parity with
  // the dsh path's applyBillingKey); deployment secrets are REFUSED — the
  // process env is not a controlled channel for an arbitrary ACP binary, and
  // fail-closed beats the pre-slice④ silent loss into a home nobody read;
  // tool allowlists degrade open with a warning (no ACP equivalent).
  async #spawnAcpChild(key, entry, harnessName) {
    const { config } = this;
    const descriptor = entry.metadata;
    // ACP permission policy (gate-acp-tool-permissions-by-policy): pull the
    // PUBLIC_FACING_DENIED_TOOLS from dsh-profile.js so the ACP gate and the
    // dsh gate share ONE deny set (not a duplicate table). Legacy mode falls
    // back to the global env check.
    let deniedTools = null;
    try {
      const { PUBLIC_FACING_DENIED_TOOLS } = await import("../dsh-profile.js");
      deniedTools = PUBLIC_FACING_DENIED_TOOLS;
    } catch { /* dsh-profile not available — deny set falls back to null */ }
    const legacyMode = String(process.env.AGENT_RUNNER_ACP_POLICY ?? "").toLowerCase() === "legacy";
    const policy = legacyMode
      ? { decide: (_req, _ctx) => ({ allow: true, reason: "legacy-mode: allow all" }) }
      : { decide: acpDecide, policyContext: acpPolicyContext };
    const policyCtx = legacyMode
      ? { publicFacing: descriptor.public_facing === true, mcpTools: descriptor.mcpTools ?? null, legacyMode: true, deniedTools: null }
      : acpPolicyContext(descriptor, deniedTools, false);
    const skillContents = {};
    for (const p of descriptor.skills ?? []) {
      skillContents[p] = await this.registryClient.fetchSkillContent(p);
    }
    // Discipline (gate-acp-memory-mount-by-public-facing 4.5): any row the
    // runner appends BELOW this line (memory, input-request, future bridges)
    // must gate on descriptor.public_facing — a public-facing agent is a
    // visitor and must never see owner-private surfaces.
    const mcpServers = acpMcpServers(descriptor.mcpServers ?? [], this.registryClient, config.registryToken);
    // 结构化输入面（add-input-request-cards D2）：ACP 侧没有 stdio 挂载，也没有
    // userQuestions seam，所以平台把同一个工具暴露成 http MCP；这里在 registry
    // 行之后追加这一行。**只有部署显式给了端点、令牌与 owner 才挂**——缺配置时
    // 工具面少一个工具（degrade open），而不是让 agent 调到一个连不上的地址，
    // 或落一行没人能答的记录。
    //
    // owner 的来源（add-acp-input-request-owner）：优先用 descriptor 里部署时写下的
    // 部署者邮箱——它来自部署会话的身份，同一 runner 上不同人部署的 agent 各归各人；
    // 部署级 INPUT_REQUEST_OWNER_EMAIL 退为兜底（一个 runner 全包给同一个人的旧姿态）。
    // 两者皆空则不挂：没有归属的卡没人能答，宁可不给工具。
    const inputRequestOwner = inputRequestOwnerOf(descriptor, config);
    // Public face (gate-acp-memory-mount-by-public-facing): the structured
    // input bridge is a private surface (answer cards land in the deployer's
    // mailbox) — a public-facing agent must not get it.
    if (descriptor.public_facing !== true && config.inputRequestMcpUrl && config.inputRequestMcpToken && inputRequestOwner) {
      mcpServers.push({
        type: "http",
        name: "input-request",
        url: config.inputRequestMcpUrl,
        headers: [
          { name: "Authorization", value: `Bearer ${config.inputRequestMcpToken}` },
          { name: "x-input-request-owner", value: inputRequestOwner },
          { name: "x-input-request-session", value: String(key) },
        ],
      });
    }
    let memoryDiscipline = null;
    let mountedMemoryToken = null;
    // Public face (gate-acp-memory-mount-by-public-facing): never mount the
    // owner's memory on a customer-facing ACP agent — same gate as the dsh
    // path. The mount token resolves to the platform owner's private memory.
    if (this.memoryMount && descriptor.public_facing !== true) {
      const memoryToken = await this.#memoryMountToken(entry);
      if (memoryToken) {
        mountedMemoryToken = memoryToken;
        mcpServers.push(acpMemoryMount(`${config.memoryUrl}/mcp`, memoryToken));
        memoryDiscipline = `${MEMORY_DISCIPLINE}${ACP_MEMORY_OVERLAY}`; // text travels with the mount (P0 D5)
      }
    }
    // 挂载裁决本身也要留痕（close-acp-memory-loop 5.4）：public_facing 门、配置缺失、
    // 铸令牌为空，三者都会让 agent「没有记忆」却看不出原因。
    if (!mountedMemoryToken) {
      this.log.log(
        `[agent-runner] ${key}: memory mount skipped`
        + ` (public_facing=${descriptor.public_facing === true}, mount_configured=${this.memoryMount},`
        + ` namespace=${memoryNamespaceFor(entry) ?? "-"})`,
      );
    }
    // 同舰队工具面（give-acp-members-fleet-tools 2.1）：dsh 两条路径都用
    // #withFleetBridge 把 fleet/fleet-architect 行填进 MCP 配置，ACP 此前只有
    // registry + input-request + memory，结构上拿不到 report_status。这里按 ACP
    // 的 http 行形状追加同一组行，owner 复用 inputRequestOwnerOf（部署者邮箱）——
    // 两条 lane 一个 owner，另造一份迟早会对不上。owner 空（没归属，门会回
    // 400）或 public-facing（观众面不该有舰队内部工具，同 dsh 规则）则不追加。
    // 缺席原因进状态字段（give-acp-members-fleet-tools 3.1）：看板读到
    // "skipped: …" 而不是沉默。
    // Clear any leftover reason from a previous spawn that threw before the
    // gate below (a stale "skipped" would stick to this healthy spawn).
    recordAcpBridgeSkip("");
    // Same stale-state discipline for the role trim (scope-fleet-bridge-by-role
    // 2.2): a previous spawn's cut must not stick to this one.
    recordBridgeTrim(null);
    if (descriptor.public_facing === true) {
      recordAcpBridgeSkip("public-facing agent excluded");
    } else if (!inputRequestOwner) {
      recordAcpBridgeSkip("no owner (deployer email missing)");
    } else {
      // 岗位坐标（give-acp-members-fleet-attribution 2.1）：编队写回的
      // `fleet_post` 随行进 header，卫星 host 按请求注入 `__fleetIdentity`，
      // 自回合也能归因到岗位。没有坐标就不写——这是唯一允许的来源。
      // 岗位工具面（scope-fleet-bridge-by-role 2.1）：descriptor.mcpTools 里
      // 真正声明了桥工具时它就是该岗位的面；否则回落到岗位默认集
      // （conductor/worker/reviewer/verifier/steward）；两者皆无 → undefined
      // = legacy 整组，行为与改前逐字节相同。public-facing 已在上面先排除。
      const allowedTools = effectiveFleetAllowedTools(descriptor);
      // Bridge rows WIN over a descriptor-declared row of the same name (same
      // rule as #withFleetBridge) — including a row this role's face trimmed:
      // a gateway-pointing row under that name would 405, not serve the fleet.
      // Only once a bridge actually proved itself: with no bridge those rows
      // are the pack's own declaration and must survive (pre-change shape).
      if (this.fleetBridge?.origin) {
        const owned = new Set(FLEET_BRIDGE_SERVERS);
        for (let i = mcpServers.length - 1; i >= 0; i -= 1) {
          if (owned.has(mcpServers[i]?.name)) mcpServers.splice(i, 1);
        }
      }
      mcpServers.push(...this.#fleetBridgeAcpRows(inputRequestOwner, descriptor.fleet_post ?? null, allowedTools));
      recordAcpBridgeSkip(""); // bridge attached → clear stale skip reason
    }
    const spec = materializeAcpWorkspace({
      homeRoot: config.homeRoot,
      agentKey: key,
      entry,
      skillContents,
      harnessName,
      memoryDiscipline,
      log: this.log,
    });
    if (descriptor.mcpTools && typeof descriptor.mcpTools === "object" && Object.keys(descriptor.mcpTools).length > 0) {
      this.log.warn(`[agent-runner] ${key}: mcpTools allowlist is enforced via ACP permission policy (not a tool-removal gate — tools are denied at permission-request time)`);
    }
    const refusal = acpSecretsRefusal(descriptor.secret_refs ?? {}, harnessName);
    if (refusal) throw refusal;
    // Per-deployment billing key: fetch by reference (the same route the dsh
    // path uses), then override the standing credential. A fetch failure
    // degrades to the standing credential with a warning — verbatim the dsh
    // contract.
    let acpCredentialEnvValue = null;
    let pinnedBillingKey = null;
    const keyRef = descriptor.billing_key_ref;
    if (keyRef != null && config.packsBaseUrl) {
      try {
        pinnedBillingKey = await this.#fetchBillingKeyValue(keyRef);
        acpCredentialEnvValue = acpCredentialEnv(pinnedBillingKey);
        this.log.log(`[agent-runner] ${key} running on its own billing key (ref ${keyRef})`);
      } catch (e) {
        this.log.warn(`[agent-runner] billing key fetch failed for ${key} — falling back to the runner-level key: ${e.message}`);
      }
    }
    // Billing-gate pin record, same discipline as the dsh path (D3). No home
    // here: the ACP lane hands the key to the child through the credential
    // ENV, so `pinnedBillingKey` (or the route's standing key) is exactly what
    // the child bills with — the dsh home-file divergence cannot arise.
    await this.#recordBillingPin(key, pinnedBillingKey);
    const budgetMinutes = Number(descriptor.effective_budget_minutes);
    const hasBudget = Number.isFinite(budgetMinutes) && budgetMinutes > 0;
    const turnBudgetMs = hasBudget ? budgetMinutes * 60_000 : config.turnTimeoutMs;
    const budgetLabel = hasBudget ? `${budgetMinutes}m` : `${Math.max(1, Math.ceil(config.turnTimeoutMs / 60_000))}m`;
    const notifyChannel = typeof descriptor.notify_channel === "string" && descriptor.notify_channel ? descriptor.notify_channel : null;
    // Recall preface (close-acp-memory-loop D2/D3): pulled once per spawn, before
    // the first turn, from the SAME namespace token the agent's MCP mount uses.
    // Never throws; the record below is what the execution ledger keeps so a
    // missing recall is visible instead of assumed.
    let memoryPreface = { text: "", source: "absent", entries: 0, chars: 0 };
    if (mountedMemoryToken && this.config.memoryPrefaceEnabled !== false) {
      try {
        memoryPreface = await buildMemoryPreface({
          url: this.config.memoryUrl,
          token: mountedMemoryToken,
          budget: this.config.memoryPrefaceChars,
          log: this.log,
        });
      } catch (e) {
        this.log.warn(`[agent-runner] ${key}: memory preface failed (${e?.message || e}) — turn proceeds without recall`);
      }
    }
    // 生产可观测性（close-acp-memory-loop 5.4）：preface 取到什么，必须每次 spawn
    // 都留一行——否则「声明了记忆、实际没带」只有沉默，线上无法区分空召回与没跑。
    this.log.log(
      `[agent-runner] ${key}: memory preface ${memoryPreface.source} entries=${memoryPreface.entries} chars=${memoryPreface.chars}`
      + ` (mount=${mountedMemoryToken ? "on" : "off"}, preface=${this.config.memoryPrefaceEnabled !== false ? "on" : "off"})`,
    );
    // 会话级能力挂载（execution-plane-decoupling P1 / C1）。开关默认关：关时下面
    // provider 不注入，turn 走 spawn cwd，与老路径逐字节一致。开时同一个常驻 ACP
    // 进程里的每个 session 各自物化到 `<homeRoot>/sessions/<sid>`，能力 digest 写在
    // 该树里可核对——这就是「把 ability 挂到正在运转的 ACP 进程上」的落点。
    const sessionAbilityEnabled = process.env.AGENT_RUNNER_SESSION_ABILITY === "1";
    const sessionCwdProvider = sessionAbilityEnabled
      ? async (sessionId) => {
        const opened = openSessionAbility({
          homeRoot: config.homeRoot,
          sessionId,
          entry,
          skillContents,
          harnessName,
          memoryDiscipline,
          log: this.log,
        });
        this.#sessionAbilities.set(`${key}\u0000${sessionId}`, opened);
        this.log.log(`[agent-runner] ${key}: session ${sessionId} ability ${opened.reused ? "reused" : "materialized"} digest=${opened.digest.slice(0, 12)} cwd=${opened.workspace}`);
        return opened.workspace;
      }
      : null;
    const spawnSpec = {
      ...(sessionCwdProvider ? { sessionCwdProvider } : {}),
      // cwd = the materialized workspace: the harness's project root — the
      // persona file and native skills live there and the SDK's project
      // settings load from it. A declared data workspace no longer MOVES the
      // cwd (the dsh sandbox rule does not apply); AGENT_DATA_DIR points the
      // tools at the writable volume instead.
      cwd: spec.workspace,
      env: workspaceChildEnv(spec, scrubbedChildEnv(process.env)),
      provider: config.provider,
      model: typeof descriptor.effective_model === "string" && descriptor.effective_model ? descriptor.effective_model : config.model,
      version: descriptor.packVersion ?? null,
      acpMcpServers: mcpServers,
      ...(acpCredentialEnvValue ? { acpCredentialEnv: acpCredentialEnvValue } : {}),
      ...(memoryPreface.text ? { memoryPrefacePrefix: memoryPreface.text } : {}),
      memoryPreface: { source: memoryPreface.source, entries: memoryPreface.entries, chars: memoryPreface.chars },
    };
    let child = null;
    const onExit = () => {
      if (child) this.#dropChild(key, child);
    };
    const adapter = this.harnessRegistry.create(harnessName, {
      key,
      log: this.log,
      onNotify: (payload) => this.notifier.send({ agent: key, boundChannel: notifyChannel, ...payload }),
      // Matters (add-matter-threads D3): facade-gated, same closure contract
      // as the solo spawn site above.
      ...(descriptor.facade
        ? {
            onMatter: async (payload) => {
              const out = await this.matters.handle({
                packId: descriptor.packId,
                agentId: descriptor.agentId,
                agent: key,
                agentPath: descriptor.agent_path ?? null,
                op: payload?.op,
                args: payload?.args,
                session: this.activeSessions.get(key) ?? null,
                scope: this.activeSessions.get(`${key}\u0000scope`) ?? null,
              });
              if (out?.ok && payload?.op === "open" && typeof out.id === "string") {
                this.notifier
                  .send({
                    agent: key,
                    boundChannel: notifyChannel,
                    event: "matter_opened",
                    text: `新事项 ${out.id}: ${String(payload?.args?.summary ?? "").slice(0, 120)}`,
                  })
                  .catch(() => {});
              }
              return out;
            },
          }
        : {}),
      // Connector mediation (add-served-agent-connector-access D2): facade-gated,
      // same closure contract as the solo spawn site above.
      ...(descriptor.facade
        ? {
            onConnectorCall: async (payload) =>
              this.connectorActions.handle({
                packId: descriptor.packId,
                agentId: descriptor.agentId,
                agent: key,
                agentPath: descriptor.agent_path ?? null,
                bindings: descriptor.connector_bindings ?? [],
                op: payload?.op,
                args: payload?.args,
                scope: this.activeSessions.get(`${key}\u0000scope`) ?? null,
              }),
          }
        : {}),
      onExit,
      turnTimeoutMs: turnBudgetMs,
      budgetLabel,
      spawnSpec,
      permissionPolicy: policy,
      policyContext: policyCtx,
    });
    child = new AgentChild({ key, spawnSpec, turnTimeoutMs: turnBudgetMs, budgetLabel, log: this.log, adapter, ...this.#childIsolationOptions(key, entry, () => child) });
    this.children.set(key, child);
    this.log.log(`[agent-runner] cold-starting ${key} (v${child.version ?? "?"}, harness=${harnessName}, ${mcpServers.length} MCP, ${(descriptor.skills ?? []).length} skills, layout=${spec.layout ?? "bare"})`);
    try {
      await child.start();
    } catch (e) {
      // The dsh path's half-built-child rule, verbatim: a failed cold-start
      // must not leave a dead child in the map for later turns to reuse.
      this.#dropChild(key, child);
      throw e;
    }
    this.onSpawnHook?.(key, entry);
    return child;
  }

  // (reapIdle removed — residency is the default since add-agent-residency;
  // the warm-zone budget's enforceBudget() is the only demotion path.)

  // ── Pod spawn (add-dsh-pod-adapter) ─────────────────────────────────────────
  // Fetch helpers shared by solo and pod composition — same routes, same
  // credential discipline; callers own the failure policy (solo: billing
  // degrades with a warning, secrets refuse; pods mirror both).
  async #fetchBillingKeyValue(keyRef) {
    const r = await fetch(`${this.config.packsBaseUrl}/api/packs/internal/llm-key/${encodeURIComponent(keyRef)}`, {
      headers: { Authorization: `Bearer ${this.config.registryToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    const doc = await r.json().catch(() => ({}));
    if (!r.ok || !doc?.keyValue) throw new Error(doc?.error || `HTTP ${r.status}`);
    return doc.keyValue;
  }

  async #fetchSecretValue(ref) {
    const r = await fetch(`${this.config.packsBaseUrl}/api/packs/internal/secret/${encodeURIComponent(ref)}`, {
      headers: { Authorization: `Bearer ${this.config.registryToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    const doc = await r.json().catch(() => ({}));
    if (!r.ok || typeof doc?.secretValue !== "string" || doc.secretValue.length === 0) {
      throw new Error(doc?.error || `HTTP ${r.status}`);
    }
    return doc.secretValue;
  }

  /**
   * Rows for the runner fleet bridge (add-fleet-bridge-endpoint-for-agent-runner
   * 2.1, owner per agent by 4.4). Present only when the pod-local satellite host
   * proved itself at boot (`fleetBridge.origin`), so a dead endpoint never
   * becomes a silently missing tool.
   *
   * Turn identity is still NOT in these rows: it arrives per turn as
   * `turn_token`, because one patch serves every home in the pack. The OWNER is
   * in them, and that is not a contradiction: the owner names whose fleets may
   * be reached at all (the gateway routes the call to that owner's cell, and a
   * cell answers only with its own owner's fleets), while `turn_token` names
   * which post is speaking inside that owner's fleet. Without the owner a call
   * has no destination at all — `fleet_list` carries no turn token to
   * reverse-resolve, so the gateway would have to guess a cell, and guessing is
   * how one owner's report lands in another owner's ledger.
   *
   * @param {string} owner  deployer email, lowercased; "" = unknown (the door
   *   then answers 400 rather than defaulting to a cell)
   */
  #fleetBridgeRows(owner = "", allowedTools = undefined) {
    if (!this.fleetBridge?.origin) return [];
    return fleetBridgeMcpRows(this.fleetBridge.origin, {
      token: this.fleetBridge.token ?? "",
      // The gateway mount, NOT `origin`: the child appends `/fleets/…` to it
      // (see fleet-bridge-rows.js — an origin-shaped base answers 404 "unknown
      // satellite endpoint" from the satellite host itself).
      bridgeBase: this.fleetBridge.base ?? "",
      hostToken: this.fleetBridge.hostToken ?? "",
      owner,
      // Per-role face (scope-fleet-bridge-by-role 1.1/2.1): undefined keeps the
      // legacy all-server rows byte-identical; a face drops servers whose tools
      // this member may not reach.
      allowedTools,
    });
  }

  /** ACP's http-shaped fleet rows — same endpoint, same credentials and same
   *  owner as #fleetBridgeRows, only the wire shape differs (headers array vs
   *  record). Empty when no bridge has proved itself at boot. */
  #fleetBridgeAcpRows(owner = "", identity = null, allowedTools = undefined) {
    if (!this.fleetBridge?.origin) {
      recordBridgeTrim(null);
      return [];
    }
    const rows = fleetBridgeAcpRows(this.fleetBridge.origin, {
      token: this.fleetBridge.token ?? "",
      bridgeBase: this.fleetBridge.base ?? "",
      hostToken: this.fleetBridge.hostToken ?? "",
      owner,
      identity,
      allowedTools,
    });
    // Trim is a fact, not a silent absence (task 2.2): the read face
    // (fleetBridgeLastStatus) must be able to say what was cut and why.
    const trimmed = fleetBridgeTrimmedServers(allowedTools);
    recordBridgeTrim(trimmed.length ? { trimmed, reason: "not_in_face" } : null);
    return rows;
  }

  /** The bridge owner for a spawn: same source as the input-request mount —
   *  the deployer's email stamped at deploy time, with the deployment-level env
   *  as the old-attitude fallback. Two lanes, one owner; a second derivation
   *  would eventually disagree with the first. */
  #fleetOwnerOf(descriptor) {
    return inputRequestOwnerOf(descriptor, this.config) ?? "";
  }

  /** The bridge owner for a SHARED pack patch: a row set is one patch for every
   *  member, so it may only name an owner all members agree on. Mixed owners get
   *  "" — the door then refuses with `x-fleet-owner is required` instead of
   *  silently answering with whoever came first. That refusal is the point: a
   *  borrowed name would sign one member's report as another's. */
  #podFleetOwner(members) {
    const owners = new Set();
    for (const [, entry] of members ?? []) {
      const owner = this.#fleetOwnerOf(entry?.metadata);
      if (owner) owners.add(owner);
    }
    if (owners.size > 1) {
      this.log.warn(
        `[agent-runner] pack shares members from ${owners.size} owners (${[...owners].join(", ")}) — fleet bridge rows carry no owner; fleet tools will refuse until the pack is split`,
      );
      return "";
    }
    return owners.size === 1 ? [...owners][0] : "";
  }

  /** Bridge rows WIN over a descriptor-declared row of the same name: that row
   *  points at the MCP gateway, which serves no fleet face (the 405 the proposal
   *  measured), so keeping it would leave one live row and one dead one under
   *  the same name.
   *
   *  Public face (fix-serving-public-facing D4): a customer-facing deployment
   *  gets NO fleet bridge. The bridge's authority is the DEPLOYER's fleet — for
   *  a pack deployed by a customer that is their own team (fine), but the two
   *  servers it mounts are also how an agent dispatches, reads rulings, and
   *  rewrites a fleet's staffing. A customer advisor has no business calling
   *  either, and leaving it on made the `publicFacing` MCP narrowing in
   *  compose.js cosmetic: that filter only sees `descriptor.mcpServers`, while
   *  these rows are appended HERE, after every descriptor-derived list. */
  /** The union of the members' effective faces for a SHARED pack patch. One
   *  patch serves N homes, so a row cannot be per-member: keeping the union
   *  never removes a capability a member is allowed to have (the per-preset
   *  tool filter is what enforces each member's exact face inside the pod).
   *  undefined when no member has an opinion → the legacy all-server rows. */
  #podFleetAllowedTools(members) {
    const sets = [];
    for (const [, entry] of members ?? []) {
      const face = effectiveFleetAllowedTools(entry?.metadata);
      if (face !== undefined) sets.push(face);
    }
    if (!sets.length) return undefined;
    return [...new Set(sets.flat())];
  }

  /** Bridge rows WIN over a descriptor-declared row of the same name: that row
   *  points at the MCP gateway, which serves no fleet face (the 405 the proposal
   *  measured), so keeping it would leave one live row and one dead one under
   *  the same name.
   *
   *  Public face (fix-serving-public-facing D4): a customer-facing deployment
   *  gets NO fleet bridge. The bridge's authority is the DEPLOYER's fleet — for
   *  a pack deployed by a customer that is their own team (fine), but the two
   *  servers it mounts are also how an agent dispatches, reads rulings, and
   *  rewrites a fleet's staffing. A customer advisor has no business calling
   *  either, and leaving it on made the `publicFacing` MCP narrowing in
   *  compose.js cosmetic: that filter only sees `descriptor.mcpServers`, while
   *  these rows are appended HERE, after every descriptor-derived list.
   *
   *  Order (scope-fleet-bridge-by-role 2.1): public-facing exclusion runs FIRST,
   *  then the per-role trim. Reversing them would let a public agent's face
   *  decide anything at all — the exclusion is unconditional.
   */
  #withFleetBridge(rows, owner = "", { publicFacing = false, allowedTools = undefined } = {}) {
    if (publicFacing) {
      recordBridgeTrim(null);
      return rows;
    }
    // No proved bridge → the pre-change shape verbatim: descriptor-declared
    // rows (if any) stay, no trim fact exists.
    if (!this.fleetBridge?.origin) {
      recordBridgeTrim(null);
      return rows;
    }
    const bridgeRows = this.#fleetBridgeRows(owner, allowedTools);
    const trimmed = fleetBridgeTrimmedServers(allowedTools);
    recordBridgeTrim(trimmed.length ? { trimmed, reason: "not_in_face" } : null);
    // Every bridge-owned name is filtered out, not only the kept ones: a
    // trimmed server must leave no descriptor-declared row behind either (that
    // row would point at the gateway and 405, but "no row" is the honest shape).
    const owned = new Set(FLEET_BRIDGE_SERVERS);
    return [...rows.filter((row) => !owned.has(row.config?.serverName)), ...bridgeRows];
  }

  async #spawnPod(route) {
    const { config } = this;
    const members = this.#groupMembersOf(route) ?? route.members;
    const memberSpecs = [];
    const mcpRows = new Map(); // name → loader row (union across members)
    const secretValues = new Map(); // name → value (same-name-same-ref by eligibility)
    let billingKeyValue = null;
    let billingRef = null;
    const faces = new Map(); // agentKey → per-member turn face
    let maxBudgetMs = config.turnTimeoutMs;
    for (const [key, entry] of members) {
      const descriptor = entry.metadata;
      const skillContents = {};
      for (const p of descriptor.skills ?? []) {
        skillContents[p] = await this.registryClient.fetchSkillContent(p);
      }
      for (const name of descriptor.mcpServers ?? []) {
        if (!mcpRows.has(name)) {
          mcpRows.set(name, mcpEntry(name, { url: this.registryClient.mcpUrlFor(name), token: config.mcpToken }));
        }
      }
      if (billingRef == null && descriptor.billing_key_ref != null) billingRef = descriptor.billing_key_ref;
      if (Object.keys(descriptor.secret_refs ?? {}).length > 0 && !config.packsBaseUrl) {
        throw new Error(`deployment secrets declared but the pack gateway URL is not configured (AGENT_RUNNER_PACKS_URL) — refusing to compose pod ${route.childKey}`);
      }
      for (const [name, ref] of Object.entries(descriptor.secret_refs ?? {})) {
        if (!secretValues.has(name)) {
          try {
            secretValues.set(name, await this.#fetchSecretValue(ref));
          } catch (e) {
            throw new Error(`deployment secret '${name}' (ref ${maskSecretRef(ref)}) could not be fetched — refusing to compose pod ${route.childKey}: ${e.message}`);
          }
        }
      }
      const budgetMinutes = Number(descriptor.effective_budget_minutes);
      const hasBudget = Number.isFinite(budgetMinutes) && budgetMinutes > 0;
      const turnBudgetMs = hasBudget ? budgetMinutes * 60_000 : config.turnTimeoutMs;
      maxBudgetMs = Math.max(maxBudgetMs, turnBudgetMs);
      faces.set(key, {
        presetId: null, // filled from the materialized roster below
        provider: config.provider,
        model: typeof descriptor.effective_model === "string" && descriptor.effective_model
          ? descriptor.effective_model
          : config.model,
        turnTimeoutMs: turnBudgetMs,
        budgetLabel: hasBudget ? `${budgetMinutes}m` : `${Math.max(1, Math.ceil(config.turnTimeoutMs / 60_000))}m`,
      });
      memberSpecs.push({ entry, skillContents, secrets: null, billingKeyValue: null });
    }
    // One shared billing key (eligibility guaranteed a single distinct ref):
    // fetch once, pin once — a fetch failure degrades to the runner-level key
    // with a warning, exactly the solo contract.
    if (billingRef != null && config.packsBaseUrl) {
      try {
        billingKeyValue = await this.#fetchBillingKeyValue(billingRef);
      } catch (e) {
        this.log.warn(`[agent-runner] billing key fetch failed for pod ${route.childKey} — falling back to the runner-level key: ${e.message}`);
      }
    }
    if (billingKeyValue != null) memberSpecs[0].billingKeyValue = billingKeyValue;
    // materializePackHome takes merged secrets as ONE set on the first spec.
    if (secretValues.size) memberSpecs[0].secrets = Object.fromEntries(secretValues);

    // Pod memory mount (add-memory-scopes-and-cluster-sharing): one pod token
    // (d/<packId>) rides the SHARED MCP patch next to the registry rows;
    // member personas get the discipline text alongside, member observations
    // stay attributed to their own agent scopes. Mint failure degrades open —
    // no mount row, no discipline (P0 D5 rule).
    let podMemoryToken = null;
    // Public face (fix-serving-public-facing D4): a pod whose members ALL
    // declare the public face gets neither the owner's memory nor the fleet
    // bridge — same rule as the solo path above.
    const podPublicFacing = memberSpecs.length > 0
      && memberSpecs.every((s) => s.entry.metadata?.public_facing === true);
    if (this.memory && !podPublicFacing) podMemoryToken = await this.#podMemoryMountToken(route.packId, route.childKey);
    const spec = await materializePackHome({
      homeRoot: config.homeRoot,
      packId: route.packId,
      memberSpecs,
      mcpServers: this.#withFleetBridge(
        podMemoryToken
          ? [...mcpRows.values(), dshMemoryMount(`${config.memoryUrl}/mcp`, podMemoryToken)]
          : [...mcpRows.values()],
        // One patch, N homes: only an owner every member agrees on can be named
        // here (see #podFleetOwner). Mixed packs get "" and the door refuses.
        this.#podFleetOwner(members),
        // Role face (scope-fleet-bridge-by-role 2.1): a shared patch can only
        // carry the UNION of the members' faces — never remove a row one
        // member may use. Per-member exact faces stay the job of the pod
        // tool-filter (byPreset), which composition already writes.
        { publicFacing: podPublicFacing, allowedTools: this.#podFleetAllowedTools(members) },
      ),
      memoryDiscipline: podMemoryToken ? MEMORY_DISCIPLINE : null,
      seedHome: config.seedHome,
    });
    for (const [key, face] of faces) face.presetId = spec.presetIds.get(key) ?? null;
    // Billing-gate pin record per member (D3): one shared key, N member
    // records — each member's park state is its own. Recorded AFTER the pod
    // home exists, so the probe can judge the credential the members actually
    // bill with (all members share this one home).
    for (const memberKey of members.keys()) await this.#recordBillingPin(memberKey, billingKeyValue, spec.home);
    // The notify binding (eligibility: one shared channel or none) — the
    // audit identity is the pod (bot_notify carries no session identity on
    // this wire, so member attribution is structurally unavailable).
    const notifyChannel = [...members.values()]
      .map((e) => e.metadata?.notify_channel)
      .find((c) => typeof c === "string" && c) ?? null;
    const version = members.values().next().value?.metadata?.packVersion ?? null;
    const child = new AgentChild({
      key: route.childKey,
      version,
      turnTimeoutMs: config.turnTimeoutMs,
      budgetLabel: `${Math.max(1, Math.ceil(config.turnTimeoutMs / 60_000))}m`,
      costFloorMb: config.podCostMb,
      podMembers: faces,
      clientFactory: this.clientFactory({
        home: spec.home,
        patchPaths: spec.patchPaths,
        // The shared writable root: any member's data-workspace declaration
        // turns the pack volume on (one pod = one cwd/env).
        cwd: spec.dataDir ?? config.cwd,
        env: workspaceChildEnv(spec, scrubbedChildEnv(process.env)),
        provider: config.provider,
        model: config.model,
        presetId: null,
        version,
        turnBudgetMs: maxBudgetMs,
      }),
      log: this.log,
      notifyHandler: (payload) => this.notifier.send({ agent: route.childKey, boundChannel: notifyChannel, ...payload }),
      onExit: () => {
        this.#dropChild(route.childKey, child);
      },
      spawnSpec: {
        profile: config.dshProfile,
        patchPaths: spec.patchPaths,
        cwd: spec.dataDir ?? config.cwd,
        env: workspaceChildEnv(spec, scrubbedChildEnv(process.env)),
        provider: config.provider,
        // Process-level defaults are a fallback only — every member session
        // parks its own preset and model before its first prompt (child.js).
        model: config.model,
        presetId: null,
        version,
      },
      ...this.#childIsolationOptions(route.childKey, route.childKey, () => child),
    });
    this.children.set(route.childKey, child);
    this.log.log(`[agent-runner] cold-starting pod ${route.childKey} (${members.size} members, ${mcpRows.size} MCP)`);
    try {
      await child.start();
    } catch (e) {
      this.#dropChild(route.childKey, child);
      throw e;
    }
    // Runtime-capabilities gate (design D2): pod serving requires the bridge
    // live methods — parked persona/model selection and native cancel. An
    // older runtime missing any method must not wedge a pack: stop the pod
    // and hand the pack back to solo children (sticky until the composition
    // identity changes).
    try {
      const caps = await child.request("platform/capabilities", {});
      const methods = Array.isArray(caps?.methods) ? caps.methods : [];
      for (const required of ["preset/set", "model/set", "session/cancel"]) {
        if (!methods.includes(required)) throw new Error(`runtime does not report '${required}'`);
      }
    } catch (e) {
      this.#releaseSharedClaim(child);
      await child.stop().catch(() => {});
      this.#dropChild(route.childKey, child);
      throw Object.assign(
        new Error(`pod capabilities probe failed (${e?.message || e})`),
        { code: "POD_CAPABILITIES_MISSING" },
      );
    }
    // Residency hooks fire per member, exactly like a solo re-warm — the
    // rollover's deferred day roll rides a member's re-warm whichever child
    // hosts it.
    for (const [key, entry] of members) {
      this.onSpawnHook?.(key, entry);
    }
    // Shared workspace (openspec: shared-agent-workspace): the pod writes to a
    // common root; claim it on the pod's behalf and keep it warm. Release rides
    // every stop path via #releaseSharedClaim(child). Same sharedClaimPlan rule
    // as the solo path above (claim / refuse-without-tenant / off).
    if (spec.sharedWorkspace) {
      await this.#acquireSharedClaim(route.childKey, child, spec.sharedWorkspace);
    }
    return child;
  }

  // Release a member's shared-workspace claim (idempotent; safe on any stop path).
  // Restored from 7554d3e8f: the 50-lane mechanical merge kept 4 call sites but
  // dropped the declaration, making the whole module a SyntaxError.
  #releaseSharedClaim(child) {
    const s = child?.sharedClaim;
    if (!s || !s.ok) return;
    if (s.timer) clearInterval(s.timer);
    s.ok = false;
    releaseUnit({ tenant: s.tenant, unit: s.unit, holder: s.holder }).catch(() => {});
  }

  async stopAll() {
    if (this.executionLeaseReclaimTimer) {
      clearInterval(this.executionLeaseReclaimTimer);
      this.executionLeaseReclaimTimer = null;
    }
    for (const timer of this.#slotWaiters ?? []) clearInterval(timer);
    for (const timer of this.#podLaneWaiters ?? []) clearInterval(timer);
    // Refuse queued tenants loudly before releasing slots — a stopping runner
    // must not admit a waiter into a child map it is about to clear.
    this.tenantQueue.close();
    await Promise.allSettled([...this.children.values()].map((c) => { this.#releaseSharedClaim(c); return c.drainAndStop(2000); }));
    for (const childKey of [...this.children.keys()]) this.#dropChild(childKey);
    for (const key of [...this.#listeners.keys()]) this.#stopListener(key);
    // 会话沙箱面：本进程停了，它名下的会话沙箱也要按纪律交回（warm 能回收就回收）。
    await this.config.sessionPlane?.bridge?.releaseAll?.("manager-stop").catch?.(() => {});
  }
}

// Module-scope alias so tests (and other modules) can import the pure predicate
// without constructing a ChildManager.
export const isBillingRejectionShape = ChildManager.isBillingRejectionShape;

// The `error_kind` a failed turn can name at emit time (classify-out-of-band
// billing-rejection 3.x). Pure and exported so all five branches are
// table-testable; the confirmed-rejection verdict is deliberately absent —
// it arrives later, on the park event. `undefined` means "no form applies", and
// the emitter omits the field rather than sending null.
// Model attribution for a recorded turn (record-model-on-turn-records): a
// non-empty adapter-reported model wins; when the adapter reports an empty
// model (e.g. ACP model selection unavailable and fell back to the agent
// default), attribute the runner-resolved model instead of writing `null`.
// `resolved` is the entry's effective_model ?? deployment default.
export function attributedModel(out, resolved) {
  const reported = typeof out?.model === "string" ? out.model : out?.model?.model;
  return typeof reported === "string" && reported.trim() ? reported : resolved;
}

export function turnErrorKind(e, { budgetKilled = false } = {}) {
  if (e?.code === "UNSUPPORTED_HARNESS") return "harness_unsupported";
  if (e?.code === -32004) return "cold_start";
  if (budgetKilled) return "timeout";
  if (e?.code === -32002) return "child_exit";
  if (e?.code === -32003) return "llm_failed";
  if (isBillingRejectionShape(e)) return "billing_unconfirmed";
  return undefined;
}
