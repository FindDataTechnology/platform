// ── Facet cross-node dispatch of tide cards (us-mm-facet-dispatch) ───────────
//
// One operator selects a target node in facet and dispatches a tide card
// (kind=implement by default) to it:
//
//   · the node comes from the SHARED work node registry (`facet work nodes`:
//     work_nodes rows with derived online/stale status, capabilities, projects
//     and the advertised harness);
//   · the card lives in the SHARED tide ledger (`task_ledger` states are the
//     only place "offered" / "claimed by node" mean something);
//   · an eligible dispatch assigns the card to the target node and leaves it
//     offered — the node-side worker (`runTideNodeTick` / `createTideNodeWorker`)
//     claims it as that node id, starts a lane in its own worktree, and commits
//     the delivery there;
//   · an offline/missing node or one lacking the card's declared harness keeps
//     the card offered and records `node_unavailable` / `capability_missing` on
//     the task. It NEVER falls back to the local (facet host) machine.
//
// The ledger functions come through packages/facet-runtime (the same shared
// face the rest of facet uses); the node registry comes from the facet work
// kernel's work-store, so there is exactly ONE node identity and ONE task
// ledger — no second scheduler or ledger.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express, { Router } from "express";
import {
  assignTask,
  dispatchTask,
  getActiveTaskClaim,
  getTask,
  listOfferedTasksForAgent,
  listTaskEvents,
  offerTask,
  readTideTaskCard,
  reclaimNodeLeases,
  recordTaskEvent,
} from "../packages/facet-runtime/src/index.js";
import { registerTideCard } from "../server/tide-pack.js";
import { createWorkEngine } from "../packages/facet-kernel/src/work.js";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";

export const TIDE_DISPATCH_NODES_ROUTE = "/api/facet/tide-dispatch/nodes";
export const TIDE_DISPATCH_CARDS_ROUTE = "/api/facet/tide-dispatch/cards";
export const TIDE_DISPATCH_RECLAIM_ROUTE = "/api/facet/tide-dispatch/reclaim";

const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
const uniq = (arr) => [...new Set(arr)];

/** Bare card from either a tide card envelope or a task_ledger row. */
function cardOf(taskOrCard) {
  if (!taskOrCard || typeof taskOrCard !== "object") return {};
  if (taskOrCard.card && typeof taskOrCard.card === "object") return taskOrCard.card;
  return taskOrCard;
}

/**
 * What a card declares it needs from an execution node. Pure.
 *
 * Harness declarations come from the canonical tide field
 * (`source.tide.harness`), the run-card input (`input.harness`), the requires
 * block, and an explicit `allowed_harnesses` allow-list. Capabilities are the
 * union of `source.tide.capabilities` and `requires.capabilities`.
 */
export function cardDispatchRequirements(taskOrCard) {
  const card = cardOf(taskOrCard);
  const tide = card?.source?.tide && typeof card.source.tide === "object" ? card.source.tide : {};
  const harnesses = [];
  for (const v of [tide.harness, card?.input?.harness, card?.requires?.harness]) {
    const h = str(v);
    if (h) harnesses.push(h);
  }
  for (const list of [card?.requires?.harnesses, card?.allowed_harnesses]) {
    if (!Array.isArray(list)) continue;
    for (const v of list) {
      const h = str(v);
      if (h) harnesses.push(h);
    }
  }
  const capabilities = [];
  for (const list of [tide.capabilities, card?.requires?.capabilities]) {
    if (!Array.isArray(list)) continue;
    for (const v of list) {
      const c = str(v);
      if (c) capabilities.push(c);
    }
  }
  const uniqueHarnesses = uniq(harnesses);
  return { harness: uniqueHarnesses[0] ?? null, harnesses: uniqueHarnesses, capabilities: uniq(capabilities) };
}

/**
 * Pure verdict: can this node take this card? Returns `{ok:true}` or a named
 * refusal (`node_unavailable` / `capability_missing`) with detail — never a
 * silent fallback to another machine.
 */
