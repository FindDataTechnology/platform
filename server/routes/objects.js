// Object read face (openspec: object-lens-foundation).
//
// ONE address — GET /api/objects/:kind/:id — that PROJECTS existing lane read
// paths. No state machine, no writes, no model turn, no token spend. A reader
// only resolves (fleetId, raw, edges); the route applies the same owner scope
// the lane itself uses, then projectSummary() from the shared registry.
// Every edge is independently guarded: one broken edge never collapses the read.

import { Router } from "express";
import { OBJECT_KIND_IDS, projectSummary, assertRegistry } from "../../lib/object-kinds.js";
import { getFleetDatabase } from "./fleets-db.js";
import { getAgentEntry } from "../../catalog.js";
import { getDb, getProjectById, getSessionMeta, getResource } from "../../db.js";
import * as cron from "../../cron.js";
import * as taskEngine from "../../task-engine.js";

assertRegistry();

const unavailable = (kind, id, label, err) => ({
  kind,
  id,
  label,
  status: "unavailable",
  reason: err?.message || String(err || "read failed"),
});

function edge(kind, id, label) {
  return id ? { kind, id, label } : null;
}

function guard(label, fn) {
  try {
    return fn() ?? null;
  } catch (err) {
    return unavailable("unknown", null, label, err);
  }
}

function memberTitle(db, fleetId, memberId) {
  return db.listMembers(fleetId).find((m) => m.id === memberId)?.title ?? memberId ?? null;
}

function runRef(db, runId) {
  if (!runId) return { status: "none", label: "无执行关联" };
  const run = db.getRun(runId);
  if (!run) return { status: "unavailable", label: "关联的执行记录已不可用" };
  return { status: "present", label: `${run.status} · ${run.turns ?? 0} 回合`, run };
}

function runEdges(db, runId) {
  if (!runId) return [];
  return guard("run turns", () =>
    db.listRunTurns(runId).map((t) => edge("turn", t.turnId, `${memberTitle(db, t.fleetId, t.memberId)} · ${t.status}`)),
  ) || [];
}

/** Artifact refs live on the turn claim (the only writer is the turn seam). */
function artifactEdges(ctx, runId, turnId) {
  if (!runId || !turnId || typeof ctx?.turnClaims?.listByRun !== "function") return [];
  return guard("artifact refs", () => {
    const claim = ctx.turnClaims.listByRun(runId).find((c) => c.turn_id === turnId);
    const refs = Array.isArray(claim?.artifact_refs) ? claim.artifact_refs : [];
    return refs.map((ref) => edge("artifact", ref, `产出 ${ref}`));
  }) || [];
}

function decisionEdges(db, ctx, item) {
  const edges = [];
  const ref = runRef(db, item.runId);
  if (ref.status === "present") edges.push(edge("run", item.runId, `产生它的执行 · ${ref.label}`));
  if (item.turnId) edges.push(edge("turn", item.turnId, "提交它的回合"));
  if (item.memberId) edges.push(edge("agent", item.memberId, `来源岗位 ${memberTitle(db, item.fleetId, item.memberId)}`));
  // Downstream: turns that name this decision in their detail, from the SAME
  // run. Read only — no execution and no guess when the run is gone.
  if (ref.status === "present") {
    const following = guard("decision downstream", () =>
      db.listRunTurns(item.runId)
        .filter((t) => t.turnId !== item.turnId && (t.detail?.escalatedDecisionId === item.id || t.parentTurnId === item.turnId))
        .map((t) => edge("turn", t.turnId, "批准后接续的回合")),
    );
    if (Array.isArray(following)) edges.push(...following);
    else edges.push(following);
  }
  edges.push(...artifactEdges(ctx, item.runId, item.turnId));
  return edges.filter(Boolean);
}

function readDecision(db, ctx, id) {
  const item = db.getDecision(id);
  if (!item) return null;
  return {
    fleetId: item.fleetId,
    raw: { ...item, memberTitle: memberTitle(db, item.fleetId, item.memberId) },
    edges: decisionEdges(db, ctx, item),
    runRef: runRef(db, item.runId),
  };
}

function readRun(db, _ctx, id) {
  const run = db.getRun(id);
  if (!run) return null;
  return {
    fleetId: run.fleetId,
    raw: { ...run, memberTitle: memberTitle(db, run.fleetId, run.rootMemberId) },
    edges: runEdges(db, run.runId),
  };
}

function readTurn(db, ctx, id) {
  const turn = db.getTurnEvent(id);
  if (!turn) return null;
  const edges = [];
  const parent = guard("parent turn", () => db.getTurnEvent(turn.parentTurnId));
  if (parent?.kind === "unavailable") edges.push(parent);
  else if (parent) edges.push(edge("turn", parent.turnId, `父回合 · ${parent.edgeKind ?? "chain"}`));
  const downstream = guard("downstream turns", () =>
    (turn.runId ? db.listRunTurns(turn.runId) : [])
      .filter((t) => t.parentTurnId === turn.turnId)
      .map((t) => edge("turn", t.turnId, "接续的回合")),
  );
  if (Array.isArray(downstream)) edges.push(...downstream);
  else edges.push(downstream);
  edges.push(...artifactEdges(ctx, turn.runId, turn.turnId));
  return {
    fleetId: turn.fleetId,
    raw: { ...turn, memberTitle: memberTitle(db, turn.fleetId, turn.memberId) },
    edges: edges.filter(Boolean),
  };
}

