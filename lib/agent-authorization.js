// ── Agent authorization policy (openspec: add-personal-staff-fleet 3b.2/3c.1)
//
// Authorization around agents is a POLICY, not a constant. Two decisions that
// used to be hard-coded are now configurable, resolved through the deployment's
// usual chain (deployment_config key → env → default):
//
//   auditorMayReadDeputyQueue  — may an auditor READ the fleet's deputy decision
//                                queue? It was allowed by the tool-face whitelist
//                                but refused at runtime by `deputyGuard` (403),
//                                so the two口径 disagreed. Default TRUE: reading
//                                a queue is not acting on it, and an auditor that
//                                can see what is pending does better review.
//                                Reading never implies resolving — `decision_resolve`
//                                keeps its own guard, unconditionally.
//
//   delegateMode              — "async" (default) or "sync". `delegate_task` used
//                                to block the initiator's turn on a receipt that
//                                could never arrive: the cell has ONE serial slot
//                                (task-engine.js:917) and both the initiator and
//                                the delegated manual round need it. "async"
//                                returns as soon as the round is queued; "sync"
//                                keeps the old blocking contract for deployments
//                                that want it.
//
// Dataclass: both values are read at call time (not cached), so flipping them
// takes effect on the next round without a restart.

const KEYS = {
  auditorMayReadDeputyQueue: "agent.policy.auditor_may_read_deputy_queue",
  delegateMode: "agent.policy.delegate_mode",
};

function readConfig(db, key) {
  // `deployment_config` lives on the CELL database. Callers may pass either
  // handle (the fleet DB does not expose it), so an absent reader simply means
  // "nothing stored" and resolution falls through to the env seed.
  try {
    const reader = db?.getDeploymentConfig;
    if (typeof reader !== "function") return null;
    return reader.call(db, key) ?? null;
  } catch {
    return null;
  }
}

const envOf = (name) => {
  const v = process.env[name];
  return v === undefined || v === null || String(v).trim() === "" ? null : String(v).trim();
};

/** True unless explicitly turned off. Reading a queue is not acting on it. */
export function auditorMayReadDeputyQueue(db = null) {
  const raw = readConfig(db, KEYS.auditorMayReadDeputyQueue) ?? envOf("AGENT_AUDITOR_READ_DEPUTY_QUEUE");
  if (raw === null) return true;
  return !["0", "false", "off", "no"].includes(String(raw).toLowerCase());
}

/**
 * "async" | "sync". Anything unrecognised falls back to "async" — the safe
 * direction, because "sync" is the shape that deadlocks on a single slot.
 */
export function delegateMode(db = null) {
  const raw = readConfig(db, KEYS.delegateMode) ?? envOf("AGENT_DELEGATE_MODE");
  const v = raw === null ? "" : String(raw).toLowerCase();
  return v === "sync" ? "sync" : "async";
}

/** Read-only view for the status surface, so an operator can see the policy. */
export function authorizationPolicy(db = null) {
  return {
    auditorMayReadDeputyQueue: auditorMayReadDeputyQueue(db),
    delegateMode: delegateMode(db),
  };
}

export const AUTHORIZATION_POLICY_KEYS = KEYS;