export function checkNodeForCard({ node = null, nodeId = null, card = null, requirements = null } = {}) {
  const id = str(nodeId) ?? str(node?.nodeId) ?? str(node?.node) ?? "target";
  if (!node) {
    return {
      ok: false,
      code: "node_unavailable",
      reason: "node_not_registered",
      error: `node '${id}' is not in the node registry`,
      detail: { nodeId: id, reason: "node_not_registered", nodeStatus: "missing" },
    };
  }
  const status = str(node.status) ?? "unknown";
  if (status !== "online") {
    return {
      ok: false,
      code: "node_unavailable",
      reason: "node_offline",
      error: `node '${id}' is ${status}, not online`,
      detail: { nodeId: id, reason: "node_offline", nodeStatus: status, heartbeatAt: node.heartbeatAt ?? null },
    };
  }
  const req = requirements ?? cardDispatchRequirements(card);
  const nodeHarness = str(node.harness);
  const nodeCaps = Array.isArray(node.capabilities) ? node.capabilities.map((c) => str(c)).filter(Boolean) : [];
  const supportsHarness = (h) => nodeHarness === h || nodeCaps.includes(h);
  const missingHarnesses = req.harnesses.filter((h) => !supportsHarness(h));
  const missingCapabilities = req.capabilities.filter((c) => !nodeCaps.includes(c) && nodeHarness !== c);
  if (missingHarnesses.length > 0 || missingCapabilities.length > 0) {
    const need = [
      ...(missingHarnesses.length ? [`harness ${missingHarnesses.join("|")}`] : []),
      ...(missingCapabilities.length ? [`capability ${missingCapabilities.join("|")}`] : []),
    ].join(", ");
    return {
      ok: false,
      code: "capability_missing",
      reason: "capability_missing",
      error: `node '${id}' lacks ${need}`,
      detail: {
        nodeId: id,
        reason: "capability_missing",
        missingHarnesses,
        missingCapabilities,
        nodeHarness,
        nodeCapabilities: nodeCaps,
        requiredHarness: req.harness,
        requiredCapabilities: req.capabilities,
      },
    };
  }
  return { ok: true };
}

function summarizeNode(node) {
  return {
    node: node.nodeId,
    nodeId: node.nodeId,
    status: node.status ?? "unknown",
    online: node.status === "online",
    harness: node.harness ?? null,
    capabilities: Array.isArray(node.capabilities) ? [...node.capabilities] : [],
    projects: Array.isArray(node.projects) ? [...node.projects] : [],
    hostname: node.hostname ?? null,
    heartbeatAt: node.heartbeatAt ?? null,
  };
}

/**
 * Read the shared node registry from the facet work store (the same store
 * `facet work nodes` and `facet work up --node` use). Opens/closes per read so
 * a long-lived facet host never holds a second connection pool.
 */
export function readWorkNodes({ env = process.env, now = Date.now() } = {}) {
  const root = str(env?.FACET_ROOT) ?? path.join(os.homedir(), ".facet");
  const storeUrl = str(env?.FACET_WORK_STORE_URL);
  const explicitRoot = Boolean(str(env?.FACET_ROOT));
  const backend = str(env?.FACET_WORK_STORE_BACKEND)
    ? (storeUrl ? "postgres" : explicitRoot ? str(env.FACET_WORK_STORE_BACKEND) : "auto")
    : storeUrl ? "postgres" : "auto";
  const space = str(env?.FACET_WORK_SPACE) ?? "default";
  const store = createWorkStore({ dir: path.join(root, "work"), backend, url: storeUrl });
  try {
    const engine = createWorkEngine({ store, space });
    return engine.nodes({ now });
  } finally {
    try { store.close(); } catch { /* best-effort */ }
  }
}