function readReport(db, _ctx, id) {
  const report = db.getReport(id);
  if (!report) return null;
  const edges = [];
  const ref = runRef(db, report.runId);
  if (ref.status === "present") {
    edges.push(edge("run", report.runId, `产生它的执行 · ${ref.label}`));
    edges.push(...runEdges(db, report.runId));
  }
  if (report.memberId) edges.push(edge("agent", report.memberId, memberTitle(db, report.fleetId, report.memberId)));
  return {
    fleetId: report.fleetId,
    raw: { ...report, memberTitle: memberTitle(db, report.fleetId, report.memberId) },
    edges: edges.filter(Boolean),
    runRef: ref,
  };
}

function readFleet(db, _ctx, id) {
  const fleet = db.getFleet(id);
  if (!fleet) return null;
  return {
    fleetId: fleet.id,
    raw: { ...fleet, memberCount: db.listMembers(fleet.id).length },
    edges: guard("fleet members", () =>
      db.listMembers(fleet.id).map((m) => edge("agent", m.id, m.title)),
    ) || [],
  };
}

function readAgent(db, _ctx, id) {
  const member = db.getMember(id);
  if (!member) return null;
  return {
    fleetId: member.fleetId,
    raw: { id: member.id, title: member.title, targetKind: member.targetKind, status: member.paused ? "paused" : "active" },
    edges: guard("member reports", () =>
      db.listReports(member.id, { limit: 5 }).map((r) => edge("report", r.id, r.summary)),
    ) || [],
  };
}

function readInputRequest(_db, _ctx, id) {
  // input_requests already owns turn_id + escalated_decision_id. SELECT only —
  // the read face never calls the route module (its getter can create schema).
  let row;
  try {
    row = getDb().prepare("SELECT * FROM input_requests WHERE id = ?").get(id);
  } catch {
    return null;
  }
  if (!row) return null;
  let card = null;
  try {
    card = JSON.parse(row.card || "null");
  } catch { /* a corrupt card reads as honest absence */ }
  const edges = [];
  if (row.turn_id) edges.push(edge("turn", row.turn_id, "提出它的回合"));
  if (row.escalated_decision_id) edges.push(edge("decision", row.escalated_decision_id, "升级成的拍板项"));
  return {
    fleetId: row.fleet_id ?? null,
    raw: { id: row.id, title: card?.title ?? null, state: row.state },
    edges: edges.filter(Boolean),
  };
}

function readArtifact(db, ctx, id) {
  if (typeof ctx?.turnClaims?.listByRun !== "function") return null;
  // Artifact refs are strings on turn claims; walk the caller's own runs to
  // find the one that produced this ref. Read-only, no new index/table.
  let user = null;
  for (const fleet of db.listFleets()) {
    const { runs } = db.listRuns(fleet.id, { limit: 100 });
    for (const run of runs) {
      const claims = guard("artifact claims", () => ctx.turnClaims.listByRun(run.runId));
      if (!Array.isArray(claims)) continue;
      const claim = claims.find((c) => Array.isArray(c.artifact_refs) && c.artifact_refs.includes(id));
      if (!claim) continue;
      user = { fleet, claim };
      break;
    }
    if (user) break;
  }
  if (!user) return null;
  return {
    fleetId: user.fleet.id,
    raw: { id, turnId: user.claim.turn_id ?? null },
    edges: [edge("turn", user.claim.turn_id, "产出它的回合"), edge("run", user.claim.run_id, "所属执行")].filter(Boolean),
  };
}

function readProject(_db, _ctx, id) {
  const row = getProjectById(id);
  if (!row) return null;
  return {
    fleetId: null,
    ownerEmail: row.owner ?? null,
    raw: {
      id: row.id,
      name: row.name ?? null,
      backingPath: row.backingPath ?? null,
      owner: row.owner ?? null,
      createdAt: row.createdAt ?? null,
    },
    edges: [],
  };
}

function readSession(_db, _ctx, id) {
  const row = getSessionMeta(id);
  if (!row) return null;
  return {
    fleetId: null,
    ownerEmail: row.owner ?? null,
    raw: {
      id: row.id,
      title: row.title ?? null,
      createdAt: row.createdAt ?? null,
      updatedAt: row.updatedAt ?? null,
    },
    edges: [],
  };
}

function readTask(_db, _ctx, id) {
  const jobs = guard("cron jobs", () => cron.listJobs()) || [];
  if (!Array.isArray(jobs)) return null;
  const job = jobs.find((j) => j && j.id === id);
  if (!job) return null;
  return {
    fleetId: null,
    ownerEmail: null,
    raw: {
      id: job.id,
      title: job.sessionTitle ?? job.name ?? null,
      status: job.status ?? null,
      state: job.state ?? null,
      prompt: job.prompt ?? null,
    },
    edges: [],
  };
}

function readFlowCard(_db, _ctx, id) {
  const t = guard("flow card", () => taskEngine.getTask(id));
  if (!t || !t.flow) return null;
  return {
    fleetId: null,
    ownerEmail: t.flow.owner ?? null,
    raw: {
      id: t.id,
      title: t.sessionTitle ?? t.card?.title ?? t.prompt ?? null,
      state: t.flow.state ?? t.state ?? t.status ?? null,
      stationId: t.flow.stationId ?? null,
      flowId: t.flow.flowId ?? null,
    },
    edges: [],
  };
}

function readMachine(_db, ctx, id) {
  const store = ctx?.fleetMachinesStore;
  if (!store || typeof store.get !== "function") return null;
  const row = guard("machine row", () => store.get(id));
  if (!row || row.kind === "unavailable") return null;
  const presence = row.presence && typeof row.presence === "object"
    ? (row.presence.os ?? row.presence.appVersion ?? "present")
    : (row.presence ?? null);
  return {
    fleetId: null,
    ownerEmail: row.ownerEmail ?? null,
    raw: {
      deviceId: row.deviceId ?? id,
      label: row.label ?? row.detail?.hostname ?? null,
      presence: typeof presence === "string" ? presence : null,
      lastSeenAt: row.lastSeenAt ?? null,
    },
    edges: [],
  };
}

function readResource(_db, _ctx, id) {
  const row = getResource(id);
  if (!row) return null;
  return {
    fleetId: null,
    ownerEmail: null,
    raw: {
      id: row.id,
      title: row.title ?? null,
      type: row.type ?? null,
      createdAt: row.createdAt ?? null,
    },
    edges: [],
  };
}

function readDeployment(_db, _ctx, id) {
  const entry = getAgentEntry(id);
  if (!entry) return null;
  return {
    fleetId: null, // catalog deployment entries are already public via /api/catalog
    raw: {
      id: entry.id,
      name: entry.name ?? entry.id,
      mode: entry.mode ?? entry.type ?? null,
      endpoint: entry.url ?? null,
    },
    edges: entry.id ? [edge("agent", entry.id, "对应智能体")] : [],
  };
}

const READERS = Object.freeze({
  fleet: readFleet,
  run: readRun,
  turn: readTurn,
  decision: readDecision,
  report: readReport,
  "input-request": readInputRequest,
  artifact: readArtifact,
  agent: readAgent,
  deployment: readDeployment,
  project: readProject,
  session: readSession,
  task: readTask,
  "flow-card": readFlowCard,
  machine: readMachine,
  resource: readResource,
});

/** The single read endpoint. Exported so tests can also mount it directly. */
export function createObjectRoutes(app, ctx = null) {
  const router = Router();

  router.get("/:kind/:id", (req, res) => {
    const { kind, id } = req.params;
    if (!Object.hasOwn(READERS, kind)) {
      return res.status(404).json({ error: "unknown object kind", kinds: OBJECT_KIND_IDS });
    }
    const user = req.user ?? (ctx?.authEnabled ? null : { email: ctx?.cellUserEmail || "owner@local", groups: [] });
    if (!user?.email) return res.status(401).json({ error: "Authentication required" });

    const db = getFleetDatabase();
    const found = guard("object read", () => READERS[kind](db, ctx, id));
    if (!found || (found?.kind === "unavailable")) {
      return res.status(404).json({ error: "object not found", kind, id });
    }
    // Owner scope: the same check `routes/fleets.js::requireOwnedFleet` uses.
    if (found.fleetId) {
      const fleet = db.getFleet(found.fleetId);
      if (!fleet) return res.status(404).json({ error: "object not found", kind, id });
      if (fleet.ownerEmail !== user.email) return res.status(403).json({ error: "Not your fleet" });
    }
    // New workbench kinds (project/session/flow-card/machine) carry their own
    // owner instead of a fleet. Unknown/null owners keep the lane's existing
    // shared-visibility contract; a declared different owner is refused.
    if (found.ownerEmail && found.ownerEmail !== user.email) {
      return res.status(403).json({ error: "Not your object" });
    }

    const payload = {
      kind,
      id,
      summary: projectSummary(kind, found.raw),
      edges: Array.isArray(found.edges) ? found.edges.filter(Boolean) : [],
    };
    if (found.runRef) payload.runRef = {
      status: found.runRef.status,
      label: found.runRef.label,
    };
    // `actions` stays DATA — the read face never calls one.
    return res.json(payload);
  });

  app.use("/api/objects", router);
  return router;
}

export { READERS as OBJECT_READERS };