/**
 * Node-lease reclaimer (us-mm-lease-reclaim): scan the shared tide ledger for
 * running/leased cards whose holder node's heartbeat lapsed past its lease and
 * take them back to `offered` with a `node_lease_expired` event.
 *
 * The node registry read (heartbeatAt + staleAfterMs → derived online/stale)
 * is the same shared work store `facet work nodes` uses; `listNodes`/`nodes`
 * are the test seams. Online nodes' cards and long-running cards that keep
 * heartbeating / emitting task_events are never touched.
 */
export function reclaimExpiredNodeLeases({
  now = Date.now(),
  leaseMs = null,
  nodes = null,
  listNodes = null,
  env = process.env,
} = {}) {
  const nodeList = typeof listNodes === "function"
    ? listNodes({ now })
    : Array.isArray(nodes)
      ? nodes
      : readWorkNodes({ env, now });
  return reclaimNodeLeases({ now, leaseMs, nodes: nodeList });
}

/**
 * Facet-side dispatch: put one tide card (or existing ledger task) on a named
 * node from the shared registry.
 *
 * Returns `{ok:true,...}` only after the card is offered and assigned to that
 * node. Refusals keep the card offered and append a task event named exactly
 * `node_unavailable` or `capability_missing` — the card is never claimed by
 * the facet host as a fallback.
 */
export async function dispatchTideCardToNode({
  card = null,
  taskId = null,
  nodeId = null,
  waveId = null,
  priority = null,
  nodes = null,
  listNodes = null,
  now = Date.now(),
  env = process.env,
} = {}) {
  const target = str(nodeId) ?? str(card?.source?.tide?.node) ?? null;
  if (!target) {
    return { ok: false, status: 400, code: "INVALID_REQUEST", error: "target node is required" };
  }
  let tid = str(taskId) ?? str(card?.id) ?? null;
  if (!tid) {
    return { ok: false, status: 400, code: "INVALID_REQUEST", error: "taskId or card.id is required" };
  }

  let task = getTask(tid);
  if (!task) {
    if (!card) {
      return { ok: false, status: 404, code: "TASK_NOT_FOUND", taskId: tid, error: `no task '${tid}' in the shared ledger` };
    }
    try {
      // Validate through the same reader registerTideCard uses, so a malformed
      // card refuses before any ledger row exists.
      readTideTaskCard(card);
      registerTideCard(card, {
        waveId: str(waveId) ?? str(card?.source?.tide?.waveId) ?? null,
        priority,
        now,
      });
    } catch (err) {
      const code = String(err?.message ?? err).match(/^([A-Z][A-Z0-9_]+)/)?.[1] ?? "CARD_INVALID";
      return { ok: false, status: 400, code, taskId: tid, error: String(err?.message ?? err) };
    }
    task = getTask(tid);
    if (!task) {
      return { ok: false, status: 400, code: "TASK_REGISTER_FAILED", taskId: tid, error: `task '${tid}' was not created in the shared ledger` };
    }
  }

  if (task.status === "queued" || task.status === "ready") {
    const offered = offerTask(tid, { now, ...(priority != null ? { priority } : {}) });
    if (!offered.ok) {
      return {
        ok: false,
        status: 400,
        code: offered.code ?? "OFFER_FAILED",
        taskId: tid,
        taskStatus: getTask(tid)?.status ?? task.status,
        error: offered.error ?? `task '${tid}' cannot be offered`,
      };
    }
    task = getTask(tid);
  } else if (task.status !== "offered") {
    return {
      ok: false,
      status: 409,
      code: "NOT_OFFERABLE",
      taskId: tid,
      taskStatus: task.status,
      error: `task '${tid}' is ${task.status}, not offered`,
    };
  }

  // Explicit assignment to the target node. This is what keeps a local worker
  // from stealing the card; a later re-dispatch to another node overwrites it.
  const assigned = assignTask(tid, { agent: target, reason: "facet-node-dispatch", now });
  if (!assigned.ok) {
    return {
      ok: false,
      status: 409,
      code: assigned.code ?? "ASSIGN_FAILED",
      taskId: tid,
      taskStatus: getTask(tid)?.status ?? task.status,
      error: assigned.error ?? `task '${tid}' cannot be assigned to '${target}'`,
    };
  }

  const nodeList = typeof listNodes === "function"
    ? listNodes({ now })
    : Array.isArray(nodes)
      ? nodes
      : readWorkNodes({ env, now });
  const node = (nodeList ?? []).find((n) => String(n?.nodeId ?? n?.node ?? "").trim() === target) ?? null;
  const requirements = cardDispatchRequirements(task.card ?? card);
  const verdict = checkNodeForCard({ node, nodeId: target, card: task.card ?? card, requirements });
  if (!verdict.ok) {
    recordTaskEvent(tid, verdict.code, {
      detail: {
        ...verdict.detail,
        requiredHarness: requirements.harness,
        requiredHarnesses: requirements.harnesses,
        requiredCapabilities: requirements.capabilities,
      },
      now,
    });
    return {
      ok: false,
      status: 409,
      code: verdict.code,
      event: verdict.code,
      reason: verdict.reason,
      error: verdict.error,
      taskId: tid,
      node: target,
      taskStatus: getTask(tid)?.status ?? "offered",
      detail: verdict.detail,
    };
  }

  recordTaskEvent(tid, "task.node_dispatched", {
    detail: {
      nodeId: target,
      nodeHarness: str(node?.harness),
      requiredHarness: requirements.harness,
      requiredCapabilities: requirements.capabilities,
    },
    now,
  });
  return {
    ok: true,
    taskId: tid,
    node: target,
    nodeHarness: str(node?.harness),
    requiredHarness: requirements.harness,
    assigned: true,
    status: "offered",
    taskStatus: getTask(tid)?.status ?? "offered",
  };
}

// ── Node-side lane execution ────────────────────────────────────────────────

const safeSegment = (s) => String(s ?? "").trim().replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "x";

export function defaultWorktreeRoot(env = process.env) {
  return str(env?.FACET_TIDE_NODE_WORKTREE_ROOT) ?? path.join(os.homedir(), ".facet", "tide-node-worktrees");
}

/** Node-local worktree path: every node/task pair gets its own tree. */
export function nodeWorktreePath({ worktreeRoot = null, env = process.env, nodeId, taskId } = {}) {
  const root = str(worktreeRoot) ?? defaultWorktreeRoot(env);
  return path.join(path.resolve(root), safeSegment(nodeId), safeSegment(taskId));
}

export function nodeLaneBranch({ nodeId, taskId } = {}) {
  return `tide-node/${safeSegment(nodeId)}/${safeSegment(taskId)}`;
}

/**
 * Ensure the node's lane worktree exists at `worktree`, cut from the card's
 * baseSha on its own branch. Real git operations; failure is named.
 */
export function ensureNodeWorktree({ repo, baseSha, worktree, branch, exec = execFileSync } = {}) {
  if (!str(repo) || !str(baseSha) || !str(worktree) || !str(branch)) {
    throw Object.assign(new Error("ensureNodeWorktree requires repo, baseSha, worktree and branch"), { code: "TIDE_NODE_WORKTREE_ARGS" });
  }
  if (fs.existsSync(worktree)) return { ok: true, worktree, branch, created: false };
  fs.mkdirSync(path.dirname(worktree), { recursive: true });
  try {
    let branchExists = false;
    try {
      exec("git", ["-C", repo, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      branchExists = true;
    } catch {
      branchExists = false;
    }
    if (branchExists) exec("git", ["-C", repo, "worktree", "add", worktree, branch], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    else exec("git", ["-C", repo, "worktree", "add", "-b", branch, worktree, baseSha], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { ok: true, worktree, branch, created: true };
  } catch (err) {
    throw Object.assign(new Error(`git worktree add failed for ${worktree}: ${String(err?.message ?? err).slice(0, 300)}`), {
      code: "TIDE_NODE_WORKTREE_FAILED",
    });
  }
}

/** Changed paths in a worktree (modified/added/untracked), real git read. */
export function worktreeDirtyFiles(cwd, { exec = execFileSync } = {}) {
  const out = String(exec("git", ["-C", cwd, "status", "--porcelain", "--untracked-files=all"], { encoding: "utf8" }) ?? "");
  const files = [];
  for (const line of out.split("\n")) {
    if (!line.trim()) continue;
    let rel = line.slice(3).trim();
    const arrow = rel.indexOf(" -> ");
    if (arrow >= 0) rel = rel.slice(arrow + 4);
    rel = rel.replace(/^"(.*)"$/, "$1");
    if (rel) files.push(rel);
  }
  return uniq(files);
}

/** Pure: pick the dirty whitelisted files this card may commit. */
export function planLaneCommit({ dirty = [], whitelist = [] } = {}) {
  const entries = (Array.isArray(whitelist) ? whitelist : [])
    .map((w) => String(w ?? "").trim().replace(/^\.\//, "").replace(/\/+$/, ""))
    .filter(Boolean);
  const list = Array.isArray(dirty) ? dirty : [];
  if (entries.length === 0) return [];
  return list.filter((file) => entries.some((w) => file === w || file.startsWith(`${w}/`))).sort();
}

/**
 * Commit the card's delivery in the lane worktree (only whitelisted files).
 * Real git; a no-op worktree returns `{committed:false}` rather than a lying
 * success.
 */
export function commitLaneDelivery({ cwd, task = null, nodeId = null, message = null, exec = execFileSync } = {}) {
  if (!str(cwd) || !fs.existsSync(cwd)) return { committed: false, reason: "worktree_missing", files: [] };
  const card = cardOf(task);
  const whitelist = Array.isArray(task?.fileWhitelist)
    ? task.fileWhitelist
    : Array.isArray(card?.source?.tide?.fileWhitelist)
      ? card.source.tide.fileWhitelist
      : [];
  const dirty = worktreeDirtyFiles(cwd, { exec });
  const files = planLaneCommit({ dirty, whitelist });
  if (files.length === 0) return { committed: false, reason: dirty.length ? "outside_whitelist" : "clean", files: [] };
  const taskId = str(task?.taskId) ?? str(card?.id) ?? "task";
  const subject = str(message) ?? `tide-node(${str(nodeId) ?? "node"}): deliver ${taskId}`;
  try {
    exec("git", ["-C", cwd, "add", "--", ...files], { encoding: "utf8" });
    exec("git", ["-C", cwd, "-c", "user.name=tide-node", "-c", "user.email=tide-node@local", "commit", "--no-verify", "-m", subject, "--", ...files], {
      encoding: "utf8",
    });
    const sha = String(exec("git", ["-C", cwd, "rev-parse", "HEAD"], { encoding: "utf8" })).trim();
    return { committed: true, sha, files, subject };
  } catch (err) {
    throw Object.assign(new Error(`delivery commit failed: ${String(err?.message ?? err).slice(0, 300)}`), { code: "TIDE_NODE_COMMIT_FAILED" });
  }
}

/**
 * Node-side tick: claim every offered card assigned to THIS node (subject to
 * the node's declared harness/capabilities), start a lane in the node's own
 * worktree, run the harness turn, commit the whitelisted delivery, and let
 * dispatchTask settle the ledger. Offered cards for other nodes are invisible.
 */
export async function runTideNodeTick({
  nodeId,
  runner = null,
  harness = null,
  capabilities = [],
  worktreeRoot = null,
  env = process.env,
  limit = 4,
  now = Date.now(),
  gateWire,
  gateProbes,
  turnDeadlineMs,
  heartbeatMs,
  reclaim = null,
  listNodes = null,
  dispatchTaskFn = dispatchTask,
} = {}) {
  const id = str(nodeId);
  if (!id) throw Object.assign(new Error("runTideNodeTick requires nodeId"), { code: "TIDE_NODE_ID_REQUIRED" });
  const max = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : 4;
  const nodeHarness = str(harness);
  const nodeCaps = Array.isArray(capabilities) ? capabilities.map((c) => str(c)).filter(Boolean) : [];

  // Reclaim dead nodes' cards before claiming this node's offers: a crashed
  // machine must not leave a wave silently stuck. Opt-in (`reclaim: true` uses
  // the shared work node registry; a function is a test seam) so a bare tick
  // never opens a second registry by accident.
  let reclaimed = null;
  if (reclaim) {
    try {
      reclaimed = typeof reclaim === "function"
        ? await reclaim({ now, listNodes, env })
        : reclaimExpiredNodeLeases({ now, listNodes, env });
    } catch (err) {
      reclaimed = { ok: false, error: String(err?.message ?? err).slice(0, 300) };
    }
  }

  const offers = listOfferedTasksForAgent(id);
  const results = [];
  const skipped = [];
  for (const task of offers) {
    if (results.length >= max) break;
    const nodeView = { nodeId: id, status: "online", harness: nodeHarness, capabilities: nodeCaps };
    const check = checkNodeForCard({ node: nodeView, nodeId: id, card: task.card });
    if (!check.ok) {
      skipped.push({ taskId: task.taskId, code: check.code, reason: check.reason });
      recordTaskEvent(task.taskId, "task.node_lane_skipped", {
        detail: { nodeId: id, code: check.code, reason: check.reason, nodeHarness, nodeCapabilities: nodeCaps },
        now,
      });
      continue;
    }
    if (!runner) {
      skipped.push({ taskId: task.taskId, code: "runner_missing", reason: "runner_missing" });
      recordTaskEvent(task.taskId, "task.node_lane_skipped", {
        detail: { nodeId: id, code: "runner_missing", reason: "runner_missing" },
        now,
      });
      continue;
    }
    const worktree = nodeWorktreePath({ worktreeRoot, env, nodeId: id, taskId: task.taskId });
    const branch = nodeLaneBranch({ nodeId: id, taskId: task.taskId });
    try {
      ensureNodeWorktree({ repo: task.repo, baseSha: task.baseSha, worktree, branch });
    } catch (err) {
      recordTaskEvent(task.taskId, "task.node_worktree_failed", {
        detail: { nodeId: id, worktree, branch, error: String(err?.message ?? err) },
        now,
      });
      results.push({ taskId: task.taskId, ok: false, stage: "worktree", error: String(err?.message ?? err), worktree });
      continue;
    }

    let commit = null;
    const wrapped = {
      name: runner.name ?? "node-runner",
      async runTask(taskArg, ctx = {}) {
        const out = await runner.runTask(taskArg, ctx);
        try {
          // Lease fence (us-mm-lease-reclaim): if the node lost this card's
          // active claim while the turn was running (e.g. reclaimed as
          // `node_lease_expired` or taken by another node), the late work must
          // NOT be committed or recorded as a second delivery.
          const attempt = ctx?.attempt ?? null;
          const held = getActiveTaskClaim(task.taskId);
          const stillHolder = held
            && held.agent === id
            && (attempt === null || Number(held.attempt) === Number(attempt));
          if (!stillHolder) {
            recordTaskEvent(task.taskId, "task.node_delivery_skipped", {
              detail: {
                nodeId: id,
                attempt,
                reason: held ? "not_holder" : "no_active_claim",
                holder: held?.agent ?? null,
                holderAttempt: held?.attempt ?? null,
              },
              now: Date.now(),
            });
            commit = { committed: false, reason: "lease_lost", files: [] };
            return out;
          }
          const next = commitLaneDelivery({
            cwd: ctx?.cwd ?? worktree,
            task: taskArg,
            nodeId: id,
            message: `tide-node(${id}): deliver ${taskArg?.taskId ?? task.taskId}`,
          });
          if (next.committed) {
            commit = commit?.committed
              ? { ...next, files: uniq([...(commit.files ?? []), ...(next.files ?? [])]) }
              : next;
            recordTaskEvent(task.taskId, "task.node_delivery_commit", {
              detail: { nodeId: id, worktree, sha: next.sha, files: next.files, subject: next.subject },
              now: Date.now(),
            });
          } else if (!commit) {
            commit = next;
          }
        } catch (err) {
          recordTaskEvent(task.taskId, "task.node_delivery_commit_failed", {
            detail: { nodeId: id, worktree, error: String(err?.message ?? err) },
            now: Date.now(),
          });
          commit = { committed: false, reason: err?.code ?? "commit_failed", error: String(err?.message ?? err), files: [] };
        }
        return out;
      },
    };

    const dispatchOpts = {
      taskId: task.taskId,
      agent: id,
      runner: wrapped,
      cwd: worktree,
      workbenchRef: worktree,
      workbenchHolder: id,
      now,
    };
    if (gateWire !== undefined) dispatchOpts.gateWire = gateWire;
    if (gateProbes && typeof gateProbes === "object" && Object.keys(gateProbes).length) dispatchOpts.gateProbes = gateProbes;
    if (turnDeadlineMs !== undefined) dispatchOpts.turnDeadlineMs = turnDeadlineMs;
    if (heartbeatMs !== undefined) dispatchOpts.heartbeatMs = heartbeatMs;

    let dispatched;
    try {
      dispatched = await dispatchTaskFn(dispatchOpts);
    } catch (err) {
      dispatched = { ok: false, stage: "dispatch", error: String(err?.message ?? err) };
    }
    const current = getTask(task.taskId);
    const claimed = listTaskEvents(task.taskId, { kinds: ["task.claimed"] })
      .filter((e) => Number(e.attempt) === Number(current?.attempt))
      .pop() ?? null;
    results.push({
      taskId: task.taskId,
      ok: dispatched?.ok === true,
      status: dispatched?.status ?? current?.status ?? null,
      stage: dispatched?.stage ?? null,
      attempt: dispatched?.attempt ?? claimed?.attempt ?? null,
      claimAgent: claimed?.detail?.agent ?? null,
      worktree,
      branch,
      commit,
    });
  }
  return {
    ok: true,
    nodeId: id,
    at: new Date(now).toISOString(),
    claimed: results.length,
    results,
    skipped,
    ...(reclaimed ? { reclaimed } : {}),
  };
}

/**
 * Resident node-side worker: ticks immediately and on an interval. Only active
 * when `start()` is called; tests drive `tick()` deterministically.
 */
export function createTideNodeWorker({
  intervalMs = 30_000,
  setTimer = setInterval,
  clearTimer = clearInterval,
  onTick = null,
  ...opts
} = {}) {
  let timer = null;
  let inflight = null;
  async function tick(now = Date.now()) {
    if (inflight) return inflight;
    inflight = runTideNodeTick({ ...opts, now })
      .then((r) => {
        try { onTick?.(r); } catch { /* observer failure must not kill the worker */ }
        return r;
      })
      .finally(() => { inflight = null; });
    return inflight;
  }
  function start() {
    if (timer) return;
    void tick().catch(() => {});
    timer = setTimer(() => { void tick().catch(() => {}); }, intervalMs);
    timer?.unref?.();
  }
  async function stop() {
    if (timer) {
      clearTimer(timer);
      timer = null;
    }
    if (inflight) {
      try { await inflight; } catch { /* tick already reported */ }
    }
  }
  return { nodeId: str(opts.nodeId), tick, start, stop };
}

// ── Facet HTTP face ─────────────────────────────────────────────────────────

/**
 * Mount the cross-node dispatch routes on the facet host.
 *
 *   GET  /api/facet/tide-dispatch/nodes  — shared node registry summary
 *   POST /api/facet/tide-dispatch/cards  — {node, card?|taskId?, waveId?} dispatch
 *   POST /api/facet/tide-dispatch/reclaim — scan the ledger, reclaim cards whose
 *        holder node heartbeat lapsed past its lease (→ offered +
 *        `node_lease_expired`); optional `{leaseMs}` override.
 *
 * Same identity door as every other facet mount: anonymous → 401. The dispatch
 * only writes the shared ledger; it never starts a local fallback lane.
 */
export function registerTideNodeDispatchRoutes(app, {
  resolveUser,
  listNodes = null,
  dispatchToNode = dispatchTideCardToNode,
  reclaimLeases = reclaimExpiredNodeLeases,
  now = () => Date.now(),
  env = process.env,
} = {}) {
  if (typeof resolveUser !== "function") throw new TypeError("registerTideNodeDispatchRoutes requires resolveUser(req)");
  const router = Router();
  const nodesNow = (ts) => (typeof listNodes === "function" ? listNodes({ now: ts }) : readWorkNodes({ env, now: ts }));

  router.get("/nodes", (req, res) => {
    const user = resolveUser(req);
    if (!user) return res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
    try {
      const ts = now();
      const nodes = (nodesNow(ts) ?? []).map(summarizeNode).sort((a, b) => a.node.localeCompare(b.node));
      res.json({ ok: true, v: 1, at: new Date(ts).toISOString(), nodes });
    } catch (err) {
      res.status(503).json({ ok: false, code: "NODE_REGISTRY_UNAVAILABLE", error: String(err?.message ?? err).slice(0, 300) });
    }
  });

  router.post("/cards", express.json(), (req, res) => {
    const user = resolveUser(req);
    if (!user) return res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const nodeId = str(body.node) ?? str(body.nodeId);
    if (!nodeId) return res.status(400).json({ ok: false, code: "INVALID_REQUEST", error: "body.node is required" });
    const card = body.card && typeof body.card === "object" ? body.card : null;
    const taskId = str(body.taskId);
    if (!card && !taskId) {
      return res.status(400).json({ ok: false, code: "INVALID_REQUEST", error: "body.card or body.taskId is required" });
    }
    Promise.resolve(dispatchToNode({
      card,
      taskId,
      nodeId,
      waveId: str(body.waveId),
      priority: body.priority ?? null,
      listNodes: ({ now: ts } = {}) => nodesNow(ts ?? now()),
      now: now(),
      env,
    }))
      .then((result) => {
        if (result?.ok) return res.status(201).json(result);
        const code = result?.code ?? "DISPATCH_FAILED";
        const httpStatus = Number.isInteger(result?.status)
          ? result.status
          : code === "TASK_NOT_FOUND"
            ? 404
            : code === "node_unavailable" || code === "capability_missing" || code === "NOT_OFFERABLE"
              ? 409
              : 400;
        res.status(httpStatus).json({ ok: false, ...result, code });
      })
      .catch((err) => {
        res.status(503).json({ ok: false, code: err?.code ?? "DISPATCH_FAILED", error: String(err?.message ?? err).slice(0, 300) });
      });
  });

  router.post("/reclaim", express.json(), (req, res) => {
    const user = resolveUser(req);
    if (!user) return res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const leaseOverride = Number(body.leaseMs);
    const leaseMs = Number.isFinite(leaseOverride) && leaseOverride > 0 ? leaseOverride : null;
    const ts = now();
    try {
      const result = reclaimLeases({
        now: ts,
        leaseMs,
        listNodes: ({ now: t } = {}) => nodesNow(t ?? ts),
        env,
      });
      res.json({ ok: true, v: 1, ...result });
    } catch (err) {
      res.status(503).json({ ok: false, code: "NODE_LEASE_RECLAIM_FAILED", error: String(err?.message ?? err).slice(0, 300) });
    }
  });

  app.use("/api/facet/tide-dispatch", router);
  return { mounted: true, routes: [TIDE_DISPATCH_NODES_ROUTE, TIDE_DISPATCH_CARDS_ROUTE, TIDE_DISPATCH_RECLAIM_ROUTE] };
}